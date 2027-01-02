import { inputRecords, projectQueuedInputs } from "../runs/inputs.ts";
import type { InboxState } from "@eta/agent";
import { toolIntents } from "@eta/agent/tools";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { CompactionEntry, ToolResultEntry, UserEntry } from "@eta/agent";
import type { AgentState, ConversationView, Cursor, LiveState, SubmissionRecord } from "@eta/agent";
import { Context, Effect, Layer, Predicate } from "effect";
import type { SnapshotResponse } from "../../agent/protocol.ts";
import { adapter, CoreError } from "../errors.ts";
import type { ThreadRuntime } from "../runtime/index.ts";
import { SubagentsDoc, SubagentEventEntry } from "../../agent/extension/subagent/index.ts";
import { SkillsDoc, skillSummary } from "../skills/extension.ts";
import { AgentModeDoc } from "../runtime/codemode.ts";

type HistoryEntry = ConversationView["entries"][number];

interface HistoryDerived {
  readonly conversationId: ThreadRuntime["conversation"]["id"];
  readonly entries: ConversationView["entries"];
  readonly byId: ReadonlyMap<number, HistoryEntry>;
  readonly sources: ReadonlySet<HistoryEntry["conversationId"]>;
  readonly systemMessages: readonly Message[];
  readonly baseToolIntents: Record<string, string>;
  readonly toolCallArgs: ReadonlyMap<string, Record<string, unknown>>;
  readonly contextTokens: number;
}

interface HistoryCache {
  entries?: ConversationView["entries"];
  derived?: HistoryDerived;
}

function buildHistoryDerived(
  conversationId: ThreadRuntime["conversation"]["id"],
  history: ConversationView["entries"],
): HistoryDerived {
  const byId = new Map<number, HistoryEntry>();
  const sources = new Set<HistoryEntry["conversationId"]>([conversationId]);
  const allMessages: Message[] = [];
  const systemMessages: Message[] = [];
  const toolCallArgs = new Map<string, Record<string, unknown>>();
  let head: HistoryEntry | undefined;

  for (const entry of history) {
    byId.set(entry.id, entry);
    sources.add(entry.conversationId);
    if (entry.head !== undefined) head = entry;
    if (entry.model) {
      const visibleEntry = !CompactionEntry.is(entry) && !SubagentEventEntry.is(entry);
      for (const message of entry.model) {
        allMessages.push(message);
        if (message.role === "system") systemMessages.push(message);
        else if (visibleEntry && message.role === "assistant") {
          for (const part of message.content) {
            if (part.type === "toolCall" && !toolCallArgs.has(part.id)) {
              toolCallArgs.set(part.id, part.arguments);
            }
          }
        }
      }
    }
  }

  let activeMessages: readonly Message[];
  if (head) {
    const selected: Message[] = [];
    if (head.model) selected.push(...head.model);
    for (const entry of history) {
      if (entry.id >= head.head! && entry.head === undefined && entry.model) {
        selected.push(...entry.model);
      }
    }
    activeMessages = selected;
  } else {
    activeMessages = allMessages;
  }

  return {
    conversationId,
    entries: history,
    byId,
    sources,
    systemMessages,
    baseToolIntents: toolIntents(allMessages),
    toolCallArgs,
    contextTokens: estimateContextTokens(activeMessages).tokens,
  };
}

function projectToolIntents(
  derived: HistoryDerived,
  streaming: Message | undefined,
): Record<string, string> {
  if (
    !streaming ||
    streaming.role !== "assistant" ||
    !streaming.content.some((part) => part.type === "toolCall")
  )
    return derived.baseToolIntents;
  const merged = new Map<string, string>(Object.entries(derived.baseToolIntents));
  for (const part of streaming.content) {
    if (part.type === "toolCall") merged.delete(part.id);
  }
  for (const [id, description] of Object.entries(toolIntents(derived.systemMessages, streaming))) {
    merged.set(id, description);
  }
  return Object.fromEntries(merged);
}

