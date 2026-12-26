import {
  Bot,
  Eye,
  FileCode2,
  FileDown,
  FilePenLine,
  Globe,
  Monitor,
  Plug,
  Search,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { SnapshotTool } from "@eta/core/agent/protocol";

const icons = new Map<string, LucideIcon>([
  ["read", Eye],
  ["search", Search],
  ["edit", FilePenLine],
  ["write", FileCode2],
  ["bash", Terminal],
  ["web", Globe],
  ["web_search", Globe],
  ["web_fetch", FileDown],
  ["subagent", Bot],
  ["mcp", Plug],
  ["computer", Monitor],
]);

export function toolIcon(name: string): LucideIcon {
  return icons.get(name) ?? Wrench;
}

/** A script is represented by its calls unless it has something of its own to show. */
export function toolRows(tools: readonly SnapshotTool[]) {
  const parents = new Set(tools.map((tool) => tool.parentToolCallId));
  return tools.filter(
    (tool) =>
      tool.toolName !== "codemode" ||
      !parents.has(tool.toolCallId) ||
      tool.isError ||
      tool.status === "waiting" ||
      tool.result?.content.some((part) => part.type === "image"),
  );
}

const targetKeys = ["path", "file_path", "command", "query", "pattern", "url"];

/** The file, command or query a call works on, for calls that arrive without a description. */
export function toolTarget(tool: SnapshotTool): string | undefined {
  let args: unknown = tool.args;
  // Nested calls carry their arguments as a possibly truncated JSON preview.
  if (typeof tool.args.preview === "string") {
    try {
      args = JSON.parse(tool.args.preview);
    } catch {
      return undefined;
    }
  }
  if (!args || typeof args !== "object") return undefined;
  for (const [key, value] of Object.entries(args))
    if (targetKeys.includes(key) && typeof value === "string" && value.trim())
      return value.trim().split(/\r\n|\r|\n/, 1)[0];
  return undefined;
}
