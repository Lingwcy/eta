import { buildHarnessToolCallUpdate, normalizeHarnessToolArgs } from "../tool-normalizer.ts";
import type { HarnessStreamEvent, HarnessToolCallUpdate, HarnessUsage } from "../types.ts";
import { childSessionReport, standardSubagentReport, type ChildReport } from "./children.ts";
import { isLostNotice, SessionLostError, type AcpDialect } from "./dialects.ts";
import { objects, record, string, type Fields } from "./peer.ts";

const MAX_CHILD_REPLY = 16_384;
const MAX_CHILDREN = 256;

interface Child {
  label: string;
  parentId?: string;
  state: NonNullable<ChildReport["state"]>;
  /** The step showing this child: the call that started it, or one of its own. */
  callId: string;
  reply: string;
  error?: string;
}

const CHILD_STATUS = {
  working: "running",
  idle: "settled",
  completed: "settled",
  failed: "error",
  stopped: "stopped",
} as const;

const isTextChunk = (update?: Fields) =>
  update?.sessionUpdate === "agent_message_chunk" ||
  update?.sessionUpdate === "agent_thought_chunk";

function parseUsage(raw: unknown): HarnessUsage | undefined {
  const usage = record(raw);
  if (!usage) return;
  const count = (n: unknown) =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;
  return {
    input: count(usage.inputTokens),
    output: count(usage.outputTokens),
    cacheRead: count(usage.cachedReadTokens),
    cacheWrite: count(usage.cachedWriteTokens),
  };
}

function toolOutput(update: Fields): string | undefined {
  const raw = record(update.rawOutput);
  const output = [raw?.combinedOutput, raw?.combined_output, raw?.stdout, raw?.output].find(
    (item) => typeof item === "string",
  );
  if (typeof output === "string") {
    const stderr = string(raw?.stderr);
    return stderr ? [output, stderr].filter(Boolean).join("\n") : output;
  }
  const text = objects(update.content)
    .flatMap((part) => {
      const content = record(part.content);
      if (content?.type === "text" && typeof content.text === "string") return [content.text];
      if (part.type === "diff" && typeof part.newText === "string")
        return [
          [
            part.path,
            typeof part.oldText === "string" ? part.oldText.replace(/^/gm, "- ") : undefined,
            part.newText.replace(/^/gm, "+ "),
          ]
            .filter(Boolean)
            .join("\n"),
        ];
      return [];
    })
    .join("\n");
  if (text) return text;
  if (typeof update.rawOutput === "string") return update.rawOutput;
  if (update.rawOutput != null && !Array.isArray(update.content))
    return JSON.stringify(update.rawOutput);
  return undefined;
}

function toolUpdate(
  value: Fields,
  callId: string,
  parentCallId: string | undefined,
  previous?: HarnessToolCallUpdate,
): HarnessToolCallUpdate {
  const claude = string(record(record(value._meta)?.claudeCode)?.toolName);
  const rawName =
    [claude, value.name, previous?.rawName, value.kind, value.title]
      .map(string)
      .find((name) => name !== undefined) ?? "tool";
  const args = record(value.rawInput) ?? record(value.args);
  const path =
    objects(value.locations)[0]?.path ??
    objects(value.content).find((part) => part.type === "diff")?.path;
  const rawArgs = { ...previous?.args, ...normalizeHarnessToolArgs(args) };
  if (typeof path === "string" && !rawArgs.path) rawArgs.path = path;
  const raw = record(value.rawOutput);
  const exit = raw?.exitCode ?? raw?.exit_code;
  const status =
    value.status === "failed" || (typeof exit === "number" && exit !== 0)
      ? "error"
      : value.status === "completed"
        ? "settled"
        : value.status === "pending"
          ? "pending"
          : value.status === "in_progress"
            ? "running"
            : (previous?.status ?? "running");
  const tool = {
    ...buildHarnessToolCallUpdate({
      callId,
      rawName,
      status,
      rawArgs,
      output: toolOutput(value) ?? previous?.output,
    }),
    ...(parentCallId ? { parentCallId } : {}),
  };
  if (tool.description !== rawName) return tool;
  const title = string(value.title)?.trim();
  return { ...tool, description: title || previous?.description || rawName };
}

