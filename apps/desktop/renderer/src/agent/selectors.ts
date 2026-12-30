import type { SnapshotTool, AgentSnapshot } from "@eta/core/agent/protocol";
import { HARNESS_TOOL_META_KEY, type HarnessToolMeta } from "@eta/harness/types";
import { Option, Schema } from "effect";

function extractHarnessTool(args: Record<string, unknown>): {
  args: Record<string, unknown>;
  meta?: HarnessToolMeta;
} {
  if (!Object.hasOwn(args, HARNESS_TOOL_META_KEY)) return { args };
  const raw = args[HARNESS_TOOL_META_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { args };
  const rec = raw as Record<string, unknown>;
  const status = rec.status;
  if (
    status !== "running" &&
    status !== "pending" &&
    status !== "stopped" &&
    status !== "settled" &&
    status !== "error"
  )
    return { args };
  const cleanArgs = { ...args };
  delete cleanArgs[HARNESS_TOOL_META_KEY];
  return {
    args: cleanArgs,
    meta: {
      rawName: typeof rec.rawName === "string" ? rec.rawName : "",
      status,
      ...(typeof rec.description === "string" ? { description: rec.description } : {}),
      ...(typeof rec.output === "string" ? { output: rec.output } : {}),
      ...(rec.isError === true ? { isError: true } : {}),
      ...(typeof rec.parentCallId === "string" ? { parentCallId: rec.parentCallId } : {}),
    },
  };
}

function harnessStatus(
  meta: HarnessToolMeta,
  id: string,
  live?: AgentSnapshot,
): SnapshotTool["status"] {
  if (meta.status === "stopped") return "stopped";
  if (meta.status === "settled" || meta.status === "error") return "settled";
  if (!live) return "incomplete";
  if (live.approvals?.some((item) => item.status === "pending" && item.toolTaskId === `acp:${id}`))
    return "waiting";
  return meta.status;
}

const CodemodeDetails = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      args: Schema.String,
      description: Schema.optionalKey(Schema.String),
      status: Schema.Literals(["running", "ok", "error", "cancelled"]),
      error: Schema.optionalKey(Schema.String),
      taskId: Schema.optionalKey(Schema.String),
      parentTaskId: Schema.optionalKey(Schema.String),
      result: Schema.optionalKey(
        Schema.Struct({
          content: Schema.Array(
            Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
          ),
          details: Schema.optionalKey(Schema.Unknown),
        }),
      ),
    }),
  ),
});

const EMPTY_TOOLS: readonly SnapshotTool[] = [];

type DecodedCodemodeCall = (typeof CodemodeDetails.Type)["calls"][number];
const EMPTY_CODEMODE_CALLS: readonly DecodedCodemodeCall[] = [];
const codemodeDetailsCache = new WeakMap<object, readonly DecodedCodemodeCall[]>();

function decodeCodemodeCalls(details: unknown): readonly DecodedCodemodeCall[] {
  if (!details || typeof details !== "object") return EMPTY_CODEMODE_CALLS;
  const cached = codemodeDetailsCache.get(details);
  if (cached) return cached;
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(CodemodeDetails)(details));
  const calls = decoded?.calls ?? EMPTY_CODEMODE_CALLS;
  codemodeDetailsCache.set(details, calls);
  return calls;
}

const toolWithDescriptionCache = new WeakMap<
  SnapshotTool,
  { readonly description: string; readonly tool: SnapshotTool }
>();

function withToolDescription(tool: SnapshotTool, description: string): SnapshotTool {
  const cached = toolWithDescriptionCache.get(tool);
  if (cached && cached.description === description) return cached.tool;
  const next: SnapshotTool = { ...tool, description };
  toolWithDescriptionCache.set(tool, { description, tool: next });
  return next;
}

type Transcript = AgentSnapshot["transcript"];
interface TranscriptToolsEntry {
  readonly length: number;
  readonly last: Transcript[number] | undefined;
  readonly tools: ReadonlyMap<string, SnapshotTool>;
}