export class ObservationService extends Context.Service<
  ObservationService,
  {
    snapshot(runtime: ThreadRuntime): Effect.Effect<SnapshotResponse, CoreError>;
    subscribe(
      runtime: ThreadRuntime,
      onSnapshot: (value: SnapshotResponse) => void | Promise<void>,
      onError: (message: string) => void,
    ): Effect.Effect<() => void, CoreError>;
  }
>()("eta/core/service/observation/ObservationService") {
  static readonly layer = Layer.succeed(
    ObservationService,
    ObservationService.of({
      snapshot: (runtime) =>
        adapter("无法读取会话快照", async () => {
          const watch = await runtime.conversation.watch(BACKGROUND_CONTEXT);
          try {
            return project(runtime, watch.value);
          } finally {
            await watch.stop();
          }
        }),
      subscribe: (runtime, onSnapshot, onError) =>
        adapter("无法订阅会话", async () => {
          const watch = await runtime.conversation.watch(BACKGROUND_CONTEXT);
          let stopped = false;
          let delivery: Promise<void> | undefined;
          let pending: ConversationView | undefined;
          const historyCache: HistoryCache = {};
          const stop = () => {
            if (stopped) return;
            stopped = true;
            pending = undefined;
            runtime.watches.delete(watch);
            runtime.changes.delete(changed);
            void watch.stop().catch(() => {});
          };
          const send = (view: ConversationView) => {
            if (stopped || runtime.disposed) return;
            pending = view;
            if (delivery) return;
            // Wait for the consumer; coalesce full snapshots while a transport write is stalled.
            delivery = (async () => {
              while (pending && !stopped && !runtime.disposed) {
                const current = pending;
                pending = undefined;
                const value = await project(runtime, current, historyCache);
                if (!stopped && !runtime.disposed) await onSnapshot(value);
              }
            })()
              .catch((error: unknown) => {
                if (!stopped && !runtime.disposed) {
                  stop();
                  try {
                    onError(error instanceof Error ? error.message : "观察失败");
                  } catch {}
                }
              })
              .finally(() => {
                delivery = undefined;
                if (pending && !stopped && !runtime.disposed) send(pending);
              });
          };
          runtime.watches.add(watch);
          const changed = () => send(watch.value);
          runtime.changes.add(changed);
          // Queue the initial revision before start drains buffered commits; one ordered delivery line.
          send(watch.value);
          watch.start(async (change) => {
            if (change.kind === "value") send(change.value);
            else if (!stopped && !runtime.disposed) {
              stop();
              try {
                onError(String(change.error));
              } catch {}
            }
          });
          // Return the disposer immediately; a streaming producer must not delay unwatch until idle.
          return stop;
        }),
    }),
  );
}

