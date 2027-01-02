export const MAX_QUOTE_SELECTION_CHARS = 4000;

const QUOTE_SOURCE_SELECTOR = "[data-quote-source]";
const QUOTE_IGNORED_SELECTOR =
  '[data-chat-find-ignore], input, textarea, [contenteditable="true"], [role="toolbar"], button:not([data-markdown-block])';

export interface SelectionRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface ExtractedAssistantSelection {
  readonly text: string;
  readonly tooLong: boolean;
  readonly rect: SelectionRect;
}

export interface ToolbarPosition {
  readonly left: number;
  readonly top: number;
  readonly placement: "above" | "below";
}

function commonLeadingWhitespace(lines: readonly string[]): string {
  const nonEmpty = lines.filter((line) => line.length > 0);
  if (nonEmpty.length === 0) return "";
  let prefix = "";
  const first = nonEmpty[0]!;
  for (let i = 0; i < first.length; i++) {
    const ch = first[i]!;
    if (ch !== " " && ch !== "\t") break;
    if (nonEmpty.every((line) => line[i] === ch)) {
      prefix += ch;
    } else {
      break;
    }
  }
  return prefix;
}

/**
 * Normalizes a DOM text selection for Markdown quoting while preserving relative
 * indentation in multi-line passages and code snippets.
 */
export function normalizeQuotedText(raw: string): string {
  if (!raw) return "";
  const rawLines = raw.replace(/\r\n?|[\u2028\u2029]/gu, "\n").split("\n");

  let start = 0;
  let end = rawLines.length - 1;
  while (start <= end && rawLines[start]!.trim() === "") start++;
  while (end >= start && rawLines[end]!.trim() === "") end--;
  if (start > end) return "";

  const sliced = rawLines.slice(start, end + 1);
  if (sliced.length === 1) return sliced[0]!.trim();

  const collapsed: string[] = [];
  let previousBlank = false;
  for (const line of sliced) {
    const cleaned = line.replace(/[ \t]+$/u, "");
    const blank = cleaned.trim() === "";
    if (blank) {
      if (!previousBlank) collapsed.push("");
      previousBlank = true;
    } else {
      collapsed.push(cleaned);
      previousBlank = false;
    }
  }

  const indent = commonLeadingWhitespace(collapsed);
  if (!indent) return collapsed.join("\n");
  return collapsed.map((line) => (line.length > 0 ? line.slice(indent.length) : "")).join("\n");
}

/** Formats selected reply text as a Markdown blockquote. */
export function formatQuotedSnippet(selectedText: string): string {
  const normalized = normalizeQuotedText(selectedText);
  if (!normalized) return "";
  return normalized
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
}

/** Appends a formatted blockquote to an existing composer draft with room to type below. */
export function appendQuoteToDraft(currentDraft: string, selectedText: string): string {
  const blockquote = formatQuotedSnippet(selectedText);
  if (!blockquote) return currentDraft;
  const trimmed = currentDraft.trimEnd();
  return trimmed ? `${trimmed}\n\n${blockquote}\n\n` : `${blockquote}\n\n`;
}

function nodeToElement(node: Node | null): Element | null {
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
}

function intersectsRect(a: SelectionRect, b: SelectionRect): boolean {
  return a.bottom > b.top && a.top < b.bottom && a.right > b.left && a.left < b.right;
}

function isFiniteRect(rect: SelectionRect): boolean {
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.right) &&
    Number.isFinite(rect.bottom) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height)
  );
}

