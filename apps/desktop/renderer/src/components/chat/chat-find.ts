import { messageText } from "@eta/core/agent/message-text";
import { parseComposerPrompt } from "../../../../src/shared/composer-context.ts";
import type { ChatEntry } from "./chat-messages";

export const MAX_FIND_MATCHES = 5000;
export const MAX_FIND_QUERY_LENGTH = 200;

export interface ChatFindMatch {
  readonly messageId: string;
  readonly messageIndex: number;
  readonly occurrenceInMessage: number;
}

export interface ChatFindResult {
  readonly matches: readonly ChatFindMatch[];
  readonly truncated: boolean;
}

export const EMPTY_CHAT_FIND_RESULT: ChatFindResult = {
  matches: [],
  truncated: false,
};

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/__([^_]+)__/gu, "$1")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/gu, "$1$2")
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/gu, "$1$2")
    .replace(/~~([^~]+)~~/gu, "$1");
}

/**
 * Normalizes rendered Markdown text so phrase searches match across inline formatting
 * while keeping fenced code block content searchable verbatim.
 */
export function normalizeMarkdownForFind(raw: string): string {
  if (!raw) return "";
  const lines = raw.replace(/\r\n?/gu, "\n").split("\n");
  let fence: { readonly char: string; readonly length: number } | null = null;
  const output: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!fence) {
      const openMatch = /^(`{3,}|~{3,})/u.exec(trimmed);
      if (openMatch) {
        const marker = openMatch[1]!;
        const rest = trimmed.slice(marker.length);
        // Backtick info strings cannot contain backticks in CommonMark.
        if (marker[0] !== "`" || !rest.includes("`")) {
          fence = { char: marker[0]!, length: marker.length };
          continue;
        }
      }
    } else {
      const closeMatch = /^(`{3,}|~{3,})\s*$/u.exec(trimmed);
      if (closeMatch && closeMatch[1]![0] === fence.char && closeMatch[1]!.length >= fence.length) {
        fence = null;
        continue;
      }
      output.push(line);
      continue;
    }
    if (/^[-*_]{3,}$/u.test(trimmed)) continue;
    output.push(
      stripInlineMarkdown(
        line
          .replace(/^\s{0,3}#{1,6}\s+/u, "")
          .replace(/^\s{0,3}>\s?/u, "")
          .replace(/^\s*(?:[-*+]|\d+\.)\s+/u, ""),
      ),
    );
  }
  return output.join("\n");
}

/** Extracts the visible searchable prose of a chat entry, excluding hidden context headers. */
export function searchableMessageText(entry: ChatEntry): string {
  const raw = messageText(entry.message);
  if (!raw.trim()) return "";
  if (entry.message.role === "user") {
    return parseComposerPrompt(raw).text;
  }
  if (entry.message.role === "assistant") {
    return normalizeMarkdownForFind(raw);
  }
  return "";
}

/** Searches all transcript entries (including unmounted virtualized rows) case-insensitively. */
export function findTranscriptMatches(
  messages: readonly ChatEntry[],
  rawQuery: string,
  maxMatches = MAX_FIND_MATCHES,
): ChatFindResult {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) return EMPTY_CHAT_FIND_RESULT;

  const limit =
    typeof maxMatches === "number" && Number.isFinite(maxMatches)
      ? Math.max(1, Math.floor(maxMatches))
      : MAX_FIND_MATCHES;
  const matches: ChatFindMatch[] = [];
  let truncated = false;

  for (let messageIndex = 0; messageIndex < messages.length; messageIndex++) {
    const entry = messages[messageIndex]!;
    const haystack = searchableMessageText(entry);
    if (!haystack) continue;
    const lowered = haystack.toLowerCase();
    let offset = 0;
    let occurrenceInMessage = 0;
    while (offset <= lowered.length - needle.length) {
      const found = lowered.indexOf(needle, offset);
      if (found === -1) break;
      if (matches.length >= limit) {
        truncated = true;
        return { matches, truncated };
      }
      matches.push({
        messageId: entry.id,
        messageIndex,
        occurrenceInMessage,
      });
      occurrenceInMessage++;
      offset = found + needle.length;
    }
  }

  return { matches, truncated };
}

/** Advances the active match index with wrap-around, or returns -1 when empty. */
export function stepFindIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return delta > 0 ? 0 : total - 1;
  return (current + delta + total) % total;
}

/** Keeps the current match pinned across streaming updates whenever that occurrence still exists. */
export function reconcileActiveMatchIndex(
  previousMatch: ChatFindMatch | undefined,
  nextMatches: readonly ChatFindMatch[],
  previousIndex: number,
): number {
  if (nextMatches.length === 0) return -1;
  if (previousMatch) {
    const preserved = nextMatches.findIndex(
      (match) =>
        match.messageId === previousMatch.messageId &&
        match.occurrenceInMessage === previousMatch.occurrenceInMessage,
    );
    if (preserved !== -1) return preserved;
  }
  if (previousIndex < 0) return 0;
  return Math.min(previousIndex, nextMatches.length - 1);
}

export type ChatFindShortcutAction = "open" | "next" | "previous" | "close";

/** Classifies window-level Find shortcuts while respecting terminal focus, dialogs, and IME input. */
export function shouldHandleChatFindShortcut(
  event: Pick<
    KeyboardEvent,
    | "key"
    | "metaKey"
    | "ctrlKey"
    | "altKey"
    | "shiftKey"
    | "defaultPrevented"
    | "isComposing"
    | "keyCode"
    | "target"
  >,
  options: { readonly mac: boolean; readonly findOpen: boolean },
): ChatFindShortcutAction | null {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return null;
  const target = event.target instanceof Element ? event.target : null;
  if (
    target?.closest(
      '[data-terminal-id], [data-file-viewer-panel], [role="dialog"], [role="alertdialog"]',
    )
  )
    return null;

  const key = event.key.toLowerCase();
  const primary = options.mac ? event.metaKey && !event.ctrlKey : event.ctrlKey || event.metaKey;

  if (primary && !event.altKey) {
    if (key === "f" && !event.shiftKey) return "open";
    if (options.findOpen && key === "g") return event.shiftKey ? "previous" : "next";
  }

  if (options.findOpen && !event.metaKey && !event.ctrlKey && !event.altKey) {
    if (event.key === "F3") return event.shiftKey ? "previous" : "next";
    if (event.key === "Escape" && !event.shiftKey) return "close";
  }

  return null;
}

/** Reads a short single-line selection inside the transcript container to prefill Find. */
export function readSelectionQuery(
  root: Element | null,
  selection: Selection | null,
): string | undefined {
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  if (!anchor || !focus || !root.contains(anchor) || !root.contains(focus)) return undefined;
  const text = selection.toString().trim();
  if (!text || /[\r\n]/u.test(text) || text.length > MAX_FIND_QUERY_LENGTH) return undefined;
  return text;
}
