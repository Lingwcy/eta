import { messageText } from "@eta/core/agent/message-text";
import type { AgentSnapshot, SnapshotTool } from "@eta/core/agent/protocol";
import { isVideoMimeType } from "@eta/core/images/types";
import type { ThreadMetadata } from "@eta/core/shared/threads";
import { getTools, indexTools, toolsForMessage } from "@/agent/selectors";
import { getChatMessages, messageToolCallIds } from "@/components/chat/chat-messages";
import { parseComposerPrompt } from "../../../../src/shared/composer-context.ts";

export const MAX_EXPORT_TOOL_OUTPUT_CHARS = 32_768;

function escapeSummaryText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function fencedBlock(content: string, language = ""): string {
  let maxTicks = 0;
  let run = 0;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === "`") {
      run += 1;
      if (run > maxTicks) maxTicks = run;
    } else {
      run = 0;
    }
  }
  const fence = "`".repeat(Math.max(3, maxTicks + 1));
  const body = content.endsWith("\n") ? content.slice(0, -1) : content;
  return `${fence}${language}\n${body}\n${fence}`;
}

function truncateToolOutput(text: string): string {
  if (text.length <= MAX_EXPORT_TOOL_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_EXPORT_TOOL_OUTPUT_CHARS)}\n… (truncated)`;
}

function formatToolBlock(tool: SnapshotTool): string {
  const description = tool.description?.trim();
  const statusTag = tool.isError ? " (error)" : "";
  const summary = description
    ? `Tool: <code>${escapeSummaryText(tool.toolName)}</code> — ${escapeSummaryText(description)}${statusTag}`
    : `Tool: <code>${escapeSummaryText(tool.toolName)}</code>${statusTag}`;

  const sections: string[] = [];
  if (tool.toolName === "codemode" && typeof tool.args.code === "string") {
    sections.push(fencedBlock(tool.args.code, "js"));
  } else if (Object.keys(tool.args).length > 0) {
    sections.push(fencedBlock(JSON.stringify(tool.args, null, 2), "json"));
  }

  const textOutput = (tool.result?.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
  const imageCount = (tool.result?.content ?? []).filter((part) => part.type === "image").length;

  if (textOutput) {
    sections.push(fencedBlock(truncateToolOutput(textOutput)));
  }
  if (imageCount > 0) {
    sections.push(imageCount === 1 ? "_[1 image returned]_" : `_[${imageCount} images returned]_`);
  }

  if (sections.length === 0) {
    return `<details>\n<summary>${summary}</summary>\n</details>`;
  }
  return `<details>\n<summary>${summary}</summary>\n\n${sections.join("\n\n")}\n\n</details>`;
}

function formatUserParts(
  message: Extract<AgentSnapshot["transcript"][number]["message"], { role: "user" }>,
): string[] {
  const sections: string[] = [];
  const rawText = messageText(message);
  const parsed = parseComposerPrompt(rawText);
  const cleanText = parsed.text.trim();
  if (cleanText) sections.push(cleanText);

  if (parsed.contexts.length > 0) {
    const labels = parsed.contexts.map((item) => {
      const target = item.path ?? item.label;
      return item.meta ? `\`${target}\` (${item.meta})` : `\`${target}\``;
    });
    sections.push(`> Attached: ${labels.join(", ")}`);
  }

  if (typeof message.content !== "string") {
    const media = message.content.filter((part) => part.type === "image");
    if (media.length > 0) {
      const notes = media.map((part) =>
        isVideoMimeType(part.mimeType)
          ? `_[Attached video: ${part.mimeType}]_`
          : `_[Attached image: ${part.mimeType}]_`,
      );
      sections.push(notes.join(" "));
    }
  }

  return sections;
}

function formatAssistantParts(
  message: Extract<AgentSnapshot["transcript"][number]["message"], { role: "assistant" }>,
  tools: readonly SnapshotTool[],
): string[] {
  const sections: string[] = [];
  const thinking = message.content
    .filter((part) => part.type === "thinking")
    .map((part) => part.thinking.trim())
    .filter(Boolean)
    .join("\n\n");
  if (thinking) {
    sections.push(`<details>\n<summary>Thinking</summary>\n\n${thinking}\n\n</details>`);
  }

  const text = messageText(message).trim();
  if (text) sections.push(text);

  for (const tool of tools) {
    sections.push(formatToolBlock(tool));
  }

  return sections;
}

/** Builds a safe default `.md` filename for an exported conversation. */
export function buildThreadMarkdownFilename(title: string, threadId: string): string {
  const withoutControls = Array.from(title.trim())
    .map((ch) => (ch.charCodeAt(0) < 32 ? "-" : ch))
    .join("");
  const withoutExt = withoutControls.replace(/^.*[/\\]/, "").replace(/\.md$/i, "");
  const base = withoutExt
    .replace(/[<>:"/\\|?*\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  if (base) return `${base}.md`;
  const shortId = threadId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12) || "chat";
  return `chat-${shortId}.md`;
}

/** Formats a thread's durable snapshot into a clean, portable Markdown transcript. */
export function formatThreadAsMarkdown({
  thread,
  snapshot,
  title,
  projectName,
  workspacePath,
}: {
  readonly thread: Pick<ThreadMetadata, "id" | "title" | "createdAt">;
  readonly snapshot: AgentSnapshot;
  readonly title?: string;
  readonly projectName?: string;
  readonly workspacePath?: string;
}): string {
  const heading = (title ?? thread.title).trim() || "Untitled chat";
  const headerLines = [`# ${heading}`];

  const meta: string[] = [];
  if (projectName?.trim()) meta.push(`**Project:** ${projectName.trim()}`);
  if (workspacePath?.trim()) meta.push(`**Workspace:** \`${workspacePath.trim()}\``);
  const model = snapshot.configuration.model;
  if (model?.provider && model?.modelId) {
    meta.push(`**Model:** \`${model.provider}/${model.modelId}\``);
  }
  if (Number.isFinite(thread.createdAt) && thread.createdAt > 0) {
    meta.push(`**Created:** ${new Date(thread.createdAt).toISOString()}`);
  }
  if (meta.length > 0) {
    headerLines.push("", meta.join(" · "));
  }

  const toolsIndex = indexTools(getTools(snapshot));
  const entries = getChatMessages(snapshot);
  const turns: Array<{ role: "user" | "assistant"; parts: string[] }> = [];

  for (const entry of entries) {
    if (entry.message.role !== "user" && entry.message.role !== "assistant") continue;
    const parts =
      entry.message.role === "user"
        ? formatUserParts(entry.message)
        : formatAssistantParts(
            entry.message,
            toolsForMessage(toolsIndex, messageToolCallIds(entry.message)),
          );
    if (parts.length === 0) continue;
    const previous = turns.at(-1);
    if (previous && previous.role === entry.message.role) {
      previous.parts.push(...parts);
    } else {
      turns.push({ role: entry.message.role, parts });
    }
  }

  if (turns.length === 0) {
    return `${headerLines.join("\n")}\n`;
  }

  const body = turns
    .map((turn) => {
      const label = turn.role === "user" ? "## User" : "## Assistant";
      return `${label}\n\n${turn.parts.join("\n\n")}`;
    })
    .join("\n\n---\n\n");

  return `${headerLines.join("\n")}\n\n---\n\n${body}\n`;
}
