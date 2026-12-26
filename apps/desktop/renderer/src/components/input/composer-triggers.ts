export interface ComposerTrigger {
  readonly kind: "slash" | "mention";
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

export interface ParsedMentionQuery {
  readonly pathQuery: string;
  readonly line?: number;
  readonly endLine?: number;
}

const SLASH_BEFORE_RE = /^(\s*)\/([^\s]*)$/;
const MENTION_BEFORE_RE = /(^|\s)@([^\s]*)$/;
const MENTION_LINE_SUFFIX_RE = /^(.*?):(\d+)?(?:-(\d+))?$/;

/**
 * Detects an active `/` slash command or `@` mention trigger at the given caret offset.
 * - `/` only triggers at the start of input (leading whitespace allowed), with no whitespace
 *   after `/` and no second `/` or `\` in the token so filesystem paths like `/usr/bin` never trigger.
 * - `@` triggers at the start of input or after whitespace, never inside emails (`user@domain.com`),
 *   and accepts optional `:line` / `:start-end` suffixes.
 */
export function detectComposerTrigger(value: string, caret: number): ComposerTrigger | null {
  const clamped = Math.max(0, Math.min(caret, value.length));
  const before = value.slice(0, clamped);
  const afterToken = value.slice(clamped).match(/^[^\s]*/)?.[0] ?? "";

  const slashMatch = SLASH_BEFORE_RE.exec(before);
  if (slashMatch) {
    const leading = slashMatch[1] ?? "";
    const query = slashMatch[2] ?? "";
    const fullToken = `${query}${afterToken}`;
    if (fullToken.includes("/") || fullToken.includes("\\")) {
      return null;
    }
    return {
      kind: "slash",
      query,
      start: leading.length,
      end: clamped,
    };
  }

  const mentionMatch = MENTION_BEFORE_RE.exec(before);
  if (mentionMatch) {
    const query = mentionMatch[2] ?? "";
    const start = clamped - query.length - 1;
    return {
      kind: "mention",
      query,
      start,
      end: clamped,
    };
  }

  return null;
}

/**
 * Splits an optional `:line` or `:start-end` suffix from a mention query so workspace file search
 * matches the path cleanly while keeping line numbers for display and preview.
 */
export function parseMentionQuery(query: string): ParsedMentionQuery {
  const match = MENTION_LINE_SUFFIX_RE.exec(query);
  if (!match || !match[1]) {
    return { pathQuery: query };
  }
  const pathQuery = match[1];
  const line = match[2] ? Number.parseInt(match[2], 10) : undefined;
  const rawEndLine = match[3] ? Number.parseInt(match[3], 10) : undefined;
  const endLine =
    line !== undefined && rawEndLine !== undefined && rawEndLine >= line ? rawEndLine : undefined;
  return {
    pathQuery,
    ...(line !== undefined && Number.isFinite(line) && line > 0 ? { line } : {}),
    ...(endLine !== undefined && Number.isFinite(endLine) && endLine > 0 ? { endLine } : {}),
  };
}

/**
 * Rewrites a lone Chinese IME slash key (`、`) typed into an empty composer to `/`,
 * allowing Chinese users to open slash commands without switching input methods.
 */
export function rewriteEmptyChineseSlash(prevValue: string, nextValue: string): string {
  if (prevValue === "" && nextValue === "、") {
    return "/";
  }
  return nextValue;
}

/**
 * Replaces the character range `[trigger.start, trigger.end)` with `replacement`
 * and returns the updated string plus the resulting caret offset.
 */
export function replaceTriggerRange(
  value: string,
  trigger: { readonly start: number; readonly end: number },
  replacement: string,
): { readonly value: string; readonly caret: number } {
  const start = Math.max(0, Math.min(trigger.start, value.length));
  const end = Math.max(start, Math.min(trigger.end, value.length));
  const before = value.slice(0, start);
  const after = value.slice(end);
  return {
    value: `${before}${replacement}${after}`,
    caret: start + replacement.length,
  };
}
