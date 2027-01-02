import type { AnnotationSide, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";

export const MAX_DIFF_EXCERPT_LINES = 24;

export interface NormalizedDiffSelection {
  readonly startLine: number;
  readonly endLine: number;
  readonly side: AnnotationSide;
}

export interface DiffExcerptResult {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

const EXTENSION_LANGUAGES: Readonly<Record<string, string>> = {
  ts: "ts",
  tsx: "tsx",
  mts: "ts",
  cts: "ts",
  js: "js",
  jsx: "jsx",
  mjs: "js",
  cjs: "js",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  cc: "cpp",
  cpp: "cpp",
  h: "c",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  sh: "sh",
  bash: "bash",
  zsh: "zsh",
  json: "json",
  jsonc: "jsonc",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  md: "markdown",
  html: "html",
  css: "css",
  scss: "scss",
  sql: "sql",
  xml: "xml",
};

function normalizeLineNumber(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.trunc(value)) : 1;
}

/** Normalizes a Pierre line selection (including reversed drags) into an ordered range and side. */
export function normalizeDiffSelection(range: SelectedLineRange): NormalizedDiffSelection {
  const first = normalizeLineNumber(range.start);
  const second = normalizeLineNumber(range.end);
  const start = Math.min(first, second);
  const end = Math.max(first, second);
  const rawSide = range.endSide ?? range.side;
  const side: AnnotationSide = rawSide === "deletions" ? "deletions" : "additions";
  return { startLine: start, endLine: end, side };
}

/** Formats a compact file-and-line reference (`path:L12` or `path:L12-L18`). */
export function formatDiffLineRange(path: string, selection: NormalizedDiffSelection): string {
  const cleanPath = path.replace(/[\r\n]+/gu, " ").trim() || "diff";
  return selection.startLine === selection.endLine
    ? `${cleanPath}:L${selection.startLine}`
    : `${cleanPath}:L${selection.startLine}-L${selection.endLine}`;
}

/** Infers a Markdown code-fence language hint from a file path. */
export function inferFenceLanguage(path: string): string {
  const base = path.split(/[\\/]/u).at(-1)?.toLowerCase() ?? "";
  if (base === "dockerfile" || base.endsWith(".dockerfile")) return "dockerfile";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  const ext = base.slice(dot + 1);
  return Object.hasOwn(EXTENSION_LANGUAGES, ext) ? EXTENSION_LANGUAGES[ext]! : "";
}

function stripLineEnding(line: string): string {
  return line.replace(/\r?\n$/u, "");
}

/** Extracts the selected lines for the chosen side from parsed diff hunks, bounded to maxLines. */
export function extractDiffExcerpt(
  fileDiff: FileDiffMetadata,
  selection: NormalizedDiffSelection,
  maxLines = MAX_DIFF_EXCERPT_LINES,
): DiffExcerptResult {
  const limit = Number.isFinite(maxLines)
    ? Math.max(1, Math.trunc(maxLines))
    : MAX_DIFF_EXCERPT_LINES;
  const sideLines =
    selection.side === "deletions" ? fileDiff.deletionLines : fileDiff.additionLines;
  const collected: string[] = [];
  let truncated = false;

  for (const hunk of fileDiff.hunks) {
    const hunkStart = selection.side === "deletions" ? hunk.deletionStart : hunk.additionStart;
    const hunkCount = selection.side === "deletions" ? hunk.deletionCount : hunk.additionCount;
    const baseIndex =
      selection.side === "deletions" ? hunk.deletionLineIndex : hunk.additionLineIndex;
    if (hunkCount <= 0) continue;

    const overlapStart = Math.max(selection.startLine, hunkStart);
    const overlapEnd = Math.min(selection.endLine, hunkStart + hunkCount - 1);
    if (overlapStart > overlapEnd) continue;

    for (let lineNumber = overlapStart; lineNumber <= overlapEnd; lineNumber++) {
      if (collected.length >= limit) {
        truncated = true;
        return { lines: collected, truncated };
      }
      const index = baseIndex + (lineNumber - hunkStart);
      const raw = sideLines[index];
      if (raw !== undefined) {
        collected.push(stripLineEnding(raw));
      }
    }
  }

  return { lines: collected, truncated };
}

function safeBacktickFence(content: string): string {
  let maxRun = 2;
  for (const match of content.matchAll(/`+/gu)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  return "`".repeat(maxRun + 1);
}

function safeInlineCode(content: string): string {
  let maxRun = 0;
  for (const match of content.matchAll(/`+/gu)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  const delimiter = "`".repeat(maxRun + 1);
  const needsPadding = content.startsWith("`") || content.endsWith("`");
  return needsPadding
    ? `${delimiter} ${content} ${delimiter}`
    : `${delimiter}${content}${delimiter}`;
}

/** Formats an inline diff review comment or line quote for insertion into the chat composer. */
export function formatDiffReviewSnippet({
  path,
  selection,
  excerpt,
  comment,
}: {
  readonly path: string;
  readonly selection: NormalizedDiffSelection;
  readonly excerpt: DiffExcerptResult;
  readonly comment: string;
}): string {
  const ref = formatDiffLineRange(path, selection);
  const sideTag = selection.side === "deletions" ? " (removed)" : "";
  const trimmedComment = comment.trim();
  const parts: string[] = [];

  parts.push(`${safeInlineCode(ref)}${sideTag}:`);

  if (excerpt.lines.length > 0) {
    const body = excerpt.truncated ? [...excerpt.lines, "…"].join("\n") : excerpt.lines.join("\n");
    const fence = safeBacktickFence(body);
    const lang = inferFenceLanguage(path);
    parts.push(`${fence}${lang}\n${body}\n${fence}`);
  }

  if (trimmedComment) {
    parts.push(trimmedComment);
  }

  return parts.join("\n");
}
