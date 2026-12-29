import type { ImageAttachment } from "@eta/core/images/types";

export interface WorkspaceFileSearchInput {
  readonly workspaceId?: string;
  readonly threadId?: string;
  readonly query: string;
  readonly limit?: number;
  readonly includeDirs?: boolean;
}

export interface WorkspaceFileSearchItem {
  readonly path: string;
  readonly name: string;
  readonly kind: "file" | "dir";
  readonly modified?: boolean;
}

export type WorkspaceFileSearchUnavailableReason =
  | "missing"
  | "cloud-unsupported"
  | "ssh-unsupported";

export type WorkspaceFileSearchResult =
  | {
      readonly status: "ready";
      readonly items: readonly WorkspaceFileSearchItem[];
      readonly truncated: boolean;
    }
  | {
      readonly status: "unavailable";
      readonly reason: WorkspaceFileSearchUnavailableReason;
    };

export type AttachmentSource =
  | { readonly path: string }
  | { readonly data: string; readonly name: string; readonly mimeType?: string };

export interface PrepareAttachmentInput {
  readonly source: AttachmentSource;
  readonly workspaceId?: string;
  readonly cwd?: string;
  readonly provider?: string;
  readonly modelId?: string;
}

export type AttachmentErrorReason =
  | "missing"
  | "too-large"
  | "unsupported-binary"
  | "pdf-no-text"
  | "unreadable";

export type PreparedAttachmentResult =
  | {
      readonly status: "ready";
      readonly kind: "image";
      readonly name: string;
      readonly size: number;
      readonly attachment: ImageAttachment;
    }
  | {
      readonly status: "ready";
      readonly kind: "video";
      readonly name: string;
      readonly size: number;
      readonly attachment: ImageAttachment;
    }
  | {
      readonly status: "ready";
      readonly kind: "text";
      readonly name: string;
      readonly path?: string;
      readonly displayPath?: string;
      readonly language?: string;
      readonly content: string;
      readonly truncated: boolean;
      readonly totalLines: number;
      readonly size: number;
    }
  | {
      readonly status: "ready";
      readonly kind: "pdf";
      readonly name: string;
      readonly path?: string;
      readonly displayPath?: string;
      readonly content: string;
      readonly pages: number;
      readonly truncated: boolean;
      readonly size: number;
    }
  | {
      readonly status: "ready";
      readonly kind: "folder";
      readonly name: string;
      readonly path: string;
      readonly displayPath: string;
      readonly tree: string;
      readonly entryCount: number;
      readonly truncated: boolean;
    }
  | {
      readonly status: "ready";
      readonly kind: "file-ref";
      readonly name: string;
      readonly path: string;
      readonly displayPath: string;
      readonly size: number;
    }
  | {
      readonly status: "error";
      readonly reason: AttachmentErrorReason;
      readonly name: string;
      readonly message?: string;
    };

export type ComposerContextKind =
  | "file"
  | "folder"
  | "diff"
  | "terminal"
  | "text"
  | "pdf"
  | "pasted"
  | "file-ref";

export interface ComposerContextItem {
  readonly kind: ComposerContextKind;
  readonly label: string;
  readonly path?: string;
  readonly meta?: string;
  readonly content?: string;
}

export interface ParsedComposerContext {
  readonly kind: ComposerContextKind;
  readonly label: string;
  readonly path?: string;
  readonly meta?: string;
}

export const COMPOSER_CONTEXT_SENTINEL = "<!-- eta-context:v1 -->";
export const MAX_COMPOSER_CONTEXT_ITEMS = 20;
export const MAX_COMPOSER_INLINE_CHARS = 256 * 1024;

const VALID_KINDS = new Set<ComposerContextKind>([
  "file",
  "folder",
  "diff",
  "terminal",
  "text",
  "pdf",
  "pasted",
  "file-ref",
]);

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ");
}

