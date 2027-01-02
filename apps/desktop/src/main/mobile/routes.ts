import { Schema, type Effect } from "effect";
import { CoreError } from "@eta/core/service/errors";
import type { ThreadService, OpenThread } from "@eta/core/service/threads/index";
import type { CredentialService } from "@eta/core/service/credentials/index";
import type { CustomProviderService } from "@eta/core/service/models/custom-store";
import type { CatalogService } from "@eta/core/service/catalog/index";
import type { RunSupervisorService } from "@eta/core/service/runs/index";
import type { ModelCatalogService } from "@eta/core/service/models/index";
import type { ThreadMetadata } from "@eta/core/shared/threads";
import { SandboxModeSchema, sandboxModes } from "@eta/core/shared/sandbox";
import { displaySnapshot, displayOperation } from "@eta/core/shared/display-snapshot";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import { encodeIpcSnapshotDelta } from "../../ipc-snapshot-delta.ts";
import type { DesktopSettingsService } from "../service/settings/index.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const RequestId = Schema.String.check(Schema.isUUID());
const model = {
  provider: Id,
  modelId: Id,
  thinkingLevel: Schema.Literals(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
};
const Create = Schema.Struct({
  workspaceId: Schema.NullOr(Id),
  requestId: RequestId,
  configuration: Schema.Struct({ ...model, sandboxMode: Schema.optionalKey(SandboxModeSchema) }),
});
const Message = Schema.Struct({
  requestId: RequestId,
  prompt: Schema.String,
  whenBusy: Schema.optionalKey(Schema.Literals(["reject", "steer", "followUp"])),
  images: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        type: Schema.Literal("image"),
        data: Schema.NonEmptyString,
        mimeType: Id,
        name: Schema.optionalKey(Schema.String),
        note: Schema.optionalKey(Schema.String),
      }),
    ).check(Schema.isMaxLength(4)),
  ),
});
const Metadata = Schema.Union([
  Schema.Struct({ action: Schema.Literal("rename"), title: Schema.NonEmptyString }),
  Schema.Struct({ action: Schema.Literal("archive"), archived: Schema.Boolean }),
]);
const Decision = Schema.Struct({
  approved: Schema.Boolean,
  reuse: Schema.optionalKey(Schema.Literals(["call", "run"])),
});
const invalid = () => new CoreError({ code: "InvalidInput", message: "Invalid mobile request" });
function decode<A>(schema: Schema.ConstraintDecoder<A>, value: unknown) {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(value);
  } catch {
    throw invalid();
  }
}

function decodeParam(raw: string) {
  try {
    return decode(Id, decodeURIComponent(raw));
  } catch {
    throw invalid();
  }
}

function metadata({ id, workspaceId, projectId, title, createdAt, archivedAt }: ThreadMetadata) {
  return { id, workspaceId, projectId, title, createdAt, archivedAt };
}

export interface MobileRequest {
  path: string;
  body?: unknown;
  signal: AbortSignal;
  emit: (event: string, data: string) => Promise<void>;
}

