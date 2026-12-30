import type { HarnessToolCallUpdate } from "./types.ts";

const KEY_ALIASES: Readonly<Record<string, string>> = {
  CommandLine: "command",
  commandLine: "command",
  command_line: "command",
  WorkingDirectory: "cwd",
  workingDir: "cwd",
  working_dir: "cwd",
  Command: "command",
  Cmd: "command",
  Path: "path",
  AbsolutePath: "path",
  TargetFile: "path",
  FilePath: "path",
  file_path: "path",
  DirectoryPath: "path",
  SearchDirectory: "path",
  SearchPath: "path",
  Content: "content",
  CodeContent: "content",
  Url: "url",
  URL: "url",
  Query: "query",
  Pattern: "pattern",
  Edits: "edits",
  ReplacementChunks: "edits",
  TargetContent: "old_string",
  ReplacementContent: "new_string",
  Cwd: "cwd",
};

const EDIT_ENTRY_ALIASES: Readonly<Record<string, string>> = {
  Target: "old_string",
  Replacement: "new_string",
  TargetContent: "old_string",
  ReplacementContent: "new_string",
};

const EDIT_KEY_ALIASES: Readonly<Record<string, string>> = {
  ...KEY_ALIASES,
  ...EDIT_ENTRY_ALIASES,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function aliasRecordKeys(
  source: Record<string, unknown>,
  aliases: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const [key, value] of Object.entries(source)) {
    const mapped = Object.hasOwn(aliases, key) ? aliases[key] : undefined;
    if (mapped === undefined || Object.hasOwn(source, mapped) || Object.hasOwn(result, mapped)) {
      result[key] = value;
      continue;
    }
    if (mapped === "edits" && Array.isArray(value)) {
      result[mapped] = value.map((entry) =>
        isRecord(entry) ? aliasRecordKeys(entry, EDIT_ENTRY_ALIASES) : entry,
      );
    } else {
      result[mapped] = value;
    }
  }
  return result;
}

/** Normalize capitalized Antigravity / Codex / Pi tool argument keys to Eta's lowercase schema. */
export function normalizeHarnessToolArgs(rawArgs: unknown): Record<string, unknown> {
  if (!isRecord(rawArgs)) return {};
  const aliases = Object.hasOwn(rawArgs, "Replacement") ? EDIT_KEY_ALIASES : KEY_ALIASES;
  return aliasRecordKeys(rawArgs, aliases);
}

/** Map native tool names from Antigravity, Codex, and Pi onto canonical Eta UI tool categories. */
export function canonicalHarnessToolName(rawName: string): string {
  const normalized = rawName.trim().toLowerCase();
  if (!normalized) return "tool";

  if (
    normalized === "bash" ||
    normalized === "execute" ||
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
    normalized === "grep" ||
    normalized === "grep_search" ||
    normalized === "find" ||
    normalized === "find_by_name" ||
    normalized === "glob"
  ) {
    return "search";
  }

  if (
    normalized === "edit" ||
    normalized === "move" ||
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
    normalized === "fetch" ||
    normalized === "search_web" ||
    normalized === "web_search" ||
    normalized === "read_url_content" ||
    normalized === "web_fetch" ||
    normalized === "open_browser_url" ||
    normalized === "read_browser_page" ||
    normalized.startsWith("browser_")
  ) {
    return "web";
  }

  if (
    normalized === "invoke_subagent" ||
    normalized === "run_workflow" ||
    normalized === "manage_subagents" ||
    normalized === "collab_tool_call" ||
    normalized === "swarm" ||
    normalized === "swarm_wait" ||
    normalized === "post_message" ||
    normalized === "read_board" ||
    normalized === "send_message" ||
    normalized === "task" ||
    normalized === "agent" ||
    normalized === "subagent" ||
    normalized === "delegate_task" ||
    normalized === "spawn_subagent"
  ) {
    return "subagent";
  }

  if (
    normalized === "call_mcp_tool" ||
    normalized === "mcp_tool_call" ||
    normalized.startsWith("mcp__")
  ) {
    return "mcp";
  }

  return rawName.trim();
}

const isText = (value: unknown) => typeof value === "string" && value.trim() !== "";

