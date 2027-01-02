export const MAX_FILE_FIND_MATCHES = 5000;
export const MAX_FILE_FIND_QUERY_LENGTH = 200;

export const FILE_FIND_HIGHLIGHT = "eta-file-find";
export const FILE_FIND_ACTIVE_HIGHLIGHT = "eta-file-find-active";

export interface FileFindMatch {
  readonly lineNumber: number;
  readonly startColumn: number;
  readonly endColumn: number;
  readonly occurrenceInLine: number;
}

export interface FileFindResult {
  readonly matches: readonly FileFindMatch[];
  readonly truncated: boolean;
}

export const EMPTY_FILE_FIND_RESULT: FileFindResult = {
  matches: [],
  truncated: false,
};

export type FileFindShortcutAction = "open" | "next" | "previous" | "close";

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

/** Searches loaded file lines for exact or case-insensitive matches, bounded to `maxMatches`. */
export function findFileMatches(
  lines: readonly string[],
  rawQuery: string,
  options: { readonly matchCase?: boolean; readonly maxMatches?: number } = {},
): FileFindResult {
  if (!rawQuery || lines.length === 0) return EMPTY_FILE_FIND_RESULT;

  const matchCase = options.matchCase === true;
  const needle = matchCase ? rawQuery : rawQuery.toLowerCase();
  if (!needle) return EMPTY_FILE_FIND_RESULT;

  const limit =
    typeof options.maxMatches === "number" && Number.isFinite(options.maxMatches)
      ? Math.max(1, Math.floor(options.maxMatches))
      : MAX_FILE_FIND_MATCHES;
  const matches: FileFindMatch[] = [];

  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index]!;
    if (!rawLine) continue;

    const haystack = matchCase ? rawLine : rawLine.toLowerCase();
    let indexMap: Int32Array | undefined;
    let offset = 0;
    let occurrenceInLine = 0;

    while (offset <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, offset);
      if (found === -1) break;

      if (matches.length >= limit) {
        return { matches, truncated: true };
      }

      let startColumn = found;
      let endColumn = found + needle.length;
      if (!matchCase && haystack.length !== rawLine.length) {
        indexMap ??= buildLowerToRawIndexMap(rawLine, haystack.length);
        startColumn = indexMap[found]!;
        endColumn = indexMap[found + needle.length]!;
        if (endColumn <= startColumn && startColumn < rawLine.length) {
          const code = rawLine.charCodeAt(startColumn);
          const width =
            code >= 0xd800 && code <= 0xdbff && startColumn + 1 < rawLine.length ? 2 : 1;
          endColumn = Math.min(rawLine.length, startColumn + width);
        }
      }

      matches.push({
        lineNumber: index + 1,
        startColumn,
        endColumn,
        occurrenceInLine,
      });
      occurrenceInLine++;
      offset = found + needle.length;
    }
  }

  return { matches, truncated: false };
}

/** Advances the active file match index with wrap-around, or returns -1 when empty. */
export function stepFileFindIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return delta > 0 ? 0 : total - 1;
  return (current + delta + total) % total;
}

/** Keeps the active match pinned on the same line/occurrence across refreshes when it still exists. */
export function reconcileFileFindIndex(
  previousMatch: FileFindMatch | undefined,
  nextMatches: readonly FileFindMatch[],
  previousIndex: number,
): number {
  if (nextMatches.length === 0) return -1;
  if (previousMatch) {
    const preserved = nextMatches.findIndex(
      (match) =>
        match.lineNumber === previousMatch.lineNumber &&
        match.occurrenceInLine === previousMatch.occurrenceInLine,
    );
    if (preserved !== -1) return preserved;
  }
  if (previousIndex < 0) return 0;
  return Math.min(previousIndex, nextMatches.length - 1);
}

