const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  yen: "¥",
  euro: "€",
  pound: "£",
  cent: "¢",
  sect: "§",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  rarr: "→",
  larr: "←",
};

function isValidScalarCodePoint(code: number): boolean {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/gu, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return isValidScalarCodePoint(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return isValidScalarCodePoint(code) ? String.fromCodePoint(code) : full;
    }
    const key = entity.toLowerCase();
    return Object.hasOwn(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key]! : full;
  });
}

export function extractHtmlTitle(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/iu);
  if (!match?.[1]) return undefined;
  const cleaned = decodeHtmlEntities(match[1].replace(/<[^>]+>/gu, ""))
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned || undefined;
}

const RAW_TEXT_NON_CONTENT_TAGS = new Set(["script", "style"]);

function stripNonContentBlockTags(html: string): string {
  const tagPattern =
    /<(\/?)(script|style|noscript|svg|iframe|object|embed|template|canvas|head|nav|footer|aside)(?=[\s/>])[^>]*>/giu;
  const parts: string[] = [];
  const stack: string[] = [];
  let cursor = 0;
  let omitStart = -1;

  for (const match of html.matchAll(tagPattern)) {
    const token = match[0];
    const isClosing = match[1] === "/";
    const tag = match[2]!.toLowerCase();
    const index = match.index;
    const isSelfClosing = !isClosing && /\/\s*>$/u.test(token);

    if (stack.length === 0) {
      if (isClosing) {
        continue;
      }
      parts.push(html.slice(cursor, index));
      if (isSelfClosing) {
        cursor = index + token.length;
      } else {
        omitStart = index;
        stack.push(tag);
      }
      continue;
    }

    const top = stack[stack.length - 1]!;
    if (RAW_TEXT_NON_CONTENT_TAGS.has(top)) {
      if (isClosing && tag === top) {
        stack.pop();
        if (stack.length === 0) {
          cursor = index + token.length;
          omitStart = -1;
        }
      }
      continue;
    }

    if (!isClosing) {
      if (!isSelfClosing) {
        stack.push(tag);
      }
      continue;
    }

    const matchIndex = stack.lastIndexOf(tag);
    if (matchIndex !== -1) {
      stack.length = matchIndex;
      if (stack.length === 0) {
        cursor = index + token.length;
        omitStart = -1;
      }
    }
  }

  if (stack.length > 0 && omitStart !== -1) {
    // Only discard unclosed raw-text blocks (script/style); keep unclosed structural tags to avoid dropping page body.
    if (!RAW_TEXT_NON_CONTENT_TAGS.has(stack[0]!)) {
      parts.push(html.slice(omitStart));
    }
  } else {
    parts.push(html.slice(cursor));
  }

  return parts.join("");
}

function stripNonContentElements(html: string): string {
  return stripNonContentBlockTags(html.replace(/<!--[\s\S]*?-->/gu, "")).replace(
    /<(meta|link|base|input|button|select|textarea)\b[^>]*\/?>/giu,
    "",
  );
}

function selectPrimaryHtmlRegion(html: string): string {
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/iu);
  if (mainMatch?.[1] && stripTagsInline(mainMatch[1]).length >= 200) {
    return mainMatch[1];
  }
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/iu);
  if (articleMatch?.[1] && stripTagsInline(articleMatch[1]).length >= 200) {
    return articleMatch[1];
  }
  return html;
}

function resolveLinkHref(rawHref: string, baseUrl?: string): string | undefined {
  const decoded = decodeHtmlEntities(rawHref).trim();
  if (!decoded || decoded.startsWith("#")) return undefined;
  // Strip ASCII control characters and whitespace before scheme inspection to match WHATWG URL parsing.
  const schemeCandidate = decoded.replace(/[\p{Cc}\s]+/gu, "");
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/u.exec(schemeCandidate);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme !== "http" && scheme !== "https" && scheme !== "mailto") return undefined;
  }
  if (!baseUrl) return decoded;
  try {
    const resolved = new URL(decoded, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return undefined;
    return resolved.href;
  } catch {
    return undefined;
  }
}

