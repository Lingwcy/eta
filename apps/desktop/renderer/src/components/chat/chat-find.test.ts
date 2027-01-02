// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vite-plus/test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { serializeComposerPrompt } from "../../../../src/shared/composer-context.ts";
import type { ChatEntry } from "./chat-messages";
import {
  findTranscriptMatches,
  normalizeMarkdownForFind,
  readSelectionQuery,
  reconcileActiveMatchIndex,
  shouldHandleChatFindShortcut,
  stepFindIndex,
} from "./chat-find";
import {
  applyChatFindHighlights,
  CHAT_FIND_ACTIVE_HIGHLIGHT,
  CHAT_FIND_HIGHLIGHT,
  clearChatFindHighlights,
  collectElementMatchRanges,
} from "./chat-find-highlights";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function userEntry(id: string, content: string): ChatEntry {
  return {
    id,
    sourceId: id,
    streaming: false,
    message: { role: "user", content, timestamp: 1 },
  };
}

function assistantEntry(id: string, text: string): ChatEntry {
  return {
    id,
    sourceId: id,
    streaming: false,
    message: fauxAssistantMessage(text, { timestamp: 2 }),
  };
}

test("normalizes markdown syntax while preserving code blocks and finds matches across entries", () => {
  const markdown = [
    "## Summary",
    "",
    "- Fixed **notifications** in [handlers.ts](file:///handlers.ts) using `Notification`.",
    "",
    "```ts",
    "const retryNotifications = true;",
    "```",
  ].join("\n");

  expect(normalizeMarkdownForFind(markdown)).toContain(
    "Fixed notifications in handlers.ts using Notification.",
  );
  expect(normalizeMarkdownForFind(markdown)).toContain("const retryNotifications = true;");

  const promptWithContext = serializeComposerPrompt("Check notifications flow", [
    {
      kind: "file",
      label: "notifications.ts",
      path: "src/notifications.ts",
      content: "export const notifications = 1;",
    },
  ]);

  const entries: ChatEntry[] = [userEntry("u1", promptWithContext), assistantEntry("a1", markdown)];

  // Matches visible user text (not serialized attachment headers) and both prose + code in assistant reply.
  const result = findTranscriptMatches(entries, "notifications");
  expect(result.truncated).toBe(false);
  expect(result.matches).toEqual([
    { messageId: "u1", messageIndex: 0, occurrenceInMessage: 0 },
    { messageId: "a1", messageIndex: 1, occurrenceInMessage: 0 },
    { messageId: "a1", messageIndex: 1, occurrenceInMessage: 1 },
  ]);

  // Phrase spanning inline formatting matches seamlessly.
  expect(findTranscriptMatches(entries, "Fixed notifications in handlers.ts").matches).toEqual([
    { messageId: "a1", messageIndex: 1, occurrenceInMessage: 0 },
  ]);

  // Truncation stops cleanly at maxMatches.
  const capped = findTranscriptMatches(entries, "notifications", 2);
  expect(capped.truncated).toBe(true);
  expect(capped.matches).toHaveLength(2);
});

test("wraps match stepping and preserves active match identity across streaming updates", () => {
  expect(stepFindIndex(0, 3, 1)).toBe(1);
  expect(stepFindIndex(2, 3, 1)).toBe(0);
  expect(stepFindIndex(0, 3, -1)).toBe(2);
  expect(stepFindIndex(-1, 3, 1)).toBe(0);
  expect(stepFindIndex(-1, 3, -1)).toBe(2);
  expect(stepFindIndex(0, 0, 1)).toBe(-1);

  const initial = [
    { messageId: "m1", messageIndex: 0, occurrenceInMessage: 0 },
    { messageId: "m2", messageIndex: 1, occurrenceInMessage: 0 },
  ];
  // Appending a match in a later message keeps pointing at m2:0.
  const appended = [...initial, { messageId: "m3", messageIndex: 2, occurrenceInMessage: 0 }];
  expect(reconcileActiveMatchIndex(initial[1], appended, 1)).toBe(1);
  // Prepending a match shifts index to keep pointing at the exact same occurrence.
  const prepended = [
    { messageId: "m0", messageIndex: 0, occurrenceInMessage: 0 },
    { messageId: "m1", messageIndex: 1, occurrenceInMessage: 0 },
    { messageId: "m2", messageIndex: 2, occurrenceInMessage: 0 },
  ];
  expect(reconcileActiveMatchIndex(initial[1], prepended, 1)).toBe(2);
  // Clearing matches returns -1.
  expect(reconcileActiveMatchIndex(initial[1], [], 1)).toBe(-1);
});

