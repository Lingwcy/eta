import { Context, Effect, Layer, Schema } from "effect";
import { AppPathsService } from "../../platform/app-paths.ts";
import { ScheduleStoreSchema, type ScheduleStoreState } from "../../shared/schedules.ts";
import { CoreError } from "../errors.ts";
import { trimScheduleHistory } from "./history.ts";
import { ownRecordEntry } from "./management.ts";
import { readJson, writeJson } from "../json-file.ts";

const decode = Schema.decodeUnknownSync(ScheduleStoreSchema, { onExcessProperty: "error" });
export function emptyScheduleStore(): ScheduleStoreState {
  return {
    version: 1,
    revision: 0,
    schedules: {},
    occurrences: {},
    proposals: {},
    requests: {},
    lifecycleIntents: {},
  };
}

/** Validate disk and transaction output before replacement; corrupt stores are never reset. */
export function decodeScheduleStore(input: unknown): ScheduleStoreState {
  try {
    const state = decode(input);
    for (const [id, schedule] of Object.entries(state.schedules)) {
      if (id !== schedule.id) throw new Error("Schedule key mismatch");
      if (
        (schedule.state !== "active" || schedule.deletedAt !== undefined) &&
        schedule.nextRunAt !== null
      )
        throw new Error("Inactive schedule has a future slot");
      if (
        schedule.nextRunAt !== null &&
        schedule.consumedThrough !== null &&
        schedule.nextRunAt <= schedule.consumedThrough
      )
        throw new Error("Schedule cursor moved backwards");
    }
    const deliveries = new Set<string>();
    for (const [id, occurrence] of Object.entries(state.occurrences)) {
      const schedule = ownRecordEntry(state.schedules, occurrence.scheduleId);
      if (
        id !== occurrence.id ||
        !schedule ||
        schedule.threadId !== occurrence.threadId ||
        occurrence.scheduleRevision > schedule.revision
      )
        throw new Error("Invalid occurrence relation");
      if (deliveries.has(occurrence.requestId)) throw new Error("Duplicate delivery identity");
      deliveries.add(occurrence.requestId);
      if (["admitted", "succeeded", "failed"].includes(occurrence.state) && !occurrence.operationId)
        throw new Error("Missing admission receipt");
    }
    for (const [id, origin] of Object.entries(state.messageOrigins ?? {})) {
      if (
        id !== origin.occurrenceId ||
        ownRecordEntry(state.schedules, origin.scheduleId)?.threadId !== origin.threadId
      )
        throw new Error("Invalid chat origin relation");
    }
    for (const [id, proposal] of Object.entries(state.proposals)) {
      if (id !== proposal.id || proposal.expiresAt <= proposal.createdAt)
        throw new Error("Invalid proposal identity or expiry");
      if (
        proposal.change.action !== "create" &&
        ownRecordEntry(state.schedules, proposal.change.scheduleId)?.threadId !== proposal.threadId
      )
        throw new Error("Invalid proposal target");
      if (
        proposal.state === "approved" &&
        (!proposal.decisionRequestId ||
          !proposal.scheduleId ||
          ownRecordEntry(state.requests, proposal.decisionRequestId)?.state !== "applied")
      )
        throw new Error("Missing approval receipt");
    }
    for (const [id, request] of Object.entries(state.requests)) {
      if (id !== request.requestId) throw new Error("Request key mismatch");
      if (
        request.scheduleId &&
        ownRecordEntry(state.schedules, request.scheduleId)?.threadId !== request.threadId
      )
        throw new Error("Invalid request schedule");
      if (request.proposalId) {
        const proposal = ownRecordEntry(state.proposals, request.proposalId);
        if (proposal ? proposal.threadId !== request.threadId : request.state === "pending")
          throw new Error("Invalid request proposal");
      }
      if (request.occurrenceId) {
        const occurrence = ownRecordEntry(state.occurrences, request.occurrenceId);
        if (
          occurrence
            ? occurrence.threadId !== request.threadId
            : request.state !== "applied" || !request.scheduleId
        )
          throw new Error("Invalid request occurrence");
      }
    }
    for (const [id, intent] of Object.entries(state.lifecycleIntents)) {
      const request = ownRecordEntry(state.requests, id);
      if (
        id !== intent.requestId ||
        request?.state !== "pending" ||
        request?.threadId !== intent.threadId
      )
        throw new Error("Invalid lifecycle receipt");
    }
    return state;
  } catch {
    throw new CoreError({ code: "StorageCorrupt", message: "定时任务记录格式或关系无效" });
  }
}

/** One host owns a data root. The host lock must be acquired before opening this service. */
export class ScheduleStoreService extends Context.Service<
  ScheduleStoreService,
  {
    readonly read: Effect.Effect<ScheduleStoreState, CoreError>;
    subscribe(listener: (origin?: "dispatcher") => void): () => void;
    update(
      change: (state: ScheduleStoreState) => ScheduleStoreState,
      origin?: "dispatcher",
    ): Effect.Effect<ScheduleStoreState, CoreError>;
  }
>()("eta/core/service/schedules/ScheduleStoreService") {
  static readonly layer = Layer.effect(
    ScheduleStoreService,
    Effect.gen(function* () {
      const { scheduleStorePath } = yield* AppPathsService;
      let queue = Promise.resolve();
      let closing = false;
      const listeners = new Set<(origin?: "dispatcher") => void>();
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          closing = true;
          listeners.clear();
          await queue;
        }),
      );
      const load = async () => {
        const raw = await readJson(scheduleStorePath);
        return raw === undefined ? emptyScheduleStore() : decodeScheduleStore(raw);
      };
      const storageError = (error: unknown) =>
        error instanceof CoreError
          ? error
          : new CoreError({ code: "StorageUnavailable", message: "无法访问定时任务记录" });
      return ScheduleStoreService.of({
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        read: Effect.tryPromise({
          try: async () => {
            await queue;
            return load();
          },
          catch: storageError,
        }),
        update: (change, origin) =>
          Effect.tryPromise({
            try: () => {
              if (closing)
                throw new CoreError({ code: "RuntimeClosing", message: "定时任务存储正在关闭" });
              const next = queue.then(async () => {
                const previous = await load();
                const changed = change(previous);
                if (JSON.stringify(changed) === JSON.stringify(previous)) return previous;
                const state = decodeScheduleStore(
                  trimScheduleHistory({ ...changed, revision: previous.revision + 1 }),
                );
                await writeJson(scheduleStorePath, state);
                for (const listener of listeners) {
                  try {
                    listener(origin);
                  } catch (error) {
                    console.error("Schedule listener failed", error);
                  }
                }
                return state;
              });
              queue = next.then(
                () => undefined,
                () => undefined,
              );
              return next;
            },
            catch: storageError,
          }).pipe(Effect.uninterruptible),
      });
    }),
  );
}