function toSelectionRect(rect: DOMRect | DOMRectReadOnly): SelectionRect {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

function measureSelectionRect(range: Range, viewportRect: SelectionRect): SelectionRect | null {
  if (typeof range.getClientRects === "function") {
    const clientRects = Array.from(range.getClientRects(), toSelectionRect).filter(
      (rect) => (rect.width > 0 || rect.height > 0) && intersectsRect(rect, viewportRect),
    );
    if (clientRects.length > 0) {
      let left = Number.POSITIVE_INFINITY;
      let top = Number.POSITIVE_INFINITY;
      let right = Number.NEGATIVE_INFINITY;
      let bottom = Number.NEGATIVE_INFINITY;
      for (const rect of clientRects) {
        if (rect.left < left) left = rect.left;
        if (rect.top < top) top = rect.top;
        if (rect.right > right) right = rect.right;
        if (rect.bottom > bottom) bottom = rect.bottom;
      }
      return {
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
      };
    }
  }

  if (typeof range.getBoundingClientRect === "function") {
    const bounding = toSelectionRect(range.getBoundingClientRect());
    if ((bounding.width > 0 || bounding.height > 0) && intersectsRect(bounding, viewportRect)) {
      return bounding;
    }
  }

  return null;
}

/**
 * Reads an active text selection constrained to a single assistant reply inside the
 * transcript viewport, ignoring controls and non-reply chrome.
 */
export function extractAssistantSelection(
  viewport: HTMLElement | null,
  selection: Selection | null,
): ExtractedAssistantSelection | null {
  if (!viewport || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  let range: Range;
  try {
    range = selection.getRangeAt(0);
  } catch {
    return null;
  }
  if (range.collapsed) return null;

  const startEl = nodeToElement(range.startContainer);
  const endEl = nodeToElement(range.endContainer);
  if (!startEl || !endEl || !viewport.contains(startEl) || !viewport.contains(endEl)) return null;
  if (startEl.closest(QUOTE_IGNORED_SELECTOR) || endEl.closest(QUOTE_IGNORED_SELECTOR)) {
    return null;
  }

  const startSource = startEl.closest(QUOTE_SOURCE_SELECTOR);
  const endSource = endEl.closest(QUOTE_SOURCE_SELECTOR);
  if (!startSource || !endSource || startSource !== endSource || !viewport.contains(startSource)) {
    return null;
  }

  const text = normalizeQuotedText(selection.toString());
  if (!text) return null;

  const viewportRect = toSelectionRect(viewport.getBoundingClientRect());
  if (!isFiniteRect(viewportRect) || viewportRect.width <= 0 || viewportRect.height <= 0)
    return null;

  const rect = measureSelectionRect(range, viewportRect);
  if (!rect) return null;

  return {
    text,
    tooLong: text.length > MAX_QUOTE_SELECTION_CHARS,
    rect,
  };
}

/** Computes viewport-relative floating toolbar coordinates clamped within visible bounds. */
export function resolveSelectionToolbarPosition({
  selectionRect,
  viewportRect,
  toolbarWidth,
  toolbarHeight,
  gap = 8,
  padding = 8,
}: {
  readonly selectionRect: SelectionRect;
  readonly viewportRect: SelectionRect;
  readonly toolbarWidth: number;
  readonly toolbarHeight: number;
  readonly gap?: number;
  readonly padding?: number;
}): ToolbarPosition | null {
  if (!isFiniteRect(viewportRect) || !isFiniteRect(selectionRect)) return null;
  if (
    !Number.isFinite(toolbarWidth) ||
    !Number.isFinite(toolbarHeight) ||
    toolbarWidth <= 0 ||
    toolbarHeight <= 0 ||
    !Number.isFinite(gap) ||
    !Number.isFinite(padding)
  ) {
    return null;
  }
  if (viewportRect.width <= 0 || viewportRect.height <= 0) return null;
  if (selectionRect.width <= 0 && selectionRect.height <= 0) return null;
  if (!intersectsRect(selectionRect, viewportRect)) return null;

  const relLeft = Math.max(0, selectionRect.left - viewportRect.left);
  const relRight = Math.min(viewportRect.width, selectionRect.right - viewportRect.left);
  const relTop = Math.max(0, selectionRect.top - viewportRect.top);
  const relBottom = Math.min(viewportRect.height, selectionRect.bottom - viewportRect.top);

  const centerX = (relLeft + relRight) / 2;
  const maxLeft = Math.max(padding, viewportRect.width - toolbarWidth - padding);
  const left = Math.round(Math.min(Math.max(padding, centerX - toolbarWidth / 2), maxLeft));

  const aboveTop = relTop - gap - toolbarHeight;
  if (aboveTop >= padding) {
    return { left, top: Math.round(aboveTop), placement: "above" };
  }

  const belowTop = relBottom + gap;
  if (belowTop + toolbarHeight <= viewportRect.height - padding) {
    return { left, top: Math.round(belowTop), placement: "below" };
  }

  const maxTop = Math.max(padding, viewportRect.height - toolbarHeight - padding);
  return {
    left,
    top: Math.round(Math.min(Math.max(padding, relTop + padding), maxTop)),
    placement: "below",
  };
}

/** Focuses the composer textarea inside a container and moves the caret to the end. */
export function focusComposerTextarea(container: HTMLElement | null): boolean {
  const textarea = container?.querySelector("textarea");
  if (!textarea || textarea.disabled) return false;
  textarea.focus();
  const end = textarea.value.length;
  textarea.setSelectionRange(end, end);
  textarea.scrollTop = textarea.scrollHeight;
  return true;
}