/** Turns one turn's ACP updates into harness events, including those of the agent's subagents. */
export class TurnEvents {
  /** Changes whenever anything arrives, so the turn can tell activity from quiet. */
  activity = 0;
  private readonly tools = new Map<string, HarnessToolCallUpdate>();
  private readonly children = new Map<string, Child>();
  /** Children whose step already shows them. */
  private readonly shown = new Set<string>();
  private finalText = "";
  private usage: HarnessUsage | undefined;
  notice: Error | undefined;

  private readonly rootId: string;
  private readonly dialect: AcpDialect;
  private readonly emit: (event: HarnessStreamEvent) => void;

  constructor(rootId: string, dialect: AcpDialect, emit: (event: HarnessStreamEvent) => void) {
    this.rootId = rootId;
    this.dialect = dialect;
    this.emit = emit;
  }

  /** Whether the prompt already produced something, so sending it again could repeat work. */
  get started(): boolean {
    return this.activity > 0;
  }

  get hasWorkingChildren(): boolean {
    return [...this.children.values()].some((child) => child.state === "working");
  }

  notification(method: string, params: Fields): void {
    const reported = childSessionReport(method, params);
    if (reported) return this.child(reported);
    const update = record(params.update) ?? (params.sessionUpdate ? params : undefined);
    if (!update || record(params._meta)?.isReplay === true) return;
    const child = standardSubagentReport(update) ?? this.dialect.child?.(update);
    if (child) return this.child(child);
    if (method !== "session/update") return;
    if (params.sessionId === this.rootId) this.root(update);
    else if (typeof params.sessionId === "string" && this.children.has(params.sessionId))
      this.child({ id: params.sessionId, update });
  }

  /** The tool a permission request is about, shown even if the agent did not announce it. */
  permissionTool(sessionId: unknown, value: Fields): HarnessToolCallUpdate | undefined {
    const id = string(value.toolCallId);
    if (!id) return;
    const owner =
      typeof sessionId === "string" && sessionId !== this.rootId
        ? sessionId
        : this.dialect.toolOwner?.(this.rootId, id);
    return this.tool({ status: "pending", ...value }, id, owner);
  }

  denied(tool: HarnessToolCallUpdate): void {
    this.publish({ ...tool, status: "error", isError: true });
  }

  finish(result: Fields): { finalText: string; usage?: HarnessUsage } {
    // A prompt can return while a tool or a child is unfinished. That is not success.
    this.stopUnfinished();
    this.onUsage(result.usage);
    if (this.notice) throw this.notice;
    return { finalText: this.finalText, usage: this.usage };
  }

  stopUnfinished(): void {
    for (const [id, child] of this.children) this.publishChild(id, child);
    for (const tool of this.tools.values()) {
      if (tool.status === "pending" || tool.status === "running")
        this.publish({ ...tool, status: "stopped" });
    }
  }