function longestBacktickRun(text: string): number {
  let max = 0;
  for (const match of text.matchAll(/`+/gu)) {
    if (match[0].length > max) max = match[0].length;
  }
  return max;
}

function stripTagsInline(fragment: string): string {
  return decodeHtmlEntities(fragment.replace(/<[^>]+>/gu, ""))
    .replace(/[ \t\r\n]+/gu, " ")
    .trim();
}

/** Convert HTML to clean, readable Markdown optimized for LLM consumption without external DOM dependencies. */
export function htmlToMarkdown(html: string, baseUrl?: string): string {
  const codeSpans: string[] = [];
  let source = selectPrimaryHtmlRegion(stripNonContentElements(html));
  // Choose a collision-free sentinel that does not appear in the input HTML.
  let sentinel = "ETA_CODE_SPAN_";
  while (source.includes(sentinel)) {
    sentinel += "X";
  }
  const stashCode = (markdown: string): string => {
    const placeholder = `${sentinel}${codeSpans.length}_END`;
    codeSpans.push(markdown);
    return placeholder;
  };

  // Preserve <pre><code> blocks verbatim before normalizing inline whitespace.
  source = source.replace(
    /<pre\b[^>]*>\s*(?:<code\b([^>]*)>)?([\s\S]*?)(?:<\/code>\s*)?<\/pre>/giu,
    (_match, attrs: string | undefined, inner: string) => {
      const langMatch = attrs?.match(/class\s*=\s*["'][^"']*(?:language-|lang-)([a-z0-9_+-]+)/iu);
      const lang = langMatch?.[1]?.toLowerCase() ?? "";
      const code = decodeHtmlEntities(inner.replace(/<[^>]+>/gu, ""))
        .replace(/\r\n/gu, "\n")
        .replace(/^\n+|\n+$/gu, "");
      const fence = "`".repeat(Math.max(3, longestBacktickRun(code) + 1));
      return stashCode(`\n\n${fence}${lang}\n${code}\n${fence}\n\n`);
    },
  );

  // Inline <code> (stashed so later tag-stripping and entity decoding never mangle <T> or &lt;)
  source = source.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/giu, (_m, inner: string) => {
    const text = decodeHtmlEntities(inner.replace(/<[^>]+>/gu, ""))
      .replace(/\s+/gu, " ")
      .trim();
    if (!text) return "";
    const fence = "`".repeat(longestBacktickRun(text) + 1);
    const needsPadding =
      text.startsWith("`") ||
      text.endsWith("`") ||
      (text.startsWith(" ") && text.endsWith(" ") && /[^ ]/u.test(text));
    const pad = needsPadding ? " " : "";
    return stashCode(`${fence}${pad}${text}${pad}${fence}`);
  });

  // Images with alt text
  source = source.replace(/<img\b([^>]*)>/giu, (_m, attrs: string) => {
    const alt = attrs.match(/alt\s*=\s*["']([^"']*)["']/iu)?.[1];
    const cleanAlt = alt ? decodeHtmlEntities(alt).trim() : "";
    return cleanAlt ? `[Image: ${cleanAlt}]` : "";
  });

  // Links
  source = source.replace(
    /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/giu,
    (
      _m,
      dq: string | undefined,
      sq: string | undefined,
      bare: string | undefined,
      inner: string,
    ) => {
      const label = stripTagsInline(inner);
      const href = resolveLinkHref(dq ?? sq ?? bare ?? "", baseUrl);
      if (!label) return href ?? "";
      if (!href) return label;
      return `[${label}](${href})`;
    },
  );

  // Headings
  source = source.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/giu,
    (_m, level: string, inner: string) => {
      const text = stripTagsInline(inner);
      if (!text) return "";
      return `\n\n${"#".repeat(Number(level))} ${text}\n\n`;
    },
  );

  // Emphasis & strong
  source = source.replace(
    /<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/giu,
    (_m, _t: string, inner: string) => {
      const text = stripTagsInline(inner);
      return text ? `**${text}**` : "";
    },
  );
  source = source.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/giu, (_m, _t: string, inner: string) => {
    const text = stripTagsInline(inner);
    return text ? `*${text}*` : "";
  });

  // Blockquotes
  source = source.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/giu, (_m, inner: string) => {
    const text = stripTagsInline(inner);
    if (!text) return "";
    return `\n\n> ${text}\n\n`;
  });

  // Simple tables -> pipe rows
  source = source.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu, (_m, inner: string) => {
    const cells: string[] = [];
    inner.replace(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/giu, (_c, cell: string) => {
      cells.push(stripTagsInline(cell).replace(/\|/gu, "\\|"));
      return "";
    });
    return cells.length ? `\n| ${cells.join(" | ")} |` : "";
  });

  // List items & structural line breaks
  source = source
    .replace(/<hr\b[^>]*\/?>/giu, "\n\n---\n\n")
    .replace(/<br\b[^>]*\/?>/giu, "\n")
    .replace(/<li\b[^>]*>/giu, "\n- ")
    .replace(/<\/li>/giu, "")
    .replace(
      /<\/(?:p|div|section|article|main|header|footer|nav|aside|ul|ol|dl|dt|dd|table|figure|figcaption)>/giu,
      "\n\n",
    )
    .replace(/<(?:p|div|section|article|main|ul|ol|table)\b[^>]*>/giu, "\n");

  // Strip any remaining tags and decode entities
  source = decodeHtmlEntities(source.replace(/<[^>]+>/gu, ""));

  // Clean lines while keeping codeblock placeholders intact
  source = source
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/gu, " ").trim())
    .join("\n");

  // Restore fenced and inline code spans
  const restorePattern = new RegExp(`${sentinel}(\\d+)_END`, "gu");
  source = source.replace(restorePattern, (_m, index: string) => {
    return codeSpans[Number(index)] ?? "";
  });

  return source.replace(/\n{3,}/gu, "\n\n").trim();
}

/** Extract clean plain text from HTML. */
export function htmlToText(html: string): string {
  const source = selectPrimaryHtmlRegion(stripNonContentElements(html))
    .replace(/<br\b[^>]*\/?>/giu, "\n")
    .replace(
      /<\/(?:p|div|section|article|main|h[1-6]|li|tr|blockquote|pre|header|footer|table)>/giu,
      "\n",
    )
    .replace(/<[^>]+>/gu, " ");
  return decodeHtmlEntities(source)
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/gu, " ").trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}
