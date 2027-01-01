import { messageText } from "@eta/core/agent/message-text";
import type { AgentBridge, AgentEvent } from "../../../src/bridge.ts";
import type { AgentSnapshot, SnapshotTool } from "@eta/core/agent/protocol";

export type ThreadActivityBadge =
  | "python"
  | "typescript"
  | "javascript"
  | "react"
  | "rust"
  | "go"
  | "git"
  | "docker"
  | "node"
  | "json"
  | "css"
  | "markdown"
  | "html"
  | "image"
  | "bash"
  | "read"
  | "edit"
  | "write"
  | "search"
  | "web"
  | "web_fetch"
  | "computer"
  | "mcp"
  | "subagent"
  | "schedule"
  | "tool"
  | "approval"
  | "question"
  | "compacting"
  | "writing"
  | "thinking";

export interface ThreadActivityDetail {
  readonly badge: ThreadActivityBadge;
  readonly summary?: string;
}

const DEFAULT_ACTIVITY: ThreadActivityDetail = { badge: "thinking" };

const SETUP_COMMANDS = new Set(["cd", "pushd", "popd", "export", "unset", "set", "mkdir", "true"]);
const SIMPLE_WRAPPERS = new Set(["env", "sudo", "time", "nohup", "nice", "command", "exec"]);
const SUBCOMMAND_RUNNERS = new Map<
  string,
  { subcommands: ReadonlySet<string>; fallback: ThreadActivityBadge }
>([
  ["uv", { subcommands: new Set(["run"]), fallback: "python" }],
  ["poetry", { subcommands: new Set(["run"]), fallback: "python" }],
  ["pipenv", { subcommands: new Set(["run"]), fallback: "python" }],
  ["conda", { subcommands: new Set(["run"]), fallback: "python" }],
  ["mamba", { subcommands: new Set(["run"]), fallback: "python" }],
  ["npx", { subcommands: new Set(), fallback: "node" }],
  ["pnpx", { subcommands: new Set(), fallback: "node" }],
  ["bunx", { subcommands: new Set(), fallback: "node" }],
  ["pnpm", { subcommands: new Set(["exec", "dlx"]), fallback: "node" }],
  ["npm", { subcommands: new Set(["exec"]), fallback: "node" }],
  ["yarn", { subcommands: new Set(["dlx"]), fallback: "node" }],
  ["bun", { subcommands: new Set(["x"]), fallback: "node" }],
]);

const COMMAND_BADGES = new Map<string, ThreadActivityBadge>([
  ["python", "python"],
  ["python3", "python"],
  ["pytest", "python"],
  ["pip", "python"],
  ["pip3", "python"],
  ["uv", "python"],
  ["poetry", "python"],
  ["pipenv", "python"],
  ["ruff", "python"],
  ["mypy", "python"],
  ["pyright", "python"],
  ["flake8", "python"],
  ["black", "python"],
  ["ipython", "python"],
  ["jupyter", "python"],
  ["uvicorn", "python"],
  ["gunicorn", "python"],
  ["flask", "python"],
  ["django-admin", "python"],
  ["celery", "python"],
  ["conda", "python"],
  ["mamba", "python"],
  ["git", "git"],
  ["gh", "git"],
  ["glab", "git"],
  ["git-lfs", "git"],
  ["docker", "docker"],
  ["docker-compose", "docker"],
  ["podman", "docker"],
  ["kubectl", "docker"],
  ["helm", "docker"],
  ["colima", "docker"],
  ["cargo", "rust"],
  ["rustc", "rust"],
  ["rustup", "rust"],
  ["rustfmt", "rust"],
  ["clippy", "rust"],
  ["cargo-nextest", "rust"],
  ["go", "go"],
  ["gofmt", "go"],
  ["golangci-lint", "go"],
  ["gopls", "go"],
  ["tsc", "typescript"],
  ["tsx", "typescript"],
  ["ts-node", "typescript"],
  ["tsdown", "typescript"],
  ["node", "node"],
  ["npm", "node"],
  ["npx", "node"],
  ["pnpm", "node"],
  ["pnpx", "node"],
  ["yarn", "node"],
  ["bun", "node"],
  ["bunx", "node"],
  ["deno", "node"],
  ["vite", "node"],
  ["vitest", "node"],
  ["vp", "node"],
  ["esbuild", "node"],
  ["rollup", "node"],
  ["webpack", "node"],
  ["next", "node"],
  ["nuxt", "node"],
  ["eslint", "node"],
  ["prettier", "node"],
  ["oxlint", "node"],
  ["oxfmt", "node"],
  ["jest", "node"],
  ["playwright", "node"],
  ["turbo", "node"],
  ["curl", "web_fetch"],
  ["wget", "web_fetch"],
  ["http", "web_fetch"],
  ["httpie", "web_fetch"],
]);