/** Use the local services before withBot and selectThread. A phone never navigates a desktop window. */
export function mobileRoutes({
  run,
  threads,
  catalog,
  credentials,
  customProviders,
  runs,
  settings,
  models,
}: {
  run: <A, E>(action: Effect.Effect<A, E>) => Promise<A>;
  threads: ThreadService["Service"];
  catalog: CatalogService["Service"];
  credentials: Pick<CredentialService["Service"], "subscribe">;
  customProviders?: Pick<CustomProviderService["Service"], "subscribe">;
  runs: RunSupervisorService["Service"];
  settings: DesktopSettingsService["Service"];
  models: ModelCatalogService["Service"];
}) {
  return async ({ path, body, signal, emit }: MobileRequest) => {
    // A mobile draft persists across pairing a new route to this host. Its existing UUID
    // must still find the original admission even when the device credential changed.
    const prefix = "mobile:";
    const opened = (value: OpenThread) =>
      displaySnapshot({ ...value, thread: metadata(value.thread) }, prefix);
    const observe = (off: () => void) => {
      if (signal.aborted) off();
      else signal.addEventListener("abort", off, { once: true });
    };
    signal.throwIfAborted();
    if (path === "/v1/library/events" && body === undefined) {
      let scheduled = false;
      const changed = () => {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (!signal.aborted) void emit("changed", "").catch(() => {});
        });
      };
      const stops: Array<() => void> = [];
      const unsubscribeAll = () => {
        for (const off of stops.splice(0)) {
          try {
            off();
          } catch {
            // Isolate unsubscriber errors so remaining subscriptions still detach.
          }
        }
      };
      try {
        stops.push(catalog.subscribe(changed));
        stops.push(credentials.subscribe(changed));
        if (customProviders) stops.push(customProviders.subscribe(changed));
        stops.push(runs.subscribe(changed));
        stops.push(settings.subscribe(changed));
      } catch (error) {
        unsubscribeAll();
        throw error;
      }
      observe(unsubscribeAll);
      changed();
      return;
    }
    if (path === "/v1/library" && body === undefined) {
      const [state, preferences, list] = await Promise.all([
        run(catalog.read),
        run(settings.read),
        run(models.list),
      ]);
      const active = runs.runningSessionIds();
      const { defaultModel, defaultProvider, defaultThinkingLevel } = preferences;
      return {
        allowedSandboxModes: sandboxModes,
        projects: state.projects.map(({ id, name, rootPath }) => ({ id, name, rootPath })),
        workspaces: state.workspaces.map(({ id, projectId, cwd, kind }) => ({
          id,
          projectId,
          cwd,
          kind,
        })),
        threads: state.threads.map((thread) => ({
          ...metadata(thread),
          running: active.has(thread.sessionRef.metadata.id),
        })),
        models: list.map(({ provider, name, id, thinkingLevels }) => ({
          provider,
          name,
          id,
          thinkingLevels,
        })),
        settings: {
          defaultModel,
          defaultProvider,
          defaultThinkingLevel,
          defaultSandboxMode: "danger-full-access",
        },
      };
    }
    if (path === "/v1/threads") {
      const { workspaceId, requestId, configuration } = decode(Create, body);
      return opened(
        await run(
          threads.create(workspaceId, prefix + requestId, {
            ...configuration,
            sandboxMode: configuration.sandboxMode ?? "danger-full-access",
          }),
        ),
      );
    }
    const match = /^\/v1\/threads\/([^/]+)(?:\/(.+))?$/.exec(path);
    if (!match) throw invalid();
    const id = decodeParam(match[1]!);
    const action = match[2];
    if (action === undefined && body === undefined) return opened(await run(threads.open(id)));
    if (action === "events" && body === undefined) {
      let previous: AgentSnapshot["transcript"] | undefined;
      let revision = 0;
      observe(
        await run(
          threads.subscribe(
            id,
            (snapshot) => {
              const next = displaySnapshot(snapshot, prefix);
              // Reuse the desktop's structural delta to avoid serializing unchanged images on every token.
              const delta = previous ? encodeIpcSnapshotDelta(previous, revision, next) : undefined;
              const payload = JSON.stringify(delta ?? next);
              if (previous) revision++;
              previous = next.snapshot.transcript;
              return emit(delta ? "snapshot-delta" : "snapshot", payload);
            },
            (message) => {
              void emit("error", JSON.stringify({ message })).catch(() => {});
            },
          ),
        ),
      );
      return;
    }
    if (action === "messages") {
      const { prompt, requestId, images, whenBusy } = decode(Message, body);
      return run(threads.submit(id, prompt, prefix + requestId, images, whenBusy));
    }
    if (action === "inputs/withdraw") {
      const { operationId } = decode(Schema.Struct({ operationId: Id }), body);
      return run(threads.withdrawInput(id, operationId));
    }
    if (action?.startsWith("operations/") && body === undefined) {
      const operationId = action.slice(11);
      if (operationId.includes("/")) throw invalid();
      return displayOperation(await run(threads.operation(id, decodeParam(operationId))));
    }
    if (action === "stop" || action === "resume") {
      decode(Schema.Struct({}), body);
      await run(threads[action](id));
      return action === "stop" ? { stopped: true } : { resumed: true };
    }
    if (action === "configure") {
      const config = decode(Schema.Struct(model), body);
      return opened(
        await run(threads.configure(id, config.provider, config.modelId, config.thinkingLevel)),
      );
    }
    if (action === "sandbox") {
      const { mode } = decode(Schema.Struct({ mode: SandboxModeSchema }), body);
      return opened(await run(threads.configureSandbox(id, mode)));
    }
    if (action?.startsWith("approvals/")) {
      const requestId = action.slice(10);
      if (requestId.includes("/")) throw invalid();
      const { approved, reuse } = decode(Decision, body);
      return opened(await run(threads.decideApproval(id, decodeParam(requestId), approved, reuse)));
    }
    if (action === "metadata") {
      const value = decode(Metadata, body);
      return metadata(
        await run(
          value.action === "archive"
            ? threads.archive(id, value.archived)
            : threads.rename(id, value.title),
        ),
      );
    }
    throw invalid();
  };
}