function unescapeAttr(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function sanitizeBody(content: string): string {
  // Prevent user file contents from prematurely terminating an <eta-context> tag.
  return content.replaceAll("</eta-context>", "<\\/eta-context>");
}

/**
 * Serializes user text and structured context/attachment items deterministically.
 * Always keeps the user's own text first so titles, queue previews, and retries stay clean.
 */
export function serializeComposerPrompt(
  userText: string,
  contexts: readonly ComposerContextItem[],
): string {
  const trimmedUser = userText.trimEnd();
  const capped = contexts.slice(0, MAX_COMPOSER_CONTEXT_ITEMS);
  if (capped.length === 0) return userText;

  let remainingChars = MAX_COMPOSER_INLINE_CHARS;
  const blocks: string[] = [];

  for (const item of capped) {
    const attrs = [`kind="${escapeAttr(item.kind)}"`, `label="${escapeAttr(item.label)}"`];
    if (item.path) attrs.push(`path="${escapeAttr(item.path)}"`);
    if (item.meta) attrs.push(`meta="${escapeAttr(item.meta)}"`);

    let body = "";
    if (item.content && remainingChars > 0) {
      const normalized = sanitizeBody(item.content.replace(/\r\n?/g, "\n")).trimEnd();
      if (normalized.length <= remainingChars) {
        body = normalized;
        remainingChars -= normalized.length;
      } else {
        body = `${normalized.slice(0, remainingChars)}\n... [truncated]`;
        remainingChars = 0;
      }
    } else if (item.path && (item.kind === "file" || item.kind === "file-ref")) {
      body = `Path: ${item.path}`;
    } else if (item.path && item.kind === "folder") {
      body = `Directory: ${item.path}`;
    }

    blocks.push(
      body
        ? `<eta-context ${attrs.join(" ")}>\n${body}\n</eta-context>`
        : `<eta-context ${attrs.join(" ")}></eta-context>`,
    );
  }

  const envelope = `${COMPOSER_CONTEXT_SENTINEL}\n${blocks.join("\n")}`;
  return trimmedUser ? `${trimmedUser}\n\n${envelope}` : envelope;
}

const CONTEXT_OPEN_TAG = /<eta-context\s+([^>]+)>/g;
const ATTR_REGEX = /([a-z]+)="([^"]*)"/g;

/**
 * Extracts user-authored text and lightweight display metadata from a serialized prompt.
 * Plain messages without the sentinel pass through untouched.
 */
export function parseComposerPrompt(rawText: string): {
  readonly text: string;
  readonly contexts: readonly ParsedComposerContext[];
} {
  const sentinelIndex = rawText.indexOf(COMPOSER_CONTEXT_SENTINEL);
  if (sentinelIndex < 0) {
    return { text: rawText, contexts: [] };
  }

  const before = rawText.slice(0, sentinelIndex).replace(/\n+$/, "");
  const after = rawText.slice(sentinelIndex + COMPOSER_CONTEXT_SENTINEL.length);
  const contexts: ParsedComposerContext[] = [];

  for (const match of after.matchAll(CONTEXT_OPEN_TAG)) {
    const attrText = match[1] ?? "";
    let kind: ComposerContextKind | undefined;
    let label: string | undefined;
    let path: string | undefined;
    let meta: string | undefined;
    for (const attr of attrText.matchAll(ATTR_REGEX)) {
      const key = attr[1];
      const val = unescapeAttr(attr[2] ?? "");
      if (key === "kind" && VALID_KINDS.has(val as ComposerContextKind)) {
        kind = val as ComposerContextKind;
      } else if (key === "label") {
        label = val;
      } else if (key === "path") {
        path = val;
      } else if (key === "meta") {
        meta = val;
      }
    }
    if (kind && label) {
      contexts.push({
        kind,
        label,
        ...(path ? { path } : {}),
        ...(meta ? { meta } : {}),
      });
    }
  }

  if (contexts.length === 0) {
    return { text: rawText, contexts: [] };
  }
  return { text: before, contexts };
}
