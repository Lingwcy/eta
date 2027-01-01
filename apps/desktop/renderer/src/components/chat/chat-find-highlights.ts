import type { ChatFindMatch } from "./chat-find";

export const CHAT_FIND_HIGHLIGHT = "eta-chat-find";
export const CHAT_FIND_ACTIVE_HIGHLIGHT = "eta-chat-find-active";

const IGNORE_SELECTOR = '[data-chat-find-ignore], svg, .sr-only, [role="toolbar"]';
const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

interface TextSegment {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

interface TextRun {
  readonly text: string;
  readonly segments: readonly TextSegment[];
}

export function supportsCustomHighlights(): boolean {
  return (
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    typeof Highlight !== "undefined" &&
    typeof Range !== "undefined"
  );
}

function closestBlock(node: Text, boundary: Element): Element | null {
  let current: Element | null = node.parentElement;
  while (current && current !== boundary) {
    if (BLOCK_TAGS.has(current.tagName)) return current;
    current = current.parentElement;
  }
  return boundary;
}

function collectTextRuns(container: Element): TextRun[] {
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const runs: TextRun[] = [];
  let currentBlock: Element | null = null;
  let text = "";
  let segments: TextSegment[] = [];

  const flush = () => {
    if (segments.length > 0) runs.push({ text, segments });
    text = "";
    segments = [];
  };

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    if (!textNode.data) continue;
    const parent = textNode.parentElement;
    if (parent?.closest(IGNORE_SELECTOR)) continue;
    const block = closestBlock(textNode, container);
    if (block !== currentBlock) {
      flush();
      currentBlock = block;
    }
    const start = text.length;
    text += textNode.data;
    segments.push({ node: textNode, start, end: text.length });
  }
  flush();
  return runs;
}

function locateSegment(
  segments: readonly TextSegment[],
  offset: number,
  inclusive: boolean,
): TextSegment | undefined {
  let low = 0;
  let high = segments.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const segment = segments[mid]!;
    if (inclusive ? offset <= segment.end : offset < segment.end) {
      if (offset >= segment.start) return segment;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return segments.at(-1);
}

function buildLowerToRawIndexMap(raw: string, loweredLength: number): Int32Array {
  const map = new Int32Array(loweredLength + 1);
  let out = 0;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const step =
      code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length ? raw.slice(i, i + 2) : raw[i]!;
    const folded = step.toLowerCase();
    for (let j = 0; j < folded.length && out < loweredLength; j++) {
      map[out++] = i;
    }
    if (step.length === 2) i++;
  }
  while (out <= loweredLength) map[out++] = raw.length;
  return map;
}

/** Collects non-mutating DOM `Range` objects for every case-insensitive match within `container`. */
export function collectElementMatchRanges(container: Element, rawQuery: string): Range[] {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) return [];

  const doc = container.ownerDocument;
  const ranges: Range[] = [];
  for (const run of collectTextRuns(container)) {
    const lowered = run.text.toLowerCase();
    const indexMap =
      lowered.length === run.text.length
        ? undefined
        : buildLowerToRawIndexMap(run.text, lowered.length);
    let offset = 0;
    while (offset <= lowered.length - needle.length) {
      const found = lowered.indexOf(needle, offset);
      if (found === -1) break;
      const rawStart = indexMap ? indexMap[found]! : found;
      let rawEnd = indexMap ? indexMap[found + needle.length]! : found + needle.length;
      if (rawEnd <= rawStart && rawStart < run.text.length) {
        const code = run.text.charCodeAt(rawStart);
        const charWidth =
          code >= 0xd800 && code <= 0xdbff && rawStart + 1 < run.text.length ? 2 : 1;
        rawEnd = Math.min(run.text.length, rawStart + charWidth);
      }
      const startSeg = locateSegment(run.segments, rawStart, false);
      const endSeg = locateSegment(run.segments, rawEnd, true);
      if (startSeg && endSeg) {
        const startOffset = Math.max(0, Math.min(rawStart - startSeg.start, startSeg.node.length));
        const endOffset = Math.max(0, Math.min(rawEnd - endSeg.start, endSeg.node.length));
        const range = doc.createRange();
        range.setStart(startSeg.node, startOffset);
        range.setEnd(endSeg.node, endOffset);
        ranges.push(range);
      }
      offset = found + needle.length;
    }
  }
  return ranges;
}

let activeHighlightOwner: symbol | undefined;

export function clearChatFindHighlights(owner?: symbol): void {
  if (owner !== undefined && activeHighlightOwner !== owner) return;
  activeHighlightOwner = undefined;
  if (!supportsCustomHighlights()) return;
  CSS.highlights.delete(CHAT_FIND_HIGHLIGHT);
  CSS.highlights.delete(CHAT_FIND_ACTIVE_HIGHLIGHT);
}

/**
 * Registers CSS Custom Highlights across currently mounted virtualized message rows without
 * mutating React-owned DOM, returning the active match `Range` when mounted.
 */
export function applyChatFindHighlights({
  root,
  query,
  activeMatch,
  owner,
}: {
  readonly root: Element | null;
  readonly query: string;
  readonly activeMatch?: ChatFindMatch;
  readonly owner?: symbol;
}): Range | null {
  const needle = query.trim();
  if (!root || !needle) {
    clearChatFindHighlights(owner);
    return null;
  }

  const allRanges: Range[] = [];
  let activeRange: Range | null = null;
  const rows = root.querySelectorAll<HTMLElement>("[data-chat-message]");

  for (const row of rows) {
    const rowRanges = collectElementMatchRanges(row, needle);
    if (rowRanges.length === 0) continue;
    allRanges.push(...rowRanges);
    if (activeMatch && row.dataset.chatMessage === activeMatch.messageId) {
      activeRange = rowRanges[activeMatch.occurrenceInMessage] ?? rowRanges[0] ?? null;
    }
  }

  activeHighlightOwner = owner;

  if (supportsCustomHighlights()) {
    // Clear previous find highlights before registering new ones so stale ranges never linger.
    CSS.highlights.delete(CHAT_FIND_HIGHLIGHT);
    CSS.highlights.delete(CHAT_FIND_ACTIVE_HIGHLIGHT);
    if (allRanges.length > 0) {
      const allHighlight = new Highlight(...allRanges);
      allHighlight.priority = 0;
      CSS.highlights.set(CHAT_FIND_HIGHLIGHT, allHighlight);
    }
    if (activeRange) {
      const activeHighlight = new Highlight(activeRange);
      activeHighlight.priority = 1;
      CSS.highlights.set(CHAT_FIND_ACTIVE_HIGHLIGHT, activeHighlight);
    }
  }

  return activeRange;
}