const EXTENSION_BADGES = new Map<string, ThreadActivityBadge>([
  ["py", "python"],
  ["pyi", "python"],
  ["ipynb", "python"],
  ["tsx", "react"],
  ["jsx", "react"],
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["rs", "rust"],
  ["go", "go"],
  ["json", "json"],
  ["jsonc", "json"],
  ["json5", "json"],
  ["css", "css"],
  ["scss", "css"],
  ["sass", "css"],
  ["less", "css"],
  ["md", "markdown"],
  ["mdx", "markdown"],
  ["html", "html"],
  ["htm", "html"],
  ["vue", "html"],
  ["svelte", "html"],
  ["astro", "html"],
  ["png", "image"],
  ["jpg", "image"],
  ["jpeg", "image"],
  ["webp", "image"],
  ["gif", "image"],
  ["svg", "image"],
  ["ico", "image"],
  ["sh", "bash"],
  ["bash", "bash"],
  ["zsh", "bash"],
  ["fish", "bash"],
]);

function clipSummary(value: string, maxLen = 64): string | undefined {
  const firstLine = value
    .trim()
    .split(/\r\n|\r|\n/, 1)[0]
    ?.replace(/\s+/gu, " ")
    .trim();
  if (!firstLine) return undefined;
  return firstLine.length <= maxLen ? firstLine : `${firstLine.slice(0, maxLen - 1)}…`;
}

function unwrapArgs(tool: SnapshotTool): Record<string, unknown> | undefined {
  let args: unknown = tool.args;
  if (args && typeof args === "object" && !Array.isArray(args) && "preview" in args) {
    const preview = (args as Record<string, unknown>).preview;
    if (typeof preview === "string") {
      try {
        args = JSON.parse(preview);
      } catch {
        return undefined;
      }
    }
  }
  return args && typeof args === "object" && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : undefined;
}

function firstStringArg(
  args: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!args) return undefined;
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function extractFilePath(args: Record<string, unknown> | undefined): string | undefined {
  const direct = firstStringArg(args, [
    "path",
    "file_path",
    "TargetFile",
    "AbsolutePath",
    "FilePath",
    "Path",
  ]);
  if (direct) return direct;
  if (args && Array.isArray(args.changes)) {
    for (const entry of args.changes) {
      if (entry && typeof entry === "object" && "path" in entry && typeof entry.path === "string") {
        const trimmed = entry.path.trim();
        if (trimmed) return trimmed;
      }
    }
  }
  return undefined;
}

function canonicalToolKind(rawName: string): ThreadActivityBadge {
  const normalized = rawName.trim().toLowerCase();
  if (
    normalized === "bash" ||
    normalized === "shell" ||
    normalized === "run_command" ||
    normalized === "command_execution" ||
    normalized === "exec_command" ||
    normalized === "send_command_input" ||
    normalized === "command_status"
  ) {
    return "bash";
  }
  if (
    normalized === "read" ||
    normalized === "read_file" ||
    normalized === "view_file" ||
    normalized === "view_file_outline" ||
    normalized === "view_code_item" ||
    normalized === "list_dir" ||
    normalized === "ls"
  ) {
    return "read";
  }
  if (
    normalized === "edit" ||
    normalized === "edit_file" ||
    normalized === "replace_file_content" ||
    normalized === "multi_replace_file_content" ||
    normalized === "file_change" ||
    normalized === "apply_patch" ||
    normalized === "sed_file" ||
    normalized === "notebook_edit" ||
    normalized === "str_replace"
  ) {
    return "edit";
  }
  if (
    normalized === "write" ||
    normalized === "write_file" ||
    normalized === "write_to_file" ||
    normalized === "create_file"
  ) {
    return "write";
  }
  if (
    normalized === "search" ||
    normalized === "grep" ||
    normalized === "grep_search" ||
    normalized === "find" ||
    normalized === "find_by_name" ||
    normalized === "glob"
  ) {
    return "search";
  }
  if (normalized === "web_fetch" || normalized === "fetch" || normalized === "read_url_content") {
    return "web_fetch";
  }
  if (
    normalized === "web" ||
    normalized === "web_search" ||
    normalized === "search_web" ||
    normalized === "open_browser_url" ||
    normalized === "read_browser_page" ||
    normalized.startsWith("browser_")
  ) {
    return "web";
  }
  if (normalized === "computer") return "computer";
  if (
    normalized === "subagent" ||
    normalized === "invoke_subagent" ||
    normalized === "run_workflow" ||
    normalized === "manage_subagents" ||
    normalized === "collab_tool_call"
  ) {
    return "subagent";
  }
  if (
    normalized === "mcp" ||
    normalized === "call_mcp_tool" ||
    normalized === "mcp_tool_call" ||
    normalized.startsWith("mcp__") ||
    normalized.startsWith("mcp:")
  ) {
    return "mcp";
  }
  if (normalized === "schedule") return "schedule";
  return "tool";
}

