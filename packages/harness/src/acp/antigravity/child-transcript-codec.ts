// Codecs for Antigravity parent/child transcript JSONL steps and ACP child SessionUpdates.

import { basename } from "node:path";
import {
  anything,
  attempt,
  count,
  dict,
  list,
  optional,
  shape,
  text,
  type ToolKind,
} from "./support.ts";
import { readAppendedLinesResult, type FileTail, type FileTailReadStatus } from "./brain-paths.ts";

const MAX_TITLE_PREVIEW_CHARS = 80;

const CHILD_TRIGGER_TOOLS = new Set([
  "swarm",
  "invoke_subagent",
  "send_message",
  "manage_subagents",
  "post_message",
  "swarm_wait",
]);

const rootToolUpdate = shape({
  sessionUpdate: text,
  name: optional(text),
  title: optional(text),
});

const transcriptToolCall = shape({
  name: optional(text),
  args: optional(dict(anything)),
});

const transcriptLine = shape({
  step_index: optional(count),
  type: optional(text),
  status: optional(text),
  created_at: optional(text),
  model: optional(text),
  input_tokens: optional(count),
  cache_read_tokens: optional(count),
  output_tokens: optional(count),
  content: optional(text),
  thinking: optional(text),
  tool_calls: optional(list(transcriptToolCall)),
});

export type TranscriptLine = ReturnType<typeof transcriptLine>;

export function parseTranscriptLine(line: string): TranscriptLine | null {
  try {
    return attempt(transcriptLine, JSON.parse(line)) ?? null;
  } catch {
    return null;
  }
}

export function parseTranscriptLines(lines: readonly string[]): TranscriptLine[] {
  return lines.flatMap((line) => {
    const entry = parseTranscriptLine(line);
    return entry ? [entry] : [];
  });
}

export function unquoteTranscriptArg(value: unknown): string {
  if (typeof value !== "string") {
    return value === undefined || value === null ? "" : JSON.stringify(value);
  }
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") {
        return parsed;
      }
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed.startsWith('"') ? trimmed.slice(1) : trimmed;
}

function unquoteArgsRecord(args: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!args) {
    return {};
  }
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    normalized[key] = typeof value === "string" ? unquoteTranscriptArg(value) : value;
  }
  return normalized;
}

const TOOL_KIND_BY_NAME: Readonly<Record<string, ToolKind>> = {
  run_command: "execute",
  read_file: "read",
  view_file: "read",
  list_dir: "read",
  edit_file: "edit",
  write_file: "edit",
  multi_edit: "edit",
  replace_file_content: "edit",
  grep_search: "search",
  find_by_name: "search",
  search_web: "search",
};

const inferToolKind = (name: string): ToolKind =>
  Object.hasOwn(TOOL_KIND_BY_NAME, name) ? TOOL_KIND_BY_NAME[name] : "other";

function clipText(text: string, maxChars: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxChars
    ? `${singleLine.slice(0, Math.max(0, maxChars - 1))}…`
    : singleLine;
}

function formatChildToolTitle(name: string, args: Record<string, unknown>): string {
  if (name === "run_command" && typeof args.CommandLine === "string" && args.CommandLine.trim()) {
    return clipText(args.CommandLine, MAX_TITLE_PREVIEW_CHARS);
  }
  const filePath =
    (typeof args.Path === "string" && args.Path) || (typeof args.path === "string" && args.path);
  if (filePath) {
    return `${name} ${basename(filePath)}`;
  }
  if (name === "post_message" && typeof args.text === "string" && args.text.trim()) {
    return `post_message ${clipText(args.text, MAX_TITLE_PREVIEW_CHARS)}`;
  }
  return name;
}

export function isChildTriggerUpdate(update: unknown): boolean {
  const parsed = attempt(rootToolUpdate, update);
  if (
    !parsed ||
    (parsed.sessionUpdate !== "tool_call" && parsed.sessionUpdate !== "tool_call_update")
  ) {
    return false;
  }
  const name = parsed.name?.trim();
  if (name && CHILD_TRIGGER_TOOLS.has(name)) {
    return true;
  }
  const title = parsed.title?.trim();
  return title?.startsWith("Run ") === true && CHILD_TRIGGER_TOOLS.has(title.slice(4).trim());
}

export function buildChildStepUpdates(
  childId: string,
  stepIndex: number,
  entry: TranscriptLine,
): Record<string, unknown>[] {
  const updates: Record<string, unknown>[] = [];
  // Children share step indexes, and the timeline keys text by message id alone.
  const messageId = `${childId}:step-${stepIndex}`;
  if (entry.thinking?.trim()) {
    updates.push({
      sessionUpdate: "agent_thought_chunk",
      messageId,
      content: { type: "text", text: entry.thinking },
    });
  }
  if (entry.tool_calls && entry.tool_calls.length > 0) {
    for (let idx = 0; idx < entry.tool_calls.length; idx += 1) {
      const call = entry.tool_calls[idx];
      const name = call.name?.trim() || "tool";
      const args = unquoteArgsRecord(call.args);
      updates.push({
        sessionUpdate: "tool_call",
        toolCallId: `${childId}:s${stepIndex}:${idx}`,
        name,
        title: formatChildToolTitle(name, args),
        kind: inferToolKind(name),
        status: "completed",
        rawInput: args,
      });
    }
  }
  if (entry.content?.trim()) {
    updates.push({
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text: entry.content },
    });
  }
  return updates;
}

export async function drainChildTranscript(
  transcriptPath: string,
  childId: string,
  tail: FileTail,
  stepCursor: number,
  onEntry?: (entry: TranscriptLine) => void,
): Promise<{
  addedTokens: number;
  nextStepCursor: number;
  updates: Record<string, unknown>[];
  turnEnded?: boolean;
  readStatus: FileTailReadStatus;
}> {
  const { lines, status: readStatus } = await readAppendedLinesResult(transcriptPath, tail);
  let addedTokens = 0;
  let nextStepCursor = stepCursor;
  let turnEnded: boolean | undefined;
  const updates: Record<string, unknown>[] = [];
  for (const entry of parseTranscriptLines(lines)) {
    onEntry?.(entry);
    addedTokens +=
      (entry.input_tokens ?? 0) + (entry.cache_read_tokens ?? 0) + (entry.output_tokens ?? 0);
    // agy appends a content-less SYSTEM_SDK message after a reply; it brings no new work.
    if (entry.type === "SYSTEM_MESSAGE" && !entry.content) {
      continue;
    }
    if (entry.type !== "PLANNER_RESPONSE") {
      turnEnded = false;
      continue;
    }
    const stepIndex = entry.step_index ?? nextStepCursor;
    nextStepCursor = Math.max(nextStepCursor, stepIndex + 1);
    turnEnded = entry.status !== "RUNNING" && (!entry.tool_calls || entry.tool_calls.length === 0);
    updates.push(...buildChildStepUpdates(childId, stepIndex, entry));
  }
  return { addedTokens, nextStepCursor, updates, turnEnded, readStatus };
}