/** Classifies keyboard find shortcuts scoped to an active file viewer panel. */
export function shouldHandleFileFindShortcut(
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
  options: {
    readonly mac: boolean;
    readonly findOpen: boolean;
    readonly roots: readonly (Element | null)[];
  },
): FileFindShortcutAction | null {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return null;
  const target = event.target instanceof Element ? event.target : null;
  if (!target || !options.roots.some((root) => root !== null && root.contains(target))) return null;
  if (target.closest('[role="dialog"], [role="alertdialog"]')) return null;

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

/** Reads a short single-line selection inside the file content area to prefill Find. */
export function readFileSelectionQuery(
  root: Element | null,
  selection: Selection | null,
): string | undefined {
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  if (!anchor || !focus || !root.contains(anchor) || !root.contains(focus)) return undefined;
  const text = selection.toString();
  if (!text || /[\r\n]/u.test(text) || text.length > MAX_FILE_FIND_QUERY_LENGTH) return undefined;
  return text;
}

interface TextSegment {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
}

function collectLineSegments(lineContent: Element): TextSegment[] {
  const doc = lineContent.ownerDocument;
  const walker = doc.createTreeWalker(lineContent, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    if (!textNode.data) continue;
    const start = offset;
    offset += textNode.data.length;
    segments.push({ node: textNode, start, end: offset });
  }
  return segments;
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

export function supportsFileCustomHighlights(): boolean {
  return (
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    typeof Highlight !== "undefined" &&
    typeof Range !== "undefined"
  );
}

let activeFileHighlightOwner: symbol | undefined;

export function clearFileFindHighlights(owner?: symbol): void {
  if (owner !== undefined && activeFileHighlightOwner !== owner) return;
  activeFileHighlightOwner = undefined;
  if (!supportsFileCustomHighlights()) return;
  CSS.highlights.delete(FILE_FIND_HIGHLIGHT);
  CSS.highlights.delete(FILE_FIND_ACTIVE_HIGHLIGHT);
}

/**
 * Registers CSS Custom Highlights across matched syntax-highlighted file lines without
 * mutating React-owned DOM, returning the active match `Range` when available.
 */
export function applyFileFindHighlights({
  root,
  matches,
  activeIndex,
  owner,
}: {
  readonly root: Element | null;
  readonly matches: readonly FileFindMatch[];
  readonly activeIndex: number;
  readonly owner?: symbol;
}): Range | null {
  if (!root || matches.length === 0) {
    clearFileFindHighlights(owner);
    return null;
  }

  const byLine = new Map<number, { readonly match: FileFindMatch; readonly index: number }[]>();
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i]!;
    const bucket = byLine.get(match.lineNumber);
    if (bucket) bucket.push({ match, index: i });
    else byLine.set(match.lineNumber, [{ match, index: i }]);
  }

  const doc = root.ownerDocument;
  const allRanges: Range[] = [];
  let activeRange: Range | null = null;

  for (const [lineNumber, lineMatches] of byLine) {
    const lineContent = root.querySelector(`[data-line="${lineNumber}"] [data-file-line-content]`);
    if (!lineContent) continue;
    const segments = collectLineSegments(lineContent);
    if (segments.length === 0) continue;

    for (const { match, index } of lineMatches) {
      const startSeg = locateSegment(segments, match.startColumn, false);
      const endSeg = locateSegment(segments, match.endColumn, true);
      if (!startSeg || !endSeg) continue;
      const startOffset = Math.max(
        0,
        Math.min(match.startColumn - startSeg.start, startSeg.node.length),
      );
      const endOffset = Math.max(0, Math.min(match.endColumn - endSeg.start, endSeg.node.length));
      const range = doc.createRange();
      range.setStart(startSeg.node, startOffset);
      range.setEnd(endSeg.node, endOffset);
      allRanges.push(range);
      if (index === activeIndex) activeRange = range;
    }
  }

  activeFileHighlightOwner = owner;

  if (supportsFileCustomHighlights()) {
    // Clear previous file highlights before registering new ones so stale ranges never linger.
    CSS.highlights.delete(FILE_FIND_HIGHLIGHT);
    CSS.highlights.delete(FILE_FIND_ACTIVE_HIGHLIGHT);
    if (allRanges.length > 0) {
      const allHighlight = new Highlight(...allRanges);
      allHighlight.priority = 0;
      CSS.highlights.set(FILE_FIND_HIGHLIGHT, allHighlight);
    }
    if (activeRange) {
      const activeHighlight = new Highlight(activeRange);
      activeHighlight.priority = 1;
      CSS.highlights.set(FILE_FIND_ACTIVE_HIGHLIGHT, activeHighlight);
    }
  }

  return activeRange;
}