function commandBasename(token: string): string {
  const unquoted = token.replace(/^['"]|['"]$/gu, "");
  const slash = Math.max(unquoted.lastIndexOf("/"), unquoted.lastIndexOf("\\"));
  return (slash >= 0 ? unquoted.slice(slash + 1) : unquoted).toLowerCase();
}

function matchExecutableBadge(token: string): ThreadActivityBadge | undefined {
  const base = commandBasename(token);
  if (!base) return undefined;
  const direct = COMMAND_BADGES.get(base);
  if (direct) return direct;
  if (/^python3?(?:\.\d+)*$/u.test(base)) return "python";
  if (base.endsWith(".py")) return "python";
  if (base.endsWith(".ts") || base.endsWith(".mts")) return "typescript";
  if (base.endsWith(".js") || base.endsWith(".mjs")) return "node";
  return undefined;
}

function tokenizeSegment(segment: string): string[] {
  const matches = segment.match(/(?:"[^"]*"|'[^']*'|[^\s|]+)/gu);
  return matches ?? [];
}

function detectSegmentBadge(segment: string): { badge?: ThreadActivityBadge; setup: boolean } {
  const primaryPipe = segment.split("|", 1)[0] ?? "";
  const tokens = tokenizeSegment(primaryPipe);
  let index = 0;

  while (index < tokens.length) {
    const token = tokens[index]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) {
      index++;
      continue;
    }
    const base = commandBasename(token);
    if (SIMPLE_WRAPPERS.has(base)) {
      index++;
      while (index < tokens.length && tokens[index]!.startsWith("-")) index++;
      continue;
    }
    if (base === "timeout") {
      index++;
      while (index < tokens.length && tokens[index]!.startsWith("-")) index++;
      // Skip timeout's duration operand (e.g. `timeout 30 python3 ...`).
      if (index < tokens.length) index++;
      continue;
    }
    break;
  }

  const head = tokens[index];
  if (!head) return { setup: true };
  const base = commandBasename(head);
  if (SETUP_COMMANDS.has(base)) return { setup: true };

  const runner = SUBCOMMAND_RUNNERS.get(base);
  if (runner) {
    let nextIndex = index + 1;
    while (nextIndex < tokens.length && tokens[nextIndex]!.startsWith("-")) nextIndex++;
    if (runner.subcommands.size > 0) {
      const sub = tokens[nextIndex] ? commandBasename(tokens[nextIndex]!) : "";
      if (runner.subcommands.has(sub)) {
        nextIndex++;
        while (nextIndex < tokens.length && tokens[nextIndex]!.startsWith("-")) nextIndex++;
        const inner = tokens[nextIndex];
        if (inner) {
          const innerBadge = matchExecutableBadge(inner);
          if (innerBadge) return { badge: innerBadge, setup: false };
        }
      }
      return { badge: runner.fallback, setup: false };
    }
    const inner = tokens[nextIndex];
    if (inner) {
      const innerBadge = matchExecutableBadge(inner);
      if (innerBadge) return { badge: innerBadge, setup: false };
    }
    return { badge: runner.fallback, setup: false };
  }

  return { badge: matchExecutableBadge(head), setup: false };
}

/** Infer a specific runtime or tool icon from a shell command without matching bare arguments. */
export function detectCommandBadge(command: string): ThreadActivityBadge | undefined {
  const segments = command.split(/&&|\|\||;|\r?\n/u);
  for (const raw of segments) {
    const segment = raw.trim();
    if (!segment) continue;
    const result = detectSegmentBadge(segment);
    if (result.badge) return result.badge;
    if (!result.setup) return undefined;
  }
  return undefined;
}

/** Infer a language or file-type icon from a file path when reading, editing, or writing. */
export function detectFileBadge(filePath: string): ThreadActivityBadge | undefined {
  const trimmed = filePath.trim();
  if (!trimmed) return undefined;
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const name = (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).toLowerCase();
  if (!name) return undefined;
  if (
    name === "dockerfile" ||
    name.endsWith(".dockerfile") ||
    /^docker-compose(?:\.[^.]+)?\.ya?ml$/u.test(name)
  ) {
    return "docker";
  }
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return undefined;
  return EXTENSION_BADGES.get(name.slice(dot + 1));
}

function summarizeTool(tool: SnapshotTool, args: Record<string, unknown> | undefined) {
  if (tool.description?.trim()) return clipSummary(tool.description);
  const target =
    firstStringArg(args, [
      "command",
      "CommandLine",
      "Command",
      "Cmd",
      "path",
      "file_path",
      "TargetFile",
      "AbsolutePath",
      "query",
      "pattern",
      "url",
    ]) ?? extractFilePath(args);
  return target ? clipSummary(target) : undefined;
}

function classifyTool(tool: SnapshotTool): ThreadActivityDetail {
  const kind = canonicalToolKind(tool.toolName);
  // Avoid churning icons or tooltip text while tool JSON arguments are still streaming in.
  if (tool.status === "generating") {
    return { badge: kind };
  }
  const args = unwrapArgs(tool);
  const summary = summarizeTool(tool, args);
  if (kind === "bash") {
    const command = firstStringArg(args, ["command", "CommandLine", "Command", "Cmd", "input"]);
    const badge = command ? (detectCommandBadge(command) ?? "bash") : "bash";
    return summary ? { badge, summary } : { badge };
  }
  if (kind === "read" || kind === "edit" || kind === "write") {
    const filePath = extractFilePath(args);
    const badge = filePath ? (detectFileBadge(filePath) ?? kind) : kind;
    return summary ? { badge, summary } : { badge };
  }
  return summary ? { badge: kind, summary } : { badge: kind };
}

function pickActiveTool(tools: readonly SnapshotTool[]): SnapshotTool | undefined {
  const active = tools.filter(
    (tool) =>
      tool.status === "running" || tool.status === "pending" || tool.status === "generating",
  );
  if (!active.length) return undefined;
  const nonWrapper = active.filter((tool) => tool.toolName !== "codemode");
  const pool = nonWrapper.length ? nonWrapper : active;
  return (
    pool.findLast((tool) => tool.status === "running") ??
    pool.findLast((tool) => tool.status === "pending") ??
    pool.at(-1)
  );
}

/** Derive a discrete sidebar activity badge and short summary from a live thread snapshot. */
export function classifyThreadActivity(snapshot: AgentSnapshot): ThreadActivityDetail {
  const operation = snapshot.operation;
  const runningTools = operation?.runningTools ?? [];
  const waitingTool = runningTools.findLast((tool) => tool.status === "waiting");
  const question = snapshot.approvals?.length ? undefined : snapshot.questions?.[0];
  if (question) return { badge: "question", summary: question.questions[0]!.question };
  if (operation?.waitingForApproval || snapshot.approvals?.length || waitingTool) {
    const summary = waitingTool ? summarizeTool(waitingTool, unwrapArgs(waitingTool)) : undefined;
    return summary ? { badge: "approval", summary } : { badge: "approval" };
  }

  if (operation) {
    const activeTool = pickActiveTool(runningTools);
    if (activeTool) return classifyTool(activeTool);

    const content = operation.streamingMessage?.content ?? [];
    const activePart = content.findLast((part) =>
      part.type === "text"
        ? Boolean(part.text?.trim())
        : part.type === "thinking"
          ? Boolean(part.thinking?.trim())
          : true,
    );
    if (activePart?.type === "toolCall") {
      return { badge: canonicalToolKind(activePart.name ?? "") };
    }
    if (activePart?.type === "text") {
      return { badge: "writing" };
    }
    if (activePart?.type === "thinking") {
      return DEFAULT_ACTIVITY;
    }
    if (operation.waitingForSubagents) {
      return { badge: "subagent" };
    }
  }

  if (snapshot.compacting) {
    return { badge: "compacting" };
  }

  if (
    snapshot.subagents?.some(
      (child) =>
        child.status === "running" || child.status === "queued" || child.status === "paused",
    )
  ) {
    return { badge: "subagent" };
  }

  return DEFAULT_ACTIVITY;
}

function sameActivity(a: ThreadActivityDetail, b: ThreadActivityDetail): boolean {
  return a.badge === b.badge && a.summary === b.summary;
}

export function hasThreadActivity(snapshot: AgentSnapshot) {
  return Boolean(
    (snapshot.operation ||
      snapshot.compacting ||
      snapshot.subagents?.some(
        (child) =>
          child.status === "running" || child.status === "queued" || child.status === "paused",
      )) &&
    !snapshot.recoveryRequired &&
    !snapshot.faulted,
  );
}

export type ThreadActivityEvent =
  | {
      readonly kind: "approval";
      readonly threadId: string;
      readonly requestId: string;
      readonly summary?: string;
    }
  | {
      readonly kind: "question";
      readonly threadId: string;
      readonly requestId: string;
      readonly summary?: string;
    }
  | {
      readonly kind: "completed";
      readonly threadId: string;
      readonly operationId: string;
      readonly replyText?: string;
    }
  | {
      readonly kind: "failed";
      readonly threadId: string;
      readonly operationId: string;
      readonly errorMessage?: string;
    };

export interface WatchThreadOptions {
  /** Prior `lastResult.operationId` before a newly admitted run, enabling fast-settlement detection. */
  readonly previousLastResultId?: string | null;
}

function extractLastAssistantReply(snapshot: AgentSnapshot): string | undefined {
  for (let index = snapshot.transcript.length - 1; index >= 0; index--) {
    const message = snapshot.transcript[index]!.message;
    if (message.role === "user") return undefined;
    if (message.role !== "assistant") continue;
    const text = messageText(message).trim();
    if (text) return text;
  }
  return undefined;
}

interface ThreadWatchState {
  unsubscribe?: () => void;
  detail: ThreadActivityDetail;
  observedActive: boolean;
  allowImmediateSettlement: boolean;
  hasExplicitBaseline: boolean;
  baselineLastResultId?: string;
  seenOperationId?: string;
  readonly emittedApprovals: Set<string>;
  readonly emittedQuestions: Set<string>;
}

/** Watches only known active threads so changing views does not lose their completion events. */
export class ThreadActivity {
  private readonly watches = new Map<string, ThreadWatchState>();
  private readonly listeners = new Set<() => void>();
  private readonly activityListeners = new Set<() => void>();
  private readonly eventListeners = new Set<(event: ThreadActivityEvent) => void>();
  private running: ReadonlySet<string> = new Set();
  private activities: ReadonlyMap<string, ThreadActivityDetail> = new Map();

  constructor(private readonly bridge: Pick<AgentBridge, "subscribe">) {}

  getSnapshot = () => this.running;
  getActivities = () => this.activities;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  subscribeActivities = (listener: () => void) => {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  };
  subscribeEvents = (listener: (event: ThreadActivityEvent) => void) => {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  };

  watch(id: string, options?: WatchThreadOptions) {
    const existing = this.watches.get(id);
    if (existing) {
      if (options?.previousLastResultId !== undefined && !existing.observedActive) {
        existing.allowImmediateSettlement = true;
        existing.hasExplicitBaseline = true;
        existing.baselineLastResultId = options.previousLastResultId ?? undefined;
      }
      return;
    }
    const hasExplicitBaseline = options?.previousLastResultId !== undefined;
    const watch: ThreadWatchState = {
      detail: DEFAULT_ACTIVITY,
      observedActive: false,
      allowImmediateSettlement: hasExplicitBaseline,
      hasExplicitBaseline,
      baselineLastResultId: options?.previousLastResultId ?? undefined,
      emittedApprovals: new Set(),
      emittedQuestions: new Set(),
    };
    this.watches.set(id, watch);
    this.update(true);
    const onEvent = (event: AgentEvent) => {
      if (this.watches.get(id) !== watch) return;
      // A transport error says nothing about execution; keep the subscription alive to recover.
      if (event.type !== "snapshot") return;
      const snapshot = event.value.snapshot;
      if (!hasThreadActivity(snapshot)) {
        this.watches.delete(id);
        watch.unsubscribe?.();
        this.update(true);
        this.emitTerminalEvent(id, watch, snapshot);
        return;
      }
      if (!watch.observedActive) {
        watch.observedActive = true;
        if (!watch.hasExplicitBaseline) {
          watch.baselineLastResultId = snapshot.lastResult?.operationId;
        }
      }
      if (snapshot.operation?.id) {
        watch.seenOperationId = snapshot.operation.id;
      }
      const next = classifyThreadActivity(snapshot);
      if (!sameActivity(watch.detail, next)) {
        watch.detail = next;
        this.update(false);
      }
      this.emitAttentionEvents(id, watch, snapshot);
    };
    try {
      const unsubscribe = this.bridge.subscribe(id, onEvent);
      if (this.watches.get(id) === watch) watch.unsubscribe = unsubscribe;
      else unsubscribe();
    } catch {
      this.watches.delete(id);
      this.update(true);
    }
  }

  dispose() {
    const watches = [...this.watches.values()];
    this.watches.clear();
    for (const watch of watches) watch.unsubscribe?.();
    this.update(true);
  }

  private emitEvent(event: ThreadActivityEvent) {
    for (const listener of this.eventListeners) listener(event);
  }

  private emitAttentionEvents(id: string, watch: ThreadWatchState, snapshot: AgentSnapshot) {
    const pendingApprovals = snapshot.approvals?.filter(
      (approval) => approval.status === "pending",
    );
    const userApproval = pendingApprovals?.find(
      (approval) => approval.review?.status !== "reviewing",
    );
    if (userApproval) {
      if (!watch.emittedApprovals.has(userApproval.id)) {
        watch.emittedApprovals.add(userApproval.id);
        const summary = clipSummary(userApproval.reason) ?? clipSummary(userApproval.tool);
        this.emitEvent({
          kind: "approval",
          threadId: id,
          requestId: userApproval.id,
          ...(summary ? { summary } : {}),
        });
      }
      return;
    }
    if (pendingApprovals?.length) {
      // Automatic review is evaluating this approval; wait before notifying the user.
      return;
    }
    const question = snapshot.questions?.[0];
    if (question) {
      if (!watch.emittedQuestions.has(question.id)) {
        watch.emittedQuestions.add(question.id);
        const prompt = question.questions[0]?.question;
        const summary = prompt ? clipSummary(prompt, 120) : undefined;
        this.emitEvent({
          kind: "question",
          threadId: id,
          requestId: question.id,
          ...(summary ? { summary } : {}),
        });
      }
      return;
    }
    if (snapshot.operation?.waitingForApproval) {
      const waitingTool = snapshot.operation.runningTools.findLast(
        (tool) => tool.status === "waiting",
      );
      if (waitingTool && !watch.emittedApprovals.has(waitingTool.toolCallId)) {
        watch.emittedApprovals.add(waitingTool.toolCallId);
        const summary =
          summarizeTool(waitingTool, unwrapArgs(waitingTool)) ?? clipSummary(waitingTool.toolName);
        this.emitEvent({
          kind: "approval",
          threadId: id,
          requestId: waitingTool.toolCallId,
          ...(summary ? { summary } : {}),
        });
      }
    }
  }

  private emitTerminalEvent(id: string, watch: ThreadWatchState, snapshot: AgentSnapshot) {
    if (!watch.observedActive && !watch.allowImmediateSettlement) return;
    const result = snapshot.lastResult;
    if (result?.status === "aborted") return;
    if (result && (result.status === "completed" || result.status === "failed")) {
      const isNewResult =
        result.operationId !== watch.baselineLastResultId ||
        (watch.seenOperationId !== undefined && result.operationId === watch.seenOperationId);
      if (isNewResult) {
        if (result.status === "completed") {
          const replyText = extractLastAssistantReply(snapshot);
          this.emitEvent({
            kind: "completed",
            threadId: id,
            operationId: result.operationId,
            ...(replyText ? { replyText } : {}),
          });
        } else {
          const errorMessage = result.error?.message?.trim();
          this.emitEvent({
            kind: "failed",
            threadId: id,
            operationId: result.operationId,
            ...(errorMessage ? { errorMessage } : {}),
          });
        }
        return;
      }
    }
    if (snapshot.faulted && watch.observedActive) {
      const errorMessage = result?.error?.message?.trim();
      this.emitEvent({
        kind: "failed",
        threadId: id,
        operationId: watch.seenOperationId ?? result?.operationId ?? "fault",
        ...(errorMessage ? { errorMessage } : {}),
      });
    }
  }

  private update(membershipChanged: boolean) {
    this.activities = new Map(
      Array.from(this.watches.entries(), ([id, watch]) => [id, watch.detail]),
    );
    if (membershipChanged) {
      this.running = new Set(this.watches.keys());
      for (const listener of this.listeners) listener();
    }
    for (const listener of this.activityListeners) listener();
  }
}