test("classifies platform shortcuts while respecting terminals, dialogs, and IME composition", () => {
  const base = {
    key: "f",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 70,
    target: document.body,
  };

  expect(
    shouldHandleChatFindShortcut({ ...base, metaKey: true }, { mac: true, findOpen: false }),
  ).toBe("open");
  expect(
    shouldHandleChatFindShortcut({ ...base, ctrlKey: true }, { mac: true, findOpen: false }),
  ).toBe(null);
  expect(
    shouldHandleChatFindShortcut({ ...base, ctrlKey: true }, { mac: false, findOpen: false }),
  ).toBe("open");

  // Cmd+G / Shift+Cmd+G / F3 / Escape work only when Find is open.
  expect(
    shouldHandleChatFindShortcut(
      { ...base, key: "g", metaKey: true },
      { mac: true, findOpen: false },
    ),
  ).toBe(null);
  expect(
    shouldHandleChatFindShortcut(
      { ...base, key: "g", metaKey: true },
      { mac: true, findOpen: true },
    ),
  ).toBe("next");
  expect(
    shouldHandleChatFindShortcut(
      { ...base, key: "g", metaKey: true, shiftKey: true },
      { mac: true, findOpen: true },
    ),
  ).toBe("previous");
  expect(shouldHandleChatFindShortcut({ ...base, key: "F3" }, { mac: false, findOpen: true })).toBe(
    "next",
  );
  expect(
    shouldHandleChatFindShortcut(
      { ...base, key: "F3", shiftKey: true },
      { mac: false, findOpen: true },
    ),
  ).toBe("previous");
  expect(
    shouldHandleChatFindShortcut({ ...base, key: "Escape" }, { mac: true, findOpen: true }),
  ).toBe("close");

  // IME composition never triggers shortcuts.
  expect(
    shouldHandleChatFindShortcut(
      { ...base, key: "Escape", isComposing: true },
      { mac: true, findOpen: true },
    ),
  ).toBe(null);

  // Focus inside an embedded terminal, file viewer, or modal dialog is ignored.
  const terminal = document.createElement("div");
  terminal.dataset.terminalId = "term-1";
  const terminalChild = document.createElement("textarea");
  terminal.append(terminalChild);
  const fileViewer = document.createElement("div");
  fileViewer.dataset.fileViewerPanel = "";
  const fileViewerChild = document.createElement("div");
  fileViewer.append(fileViewerChild);
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  const dialogInput = document.createElement("input");
  dialog.append(dialogInput);
  document.body.append(terminal, fileViewer, dialog);

  expect(
    shouldHandleChatFindShortcut(
      { ...base, metaKey: true, target: terminalChild },
      { mac: true, findOpen: false },
    ),
  ).toBe(null);
  expect(
    shouldHandleChatFindShortcut(
      { ...base, metaKey: true, target: fileViewerChild },
      { mac: true, findOpen: false },
    ),
  ).toBe(null);
  expect(
    shouldHandleChatFindShortcut(
      { ...base, metaKey: true, target: dialogInput },
      { mac: true, findOpen: false },
    ),
  ).toBe(null);
});