  private root(update: Fields): void {
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const content = record(update.content);
        if (content?.type !== "text" || typeof content.text !== "string" || !content.text) return;
        this.activity++;
        if (update.sessionUpdate === "agent_thought_chunk") {
          this.emit({ type: "thinking_delta", delta: content.text });
          return;
        }
        const failure = this.dialect.failureNotice?.(content.text);
        // Any later reply means the agent got past the failure.
        this.notice =
          failure === undefined
            ? undefined
            : isLostNotice(this.dialect, content.text)
              ? new SessionLostError(failure)
              : new Error(failure);
        if (this.notice) return;
        this.finalText += content.text;
        this.emit({ type: "text_delta", delta: content.text });
        return;
      }
      case "usage_update":
        this.onUsage(record(record(update._meta)?.antigravity)?.turnUsage);
        return;
      case "tool_call":
      case "tool_call_update": {
        const id = string(update.toolCallId);
        if (id) this.tool(update, id, this.dialect.toolOwner?.(this.rootId, id));
      }
    }
  }

  private child(report: ChildReport): void {
    if (report.id === this.rootId) return;
    let child = this.children.get(report.id);
    if (!child) {
      if (this.children.size >= MAX_CHILDREN) return;
      const callId = this.launchCall(report.label) ?? `agent:${report.id}`;
      child = { label: "Subagent", state: "working", reply: "", callId };
      this.children.set(report.id, child);
    }
    this.activity++;
    child.label = report.label ?? child.label;
    child.parentId = report.parentId ?? child.parentId;
    // Clearing away a child that had finished its work does not undo that work.
    child.state =
      child.state === "idle" && report.state === "stopped"
        ? "completed"
        : (report.state ?? child.state);
    child.error = report.error ?? child.error;
    const { update } = report;
    const text = record(update?.content);
    if (update?.sessionUpdate === "agent_message_chunk" && typeof text?.text === "string")
      child.reply = (child.reply + text.text).slice(-MAX_CHILD_REPLY);
    // Streamed text waits for the next state change or tool call, so a long reply is not
    // republished once per chunk.
    if (!isTextChunk(update) || report.state || !this.shown.has(report.id))
      this.publishChild(report.id, child);
    const callId = string(update?.toolCallId);
    if (update && callId && /^tool_call(_update)?$/.test(String(update.sessionUpdate)))
      this.tool(update, callId, report.id);
    if (child.state !== "working" && child.state !== "idle")
      for (const tool of this.tools.values())
        if (
          tool.parentCallId === child.callId &&
          (tool.status === "pending" || tool.status === "running")
        )
          this.publish({ ...tool, status: "stopped" });
  }

  /** The step that started a child of this name and does not show another one yet. */
  private launchCall(label?: string): string | undefined {
    if (!label) return;
    const taken = new Set([...this.children.values()].map((child) => child.callId));
    for (const tool of this.tools.values()) {
      const name = taken.has(tool.callId) ? undefined : this.dialect.launch?.(tool);
      // Swarm members carry their model after the name.
      if (name && (label === name || label.startsWith(`${name} (`))) return tool.callId;
    }
  }

  private publishChild(id: string, child: Child): void {
    const output = child.error ?? child.reply;
    const status = CHILD_STATUS[child.state];
    const previous = this.tools.get(child.callId);
    if (
      this.shown.has(id) &&
      previous?.status === status &&
      previous.description === child.label &&
      previous.output === (output || undefined)
    )
      return;
    const parent = child.parentId === undefined ? undefined : this.children.get(child.parentId);
    this.shown.add(id);
    this.publish({
      callId: child.callId,
      rawName: previous?.rawName ?? "subagent",
      name: "subagent",
      args: previous?.args ?? {},
      status,
      description: child.label,
      ...(parent ? { parentCallId: parent.callId } : {}),
      ...(output ? { output } : {}),
      ...(status === "error" ? { isError: true } : {}),
    });
  }

  private tool(update: Fields, id: string, owner?: string): HarnessToolCallUpdate {
    this.activity++;
    if (owner && !this.children.has(owner)) this.child({ id: owner });
    const parent = owner ? this.children.get(owner)?.callId : undefined;
    // Two children may number their calls alike.
    const callId = owner && !id.startsWith(`${owner}:`) ? `${owner}:${id}` : id;
    const tool = toolUpdate(
      this.dialect.tool?.(update) ?? update,
      callId,
      parent,
      this.tools.get(callId),
    );
    const started = [...this.children].find(([, child]) => child.callId === callId);
    // The call returns once its child runs; from then on the step follows the child.
    if (started) this.publishChild(...started);
    else this.publish(tool);
    return tool;
  }

  private publish(tool: HarnessToolCallUpdate): void {
    this.tools.set(tool.callId, tool);
    this.emit({ type: "tool_call", tool });
  }

  private onUsage(value: unknown): void {
    const next = parseUsage(value);
    if (
      !next ||
      (this.usage?.input === next.input &&
        this.usage.output === next.output &&
        this.usage.cacheRead === next.cacheRead &&
        this.usage.cacheWrite === next.cacheWrite)
    )
      return;
    this.usage = next;
    this.emit({ type: "usage", usage: next });
  }
}