/** Read receipts from storage rather than remembering a run result in the Electron process. */
async function project(
  runtime: ThreadRuntime,
  view: ConversationView,
  cache?: HistoryCache,
): Promise<SnapshotResponse> {
  const live = (view.docs["pi.live"] ?? {}) as LiveState;
  const agent = (view.docs["pi.agent"] ?? {}) as AgentState;
  let history = view.entries;
  const previous = cache?.entries;
  const lastId = previous?.at(-1)?.id;
  const overlap =
    lastId === undefined ? -1 : view.entries.findIndex((entry) => entry.id === lastId);
  if (previous && overlap >= 0) {
    history =
      overlap === view.entries.length - 1
        ? previous
        : [...previous, ...view.entries.slice(overlap + 1)];
  } else if (previous && previous.length === 0 && view.entries.length === 0) {
    history = previous;
  } else if (
    view.entries.length > 0 &&
    (view.before !== undefined || view.entries.some((entry) => entry.head !== undefined))
  ) {
    const maxEntryId = view.entries.reduce(
      (highest, entry) => (entry.id > highest ? entry.id : highest),
      view.entries[0]!.id,
    );
    const entries: HistoryEntry[] = [];
    let pageCursor: Cursor | undefined;
    do {
      const page = await runtime.conversation.entries(
        { maxEntryId },
        200,
        pageCursor,
        BACKGROUND_CONTEXT,
      );
      entries.push(...page.items);
      pageCursor = page.next;
    } while (pageCursor !== undefined);
    history = entries.reverse();
  }
  const derived =
    cache?.derived &&
    cache.derived.entries === history &&
    cache.derived.conversationId === runtime.conversation.id
      ? cache.derived
      : buildHistoryDerived(runtime.conversation.id, history);
  if (cache) {
    cache.entries = history;
    cache.derived = derived;
  }
  const receipts: SubmissionRecord[] = [];
  const reports = new Set<number>();
  const inputs = new Set<number>();
  // Fork history includes ancestor entries, whose submission receipts belong to the ancestor.
  for (const conversationId of derived.sources) {
    let cursor: Cursor | undefined;
    do {
      const page = await runtime.storage.scanSubmissions(
        { conversationId },
        200,
        cursor,
        BACKGROUND_CONTEXT,
      );
      if (conversationId === runtime.conversation.id) receipts.push(...page.items);
      for (const receipt of page.items) {
        if (receipt.requestId?.startsWith("subagent-report:") && receipt.entry !== undefined)
          reports.add(receipt.entry);
        else if (receipt.type === "input" && receipt.entry !== undefined) inputs.add(receipt.entry);
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }
  const inputMetadata = await inputRecords(runtime);
  for (const record of inputMetadata) {
    if (record.placedEntryId !== undefined) inputs.add(record.placedEntryId);
  }
  const liveInputs = live.run ? new Set(live.run.inputs) : undefined;
  const terminal = receipts.findLast(
    (receipt) =>
      receipt.type === "input" &&
      receipt.entry !== undefined &&
      ((receipt.status === "done" &&
        receipt.answer !== undefined &&
        derived.byId.has(receipt.answer)) ||
        (receipt.status === "unanswered" && !liveInputs?.has(receipt.id))),
  );
  const requestIds = new Map<number, string>(
    receipts.flatMap((receipt) =>
      receipt.type === "input" && receipt.entry !== undefined && receipt.requestId !== undefined
        ? [[receipt.entry, receipt.requestId] as const]
        : [],
    ),
  );
  for (const record of inputMetadata) {
    if (record.placedEntryId !== undefined) requestIds.set(record.placedEntryId, record.requestId);
  }
  const entryTime = (id: number | undefined) =>
    (id === undefined ? undefined : derived.byId.get(id)?.model?.[0]?.timestamp) ??
    runtime.ref.metadata.createdAt;
  const answerTimings = new Map<number, { durationMs: number; completedAt: number }>();
  const inputById = new Map<number, { record: (typeof inputMetadata)[number]; index: number }>();
  const inputByRequestId = new Map<
    string,
    { record: (typeof inputMetadata)[number]; index: number }
  >();
  for (let i = 0; i < inputMetadata.length; i++) {
    const record = inputMetadata[i]!;
    if (record.id !== undefined && !inputById.has(record.id)) {
      inputById.set(record.id, { record, index: i });
    }
    if (!inputByRequestId.has(record.requestId)) {
      inputByRequestId.set(record.requestId, { record, index: i });
    }
    if (record.answerEntryId !== undefined && record.completedAt !== undefined) {
      answerTimings.set(record.answerEntryId, {
        durationMs: Math.max(0, record.completedAt - record.submittedAt),
        completedAt: record.completedAt,
      });
    }
  }
  const findInputRecord = (receipt: SubmissionRecord | undefined) => {
    if (!receipt) return undefined;
    const byId = inputById.get(receipt.id);
    const byRequest =
      receipt.requestId !== undefined ? inputByRequestId.get(receipt.requestId) : undefined;
    if (byId && byRequest) return byId.index <= byRequest.index ? byId.record : byRequest.record;
    return (byId ?? byRequest)?.record;
  };
  for (const receipt of receipts) {
    if (receipt.type !== "input" || receipt.status !== "done" || receipt.answer === undefined)
      continue;
    if (answerTimings.has(receipt.answer)) continue;
    const matched = findInputRecord(receipt);
    const startedAt = matched?.submittedAt ?? entryTime(receipt.entry);
    const answerTimestamp = derived.byId.get(receipt.answer)?.model?.[0]?.timestamp;
    const rawCompletedAt = matched?.completedAt ?? answerTimestamp;
    if (rawCompletedAt !== undefined) {
      const completedAt = Math.max(startedAt, rawCompletedAt);
      answerTimings.set(receipt.answer, {
        durationMs: completedAt - startedAt,
        completedAt,
      });
    }
  }
  // Automatic reports remain model context, but are not messages authored by the user.
  const transcript: SnapshotResponse["snapshot"]["transcript"] = [];
  for (const entry of history) {
    if (
      CompactionEntry.is(entry) ||
      SubagentEventEntry.is(entry) ||
      reports.has(entry.id) ||
      (UserEntry.is(entry) && entry.byTaskId !== undefined && !inputs.has(entry.id))
    ) {
      continue;
    }
    const model = entry.model;
    if (!model) continue;
    const abortedToolResult =
      ToolResultEntry.is(entry) &&
      entry.data?.diagnostics.some((diagnostic) => diagnostic.code === "aborted");
    const requestId = requestIds.get(entry.id);
    const timing = answerTimings.get(entry.id);
    for (let index = 0; index < model.length; index++) {
      const message = model[index]!;
      if (message.role === "system") continue;
      transcript.push({
        id: `${entry.id}:${index}`,
        type: "message" as const,
        ...(message.role === "user" && requestId !== undefined ? { requestId } : {}),
        ...(message.role === "assistant" && timing
          ? { durationMs: timing.durationMs, completedAt: timing.completedAt }
          : {}),
        message:
          message.role === "toolResult" &&
          message.toolName === "edit" &&
          !message.isError &&
          Predicate.isObject(message.details) &&
          typeof message.details.patch === "string" &&
          !Predicate.isObject(message.details.fileChange)
            ? {
                ...message,
                details: {
                  fileChange: {
                    id: `legacy:${entry.id}:${index}`,
                    path: "",
                    status: "recorded",
                  },
                },
              }
            : message,
        ...(message.role === "toolResult" && abortedToolResult
          ? { toolStatus: "stopped" as const }
          : {}),
      });
    }
  }
  const failed = terminal?.status === "unanswered" && terminal.reason !== "aborted";
  // 1.0 receipts do not contain wall-clock times; use persisted transcript timestamps, not reload time.
  const timestamp =
    transcript.findLast(({ message }) => message.timestamp !== undefined)?.message.timestamp ??
    runtime.ref.metadata.createdAt;
  const active = receipts.find((receipt) => receipt.id === live.run?.inputs[0]);
  const inputTime = (receipt: SubmissionRecord | undefined) =>
    findInputRecord(receipt)?.submittedAt ?? entryTime(receipt?.entry);
  const subagents = await runtime.harness.snapshot(SubagentsDoc, BACKGROUND_CONTEXT);
  const waiting = subagents?.waiters?.some(
    (waiter) =>
      waiter.conversationId === runtime.conversation.id && waiter.taskId === live.run?.taskId,
  );
  const approvals = await runtime.approvals.list();
  const questions = runtime.questions.list();
  const waitingTaskIds = new Set([...approvals, ...questions].map((request) => request.toolTaskId));
  const activeTools = live.run
    ? [...(live.tools ?? []), ...(live.nestedTools ?? [])].filter(
        (tool) => tool.status !== "done" || "parentCallId" in tool,
      )
    : [];
  const toolCallArgs = activeTools.some((tool) => !("arguments" in tool))
    ? derived.toolCallArgs
    : undefined;
  const snapshot: SnapshotResponse["snapshot"] = {
    inputQueueSupported: true,
    queuedInputs: projectQueuedInputs(
      inputMetadata,
      (view.docs["pi.inbox"] as InboxState | undefined)?.items ?? [],
      receipts,
    ),
    sandbox: await runtime.sandbox(),
    approvals,
    questions,
    approvalHistory: await runtime.approvals.history(),
    subagents: (await runtime.subagents.list()).map((child) =>
      runtime.recoveryRequired && (child.status === "running" || child.status === "queued")
        ? { ...child, status: "paused" as const }
        : child,
    ),
    activeSkills:
      (
        await runtime.harness.snapshot(SkillsDoc, runtime.conversation.id, BACKGROUND_CONTEXT)
      )?.active.map(skillSummary) ?? [],
    configuration: {
      model: agent.model ?? { provider: "", modelId: "" },
      thinkingLevel: agent.thinkingLevel ?? "off",
      agentMode:
        (await runtime.harness.snapshot(AgentModeDoc, runtime.conversation.id, BACKGROUND_CONTEXT))
          ?.mode ?? "standard",
    },
    transcript,
    toolIntents: projectToolIntents(derived, live.generation?.message),
    operation: live.run
      ? {
          id: String(live.run.inputs[0] ?? ""),
          kind: "run",
          startedAt: inputTime(active),
          status: "running",
          ...(waiting ? { waitingForSubagents: true } : {}),
          ...(approvals.length || questions.length ? { waitingForApproval: true } : {}),
          fromTipId: null,
          runningTools: activeTools.map((tool) => {
            const output = tool.output ?? ("summary" in tool ? tool.summary?.error : undefined);
            return {
              status:
                tool.status === "done"
                  ? "settled"
                  : waitingTaskIds.has(String(tool.taskId))
                    ? "waiting"
                    : tool.status === "pending"
                      ? "pending"
                      : "running",
              ...(tool.description ? { description: tool.description } : {}),
              ...("summary" in tool ? { isError: tool.summary?.isError } : {}),
              toolCallId: tool.callId,
              ...(tool.taskId === undefined ? {} : { taskId: String(tool.taskId) }),
              ...("parentCallId" in tool
                ? {
                    parentToolCallId: tool.parentCallId,
                    parentTaskId: String(tool.parentTaskId),
                  }
                : {}),
              toolName: tool.name,
              args: "arguments" in tool ? tool.arguments : (toolCallArgs?.get(tool.callId) ?? {}),
              ...(output === undefined && tool.details === undefined
                ? {}
                : {
                    result: {
                      content: output === undefined ? [] : [{ type: "text", text: output }],
                      details: tool.details,
                    },
                  }),
            };
          }),
          ...(live.generation?.message && !waiting
            ? { streamingMessage: live.generation.message }
            : {}),
          ...(live.generation?.retry
            ? { retry: { attempt: live.generation.attempt, maxAttempts: 4 } }
            : {}),
          ...(live.generation?.deferred ? { deferred: live.generation.deferred } : {}),
        }
      : null,
    lastResult: terminal
      ? {
          operationId: String(terminal.id),
          kind: "run",
          startedAt: inputTime(terminal),
          endedAt:
            terminal.status === "done"
              ? (answerTimings.get(terminal.answer!)?.completedAt ?? entryTime(terminal.answer))
              : timestamp,
          fromTipId: null,
          tipId: null,
          status: terminal.status === "done" ? "completed" : failed ? "failed" : "aborted",
          ...(failed
            ? {
                error: {
                  message:
                    typeof terminal.detail === "string"
                      ? terminal.detail
                      : JSON.stringify(terminal.detail ?? terminal.reason),
                },
              }
            : {}),
        }
      : null,
    faulted: !!runtime.error,
    recoveryRequired: runtime.recoveryRequired,
    compacting: !!live.compactions?.length,
    ...(runtime.error || runtime.blockedReason
      ? { blockedReason: runtime.error ?? runtime.blockedReason }
      : {}),
  };
  return {
    // Detach mutable containers without encoding and reallocating large image/history strings.
    snapshot: copySnapshot(snapshot),
    contextTokens: derived.contextTokens,
  };
}

/** Persisted payloads are JSON; copy their containers with JSON.stringify semantics. */
export function copySnapshot<T>(value: T): T {
  if (typeof value === "number") return (Number.isFinite(value) ? value : null) as T;
  if (value === null || typeof value !== "object") return value;
  const toJSON = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJSON === "function") {
    return copySnapshot(toJSON.call(value)) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined || typeof item === "function" || typeof item === "symbol"
        ? null
        : copySnapshot(item),
    ) as T;
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
    const copied = copySnapshot(item);
    if (copied === undefined) continue;
    if (key === "__proto__") {
      Object.defineProperty(result, key, {
        value: copied,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    } else result[key] = copied;
  }
  return result as T;
}