test("collects cross-inline TreeWalker ranges, ignores UI chrome, and registers custom highlights", () => {
  const root = document.createElement("div");
  root.innerHTML = `
    <div data-chat-message="m1">
      <p>Fixed <strong>notifications</strong> in <code>handlers.ts</code>.</p>
      <div data-chat-find-ignore>notifications footer</div>
      <span class="sr-only">notifications hidden</span>
    </div>
    <div data-chat-message="m2">
      <p>Another notifications entry.</p>
    </div>
  `;
  document.body.append(root);

  // Cross-inline match works as one contiguous Range, and ignored nodes are skipped.
  const crossInline = collectElementMatchRanges(
    root.querySelector('[data-chat-message="m1"]')!,
    "Fixed notifications in handlers.ts",
  );
  expect(crossInline).toHaveLength(1);
  expect(crossInline[0]!.toString()).toBe("Fixed notifications in handlers.ts");

  const registry = new Map<string, { priority: number; ranges: Range[] }>();
  class FakeHighlight {
    priority = 0;
    readonly ranges: Range[];
    constructor(...ranges: Range[]) {
      this.ranges = ranges;
    }
  }
  vi.stubGlobal("Highlight", FakeHighlight);
  vi.stubGlobal("CSS", { highlights: registry });

  const activeRange = applyChatFindHighlights({
    root,
    query: "notifications",
    activeMatch: { messageId: "m2", messageIndex: 1, occurrenceInMessage: 0 },
  });
  expect(activeRange?.toString()).toBe("notifications");
  expect(registry.get(CHAT_FIND_HIGHLIGHT)?.ranges).toHaveLength(2);
  expect(registry.get(CHAT_FIND_HIGHLIGHT)?.priority).toBe(0);
  expect(registry.get(CHAT_FIND_ACTIVE_HIGHLIGHT)?.ranges).toHaveLength(1);
  expect(registry.get(CHAT_FIND_ACTIVE_HIGHLIGHT)?.priority).toBe(1);

  clearChatFindHighlights();
  expect(registry.size).toBe(0);

  // Graceful fallback when CSS.highlights is unavailable: still returns active Range without throwing.
  vi.stubGlobal("CSS", {});
  const fallbackRange = applyChatFindHighlights({
    root,
    query: "notifications",
    activeMatch: { messageId: "m1", messageIndex: 0, occurrenceInMessage: 0 },
  });
  expect(fallbackRange?.toString()).toBe("notifications");

  // Selection reader picks single-line selections inside root and ignores outside/multiline selections.
  const textNode = root.querySelector("strong")!.firstChild!;
  const selRange = document.createRange();
  selRange.setStart(textNode, 0);
  selRange.setEnd(textNode, textNode.textContent!.length);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(selRange);
  expect(readSelectionQuery(root, selection)).toBe("notifications");
  expect(readSelectionQuery(document.createElement("div"), selection)).toBeUndefined();
});

test("guards highlight ownership across tabs, maps Unicode case-folding offsets, and matches CommonMark fences", () => {
  // 1. Mismatched or shorter inner fences inside a code block do not prematurely close the fence.
  const nestedMarkdown = [
    "````markdown",
    "```ts",
    "const **raw** = 1;",
    "```",
    "~~~",
    "````",
    "Outside **bold** text.",
  ].join("\n");
  const normalized = normalizeMarkdownForFind(nestedMarkdown);
  expect(normalized).toContain("const **raw** = 1;");
  expect(normalized).toContain("~~~");
  expect(normalized).toContain("Outside bold text.");

  // 2. Unicode case-folding expansion (İ -> i\u0307) still highlights exact raw DOM text.
  const unicodeRoot = document.createElement("div");
  unicodeRoot.innerHTML = `<div data-chat-message="u1"><p>İSTANBUL **target** match</p></div>`;
  document.body.append(unicodeRoot);
  const unicodeRanges = collectElementMatchRanges(
    unicodeRoot.querySelector('[data-chat-message="u1"]')!,
    "target",
  );
  expect(unicodeRanges).toHaveLength(1);
  expect(unicodeRanges[0]!.toString()).toBe("target");

  // 3. Highlight owner guard prevents an inactive/unmounting tab from clearing another tab's highlights.
  const registry = new Map<string, { priority: number; ranges: Range[] }>();
  class FakeHighlight {
    priority = 0;
    readonly ranges: Range[];
    constructor(...ranges: Range[]) {
      this.ranges = ranges;
    }
  }
  vi.stubGlobal("Highlight", FakeHighlight);
  vi.stubGlobal("CSS", { highlights: registry });

  const tabA = Symbol("tabA");
  const tabB = Symbol("tabB");
  applyChatFindHighlights({ root: unicodeRoot, query: "target", owner: tabA });
  expect(registry.has(CHAT_FIND_HIGHLIGHT)).toBe(true);

  // Tab B activates first, then Tab A's deactivation effect runs: Tab B's highlights stay intact.
  applyChatFindHighlights({ root: unicodeRoot, query: "match", owner: tabB });
  clearChatFindHighlights(tabA);
  expect(registry.get(CHAT_FIND_HIGHLIGHT)?.ranges[0]?.toString()).toBe("match");

  // Clearing by the current owner removes the highlights.
  clearChatFindHighlights(tabB);
  expect(registry.size).toBe(0);
});