const transcriptToolsCache = new WeakMap<Transcript, TranscriptToolsEntry>();

function applyTranscriptEntry(tools: Map<string, SnapshotTool>, entry: Transcript[number]) {
  if (entry.type !== "message") return;
  const message = entry.message;
  if (message.role === "assistant") {
    for (const content of message.content) {
      if (content.type === "toolCall") {
        const { args, meta } = extractHarnessTool(content.arguments);
        if (meta) {
          tools.set(content.id, {
            status: harnessStatus(meta, content.id),
            toolCallId: content.id,
            toolName: content.name,
            args,
            ...(meta.description ? { description: meta.description } : {}),
            ...(meta.parentCallId ? { parentToolCallId: meta.parentCallId } : {}),
            ...(meta.output !== undefined
              ? { result: { content: [{ type: "text", text: meta.output }] } }
              : {}),
            ...(meta.isError || meta.status === "error" ? { isError: true } : {}),
          });
        } else {
          tools.set(content.id, {
            // Forks can inherit a call without its result. Only live tools are executing here.
            status: "incomplete",
            toolCallId: content.id,
            toolName: content.name,
            args,
          });
        }
      }
    }
  } else if (message.role === "toolResult") {
    const tool = tools.get(message.toolCallId);
    tools.set(message.toolCallId, {
      status: entry.toolStatus ?? "settled",
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      args: tool?.args ?? {},
      result: { content: message.content, details: message.details },
      isError: message.isError,
    });
    if (message.toolName === "codemode") {
      for (const call of decodeCodemodeCalls(message.details)) {
        const id = `${message.toolCallId}/c${call.id}`;
        tools.set(id, {
          toolCallId: id,
          parentToolCallId: message.toolCallId,
          ...(call.taskId ? { taskId: call.taskId } : {}),
          ...(call.parentTaskId ? { parentTaskId: call.parentTaskId } : {}),
          toolName: call.name,
          status:
            call.status === "cancelled"
              ? "stopped"
              : call.status === "running"
                ? "incomplete"
                : "settled",
          // Upstream truncates this preview, so it may no longer be valid JSON.
          args: { preview: call.args },
          ...(call.description ? { description: call.description } : {}),
          isError: call.status === "error",
          ...(call.result
            ? {
                result: {
                  ...call.result,
                  content:
                    call.result.content.length || !call.error
                      ? [...call.result.content]
                      : [{ type: "text", text: call.error }],
                },
              }
            : call.error
              ? { result: { content: [{ type: "text", text: call.error }] } }
              : {}),
        });
      }
    }
  }
}

function getTranscriptTools(transcript: Transcript): ReadonlyMap<string, SnapshotTool> {
  const length = transcript.length;
  const last = length > 0 ? transcript[length - 1] : undefined;
  const cached = transcriptToolsCache.get(transcript);
  if (cached && cached.length === length && cached.last === last) {
    return cached.tools;
  }
  const tools =
    cached && cached.length < length && cached.last === transcript[cached.length - 1]
      ? new Map(cached.tools)
      : new Map<string, SnapshotTool>();
  const start =
    cached && cached.length < length && cached.last === transcript[cached.length - 1]
      ? cached.length
      : 0;
  for (let i = start; i < length; i++) {
    applyTranscriptEntry(tools, transcript[i]!);
  }
  transcriptToolsCache.set(transcript, { length, last, tools });
  return tools;
}

/** Build once per observation; message rows visit only their own calls and descendants. */
export function indexTools(tools: readonly SnapshotTool[]) {
  const byId = new Map(tools.map((tool, order) => [tool.toolCallId, { tool, order }]));
  const children = new Map<string, string[]>();
  for (const tool of tools) {
    if (!tool.parentToolCallId) continue;
    const siblings = children.get(tool.parentToolCallId) ?? [];
    siblings.push(tool.toolCallId);
    children.set(tool.parentToolCallId, siblings);
  }
  return { byId, children };
}