function compact(value: string, maxLen = 96): string {
  const oneLine = value.replace(/\s+/gu, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen - 1)}…`;
}

function shortPath(filePath: string): string {
  const cleaned = filePath.trim();
  if (cleaned.length <= 64) return cleaned;
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length <= 3) return compact(cleaned, 64);
  return `…/${parts.slice(-3).join("/")}`;
}

function firstString(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

/** Build a concise human-readable summary for the collapsed tool row (matching Eta's tool descriptions). */
export function describeHarnessToolCall(
  canonicalName: string,
  rawName: string,
  args: Record<string, unknown>,
): string {
  if (canonicalName === "bash") {
    const cmd = firstString(args, ["command", "input"]);
    return cmd ? compact(cmd, 96) : rawName;
  }

  if (canonicalName === "read") {
    const path = firstString(args, ["path"]);
    if (path) {
      const prefix = rawName.toLowerCase().includes("list") || rawName === "ls" ? "List" : "Read";
      return `${prefix} ${shortPath(path)}`;
    }
    return rawName;
  }

  if (canonicalName === "edit") {
    const path = firstString(args, ["path"]);
    if (path) return `Edit ${shortPath(path)}`;
    if (Array.isArray(args.changes) && args.changes.length > 0) {
      const paths = args.changes
        .map((entry) =>
          isRecord(entry) && typeof entry.path === "string" ? entry.path : undefined,
        )
        .filter((value): value is string => Boolean(value));
      if (paths.length === 1) return `Edit ${shortPath(paths[0]!)}`;
      if (paths.length > 1) return `Edit ${shortPath(paths[0]!)} (+${paths.length - 1})`;
    }
    return rawName;
  }

  if (canonicalName === "write") {
    const path = firstString(args, ["path"]);
    return path ? `Write ${shortPath(path)}` : rawName;
  }

  if (canonicalName === "search") {
    const query = firstString(args, ["query", "pattern"]);
    const path = firstString(args, ["path"]);
    if (query && path) return `Search ${compact(query, 48)} in ${shortPath(path)}`;
    if (query) return `Search ${compact(query, 72)}`;
    if (path) return `Search ${shortPath(path)}`;
    return rawName;
  }

  if (canonicalName === "web") {
    const query = firstString(args, ["query"]);
    if (query) return `Search web: ${compact(query, 72)}`;
    const url = firstString(args, ["url"]);
    if (url) return `Fetch ${compact(url, 80)}`;
    return rawName;
  }

  if (canonicalName === "subagent") {
    const role = firstString(args, [
      "Role",
      "role",
      "Description",
      "description",
      "Prompt",
      "prompt",
    ]);
    if (role) return compact(role, 80);
    // Team chatter: the message, or what is done to whom, says more than the tool's name.
    const message = firstString(args, ["Message", "message", "text"]);
    const about = message ?? [args.action, args.name ?? args.title].filter(isText).join(" ");
    return about ? `${rawName}: ${compact(about, 72)}` : rawName;
  }

  if (canonicalName === "mcp") {
    const tool = firstString(args, ["tool", "ToolName", "name"]);
    const server = firstString(args, ["server", "ServerName"]);
    if (server && tool) return `${server}/${tool}`;
    return tool ?? rawName;
  }

  const hint = firstString(args, ["description", "path", "query", "command", "url", "name"]);
  return hint ? `${rawName}: ${compact(hint, 72)}` : rawName;
}

export function buildHarnessToolCallUpdate(input: {
  readonly callId: string;
  readonly rawName: string;
  readonly status: HarnessToolCallUpdate["status"];
  readonly rawArgs?: unknown;
  readonly output?: string;
  readonly isError?: boolean;
  readonly description?: string;
}): HarnessToolCallUpdate {
  const name = canonicalHarnessToolName(input.rawName);
  const args = normalizeHarnessToolArgs(input.rawArgs);
  const description = input.description ?? describeHarnessToolCall(name, input.rawName, args);
  return {
    callId: input.callId,
    rawName: input.rawName,
    name,
    status: input.status,
    args,
    description,
    ...(input.output !== undefined ? { output: input.output } : {}),
    ...(input.isError || input.status === "error" ? { isError: true } : {}),
  };
}