/** Calls in transcript order, each followed by the calls made under it. */
export function toolsForMessage(
  index: ReturnType<typeof indexTools>,
  callIds: readonly string[],
): readonly SnapshotTool[] {
  if (callIds.length === 0) return EMPTY_TOOLS;
  const visited = new Set<string>();
  const selected = new Map<string, { tool: SnapshotTool; order: number }>();
  const pending = [...callIds];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const call = index.byId.get(id);
    if (call) selected.set(id, call);
    for (const child of index.children.get(id) ?? []) pending.push(child);
  }
  if (selected.size === 0) return EMPTY_TOOLS;
  const ordered = [...selected.values()].sort((a, b) => a.order - b.order);
  const tools: SnapshotTool[] = [];
  const placed = new Set<string>();
  const place = (tool: SnapshotTool) => {
    if (placed.has(tool.toolCallId)) return;
    placed.add(tool.toolCallId);
    tools.push(tool);
    const children = (index.children.get(tool.toolCallId) ?? []).flatMap(
      (id) => selected.get(id) ?? [],
    );
    for (const child of children.sort((a, b) => a.order - b.order)) place(child.tool);
  };
  for (const { tool } of ordered)
    if (!tool.parentToolCallId || !selected.has(tool.parentToolCallId)) place(tool);
  // Calls whose parents only name each other still belong to the message.
  for (const { tool } of ordered) place(tool);
  return tools;
}

function savedToolIntent(intents: AgentSnapshot["toolIntents"], id: string) {
  if (!intents || !Object.hasOwn(intents, id)) return undefined;
  const description: unknown = intents[id];
  return typeof description === "string" ? description : undefined;
}

/** Reconstructs tool observations from the transcript, with live results overriding settled history. */
export function getTools(snapshot: AgentSnapshot): SnapshotTool[] {
  const baseTools = getTranscriptTools(snapshot.transcript);
  const operation = snapshot.operation;
  const active =
    operation?.status === "running" &&
    !snapshot.recoveryRequired &&
    !snapshot.faulted &&
    !snapshot.blockedReason;
  const streamingParts =
    active && !operation.retry && !operation.deferred
      ? operation.streamingMessage?.content
      : undefined;
  const runningTools = operation?.runningTools;
  const intents = snapshot.toolIntents;
  const hasStreamingCalls = Boolean(streamingParts?.some((part) => part.type === "toolCall"));
  const hasRunningTools = Boolean(runningTools?.length);
  const intentKeys = intents ? Object.keys(intents) : undefined;
  const hasIntents = Boolean(intentKeys?.length);

  if (!hasStreamingCalls && !hasRunningTools && !hasIntents) {
    return [...baseTools.values()];
  }

  const tools = new Map(baseTools);
  if (streamingParts && hasStreamingCalls) {
    for (const part of streamingParts) {
      if (part.type !== "toolCall" || tools.has(part.id)) continue;
      const { args, meta } = extractHarnessTool(part.arguments);
      if (meta) {
        tools.set(part.id, {
          toolCallId: part.id,
          toolName: part.name,
          args,
          status: harnessStatus(meta, part.id, snapshot),
          ...(meta.description ? { description: meta.description } : {}),
          ...(meta.parentCallId ? { parentToolCallId: meta.parentCallId } : {}),
          ...(meta.output !== undefined
            ? { result: { content: [{ type: "text", text: meta.output }] } }
            : {}),
          ...(meta.isError || meta.status === "error" ? { isError: true } : {}),
        });
      } else {
        tools.set(part.id, {
          toolCallId: part.id,
          toolName: part.name,
          args,
          status: "generating",
        });
      }
    }
  }
  if (runningTools) {
    for (const tool of runningTools) tools.set(tool.toolCallId, tool);
  }
  if (intents && intentKeys) {
    for (const id of intentKeys) {
      const tool = tools.get(id);
      if (!tool || tool.description !== undefined) continue;
      const description = savedToolIntent(intents, id);
      if (!description) continue;
      tools.set(
        id,
        baseTools.get(id) === tool
          ? withToolDescription(tool, description)
          : { ...tool, description },
      );
    }
  }
  return [...tools.values()];
}
