import { Context, Effect, Layer } from "effect";
import type { ImageProcessor } from "../../images/types.ts";
import type { WebFetchFormat, WebFetchToolDetails } from "../../shared/web-search.ts";
import { CoreEnvironmentService } from "../environment.ts";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  MAX_FETCH_RESPONSE_BYTES,
  MAX_FETCH_TIMEOUT_MS,
  fetchWithSafeRedirects,
  isAbortError,
  readBoundedBytes,
  type FetchImpl,
} from "../websearch/http.ts";
import { extractHtmlTitle, htmlToMarkdown, htmlToText } from "../websearch/html.ts";

const DEFAULT_MAX_CHARS = 30_000;
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

export interface WebFetchInput {
  readonly url: string;
  readonly format?: WebFetchFormat;
  readonly timeoutSeconds?: number;
  readonly maxChars?: number;
}

export interface WebFetchOptions {
  readonly signal?: AbortSignal;
  readonly processImage?: ImageProcessor;
  readonly imageResize?: Parameters<ImageProcessor>[2];
  readonly modelSupportsImages?: boolean;
}

export interface WebFetchResult {
  readonly content: ReadonlyArray<
    | { readonly type: "text"; readonly text: string }
    | { readonly type: "image"; readonly data: string; readonly mimeType: string }
  >;
  readonly details: WebFetchToolDetails;
}

export interface WebFetchEngine {
  fetch(input: WebFetchInput, options?: WebFetchOptions): Promise<WebFetchResult>;
}

function acceptHeaderFor(format: WebFetchFormat): string {
  switch (format) {
    case "markdown":
      return "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1";
    case "text":
      return "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1";
    case "html":
      return "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1";
  }
}

function isTextualMime(mime: string): boolean {
  if (!mime) return true;
  if (mime.startsWith("text/")) return true;
  return (
    mime === "application/json" ||
    mime.endsWith("+json") ||
    mime === "application/xml" ||
    mime.endsWith("+xml") ||
    mime === "application/javascript" ||
    mime === "application/typescript" ||
    mime === "application/x-yaml" ||
    mime === "application/yaml" ||
    mime === "application/toml" ||
    mime === "application/graphql" ||
    mime === "application/x-www-form-urlencoded"
  );
}

function looksBinary(bytes: Uint8Array): boolean {
  const sample = Math.min(bytes.byteLength, 8192);
  for (let i = 0; i < sample; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function sniffCharset(rawContentType: string, bytes: Uint8Array): string {
  const headerMatch = rawContentType.match(/charset\s*=\s*"?([a-zA-Z0-9._-]+)"?/iu);
  let label = headerMatch?.[1]?.trim().toLowerCase();
  if (!label) {
    const head = new TextDecoder("latin1").decode(
      bytes.subarray(0, Math.min(bytes.byteLength, 4096)),
    );
    const metaCharset = head.match(/<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/iu)?.[1];
    let metaContent: string | undefined;
    if (!metaCharset) {
      for (const tagMatch of head.matchAll(/<meta\b[^>]*>/giu)) {
        const tag = tagMatch[0];
        if (
          !/\bhttp-equiv\s*=\s*(?:"content-type"|'content-type'|content-type(?=[\s/>]))/iu.test(tag)
        ) {
          continue;
        }
        const contentAttr =
          tag.match(/\bcontent\s*=\s*"([^"]*)"/iu)?.[1] ??
          tag.match(/\bcontent\s*=\s*'([^']*)'/iu)?.[1];
        const charset = contentAttr?.match(/\bcharset\s*=\s*([a-zA-Z0-9._-]+)/iu)?.[1];
        if (charset) {
          metaContent = charset;
          break;
        }
      }
    }
    label = (metaCharset ?? metaContent)?.trim().toLowerCase();
  }
  if (!label || label === "utf8" || label === "utf-8") return "utf-8";
  if (label === "gb2312" || label === "gbk" || label === "gb_2312" || label === "gb_2312-80") {
    return "gb18030";
  }
  return label;
}

function decodeTextBytes(bytes: Uint8Array, rawContentType: string): string {
  const charset = sniffCharset(rawContentType, bytes);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

function sliceSurrogateSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return text.slice(0, end);
}

export function createWebFetchEngine(
  options: {
    readonly fetchImpl?: FetchImpl;
    readonly fallbackUserAgent?: string;
  } = {},
): WebFetchEngine {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const fallbackUserAgent = options.fallbackUserAgent ?? "eta";

  return {
    async fetch(input, execOptions = {}): Promise<WebFetchResult> {
      const format: WebFetchFormat =
        input.format === "text" || input.format === "html" ? input.format : "markdown";
      const timeoutMs =
        typeof input.timeoutSeconds === "number" && Number.isFinite(input.timeoutSeconds)
          ? Math.max(1_000, Math.min(MAX_FETCH_TIMEOUT_MS, Math.round(input.timeoutSeconds * 1000)))
          : DEFAULT_FETCH_TIMEOUT_MS;
      const maxChars =
        typeof input.maxChars === "number" && Number.isFinite(input.maxChars)
          ? Math.max(1_000, Math.min(100_000, Math.round(input.maxChars)))
          : DEFAULT_MAX_CHARS;

      let response: Response;
      let finalUrl: string;
      try {
        const fetched = await fetchWithSafeRedirects(
          input.url,
          {
            method: "GET",
            headers: {
              "User-Agent": BROWSER_USER_AGENT,
              Accept: acceptHeaderFor(format),
              "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
            },
          },
          {
            fetchImpl,
            signal: execOptions.signal,
            timeoutMs,
            cloudflareFallbackUserAgent: fallbackUserAgent,
          },
        );
        response = fetched.response;
        finalUrl = fetched.finalUrl;
      } catch (error) {
        if (execOptions.signal?.aborted) throw new Error("Web fetch cancelled");
        if (isAbortError(error)) {
          throw new Error(`Web fetch timed out after ${Math.round(timeoutMs / 1000)}s`);
        }
        throw error instanceof Error ? error : new Error("Web fetch request failed");
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Web fetch failed with HTTP ${response.status} for ${finalUrl}`);
      }

      let bytes: Uint8Array;
      try {
        bytes = await readBoundedBytes(response, MAX_FETCH_RESPONSE_BYTES, "Web fetch");
      } catch (error) {
        if (execOptions.signal?.aborted) throw new Error("Web fetch cancelled");
        if (isAbortError(error)) {
          throw new Error(`Web fetch timed out after ${Math.round(timeoutMs / 1000)}s`);
        }
        throw error;
      }
      const rawContentType = response.headers.get("content-type") ?? "";
      const mime = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";

      if (IMAGE_MIME_TYPES.has(mime)) {
        const normalizedMime = mime === "image/jpg" ? "image/jpeg" : mime;
        const details: WebFetchToolDetails = {
          kind: "web_fetch",
          url: input.url,
          finalUrl,
          status: response.status,
          contentType: normalizedMime,
          format,
          truncated: false,
          bytes: bytes.byteLength,
        };
        if (execOptions.processImage) {
          const prepared = await execOptions.processImage(bytes, finalUrl, execOptions.imageResize);
          return {
            content: [
              { type: "image", data: prepared.data, mimeType: prepared.mimeType },
              {
                type: "text",
                text: [
                  `Fetched image from ${finalUrl} (${prepared.mimeType}, ${bytes.byteLength} bytes).`,
                  ...(prepared.note ? [prepared.note] : []),
                  ...(execOptions.modelSupportsImages === false
                    ? ["Current model does not support images."]
                    : []),
                ].join("\n"),
              },
            ],
            details,
          };
        }
        return {
          content: [
            {
              type: "image",
              data: Buffer.from(bytes).toString("base64"),
              mimeType: normalizedMime,
            },
            {
              type: "text",
              text: `Fetched image from ${finalUrl} (${normalizedMime}, ${bytes.byteLength} bytes).`,
            },
          ],
          details,
        };
      }

      if (!isTextualMime(mime) || looksBinary(bytes)) {
        throw new Error(
          `Unsupported binary content type (${mime || "application/octet-stream"}) at ${finalUrl}`,
        );
      }

      const rawText = decodeTextBytes(bytes, rawContentType);
      const isHtml = mime === "text/html" || mime === "application/xhtml+xml";
      const title = isHtml ? extractHtmlTitle(rawText) : undefined;
      let rendered = rawText;
      if (isHtml) {
        if (format === "markdown") {
          rendered = htmlToMarkdown(rawText, finalUrl);
        } else if (format === "text") {
          rendered = htmlToText(rawText);
        }
      } else {
        rendered = rawText.replace(/\r\n/gu, "\n").trim();
      }

      const totalChars = rendered.length;
      const truncated = totalChars > maxChars;
      const sliced = truncated ? sliceSurrogateSafe(rendered, maxChars) : rendered;
      const body = truncated
        ? `${sliced.trimEnd()}\n\n[Content truncated: showing ${sliced.length} of ${totalChars} characters]`
        : rendered;
      const headerLines = [title ? `# ${title}` : undefined, `Source: ${finalUrl}`].filter(Boolean);
      const fullText = body
        ? `${headerLines.join("\n")}\n\n${body}`
        : `${headerLines.join("\n")}\n\n(No readable text content extracted.)`;

      return {
        content: [{ type: "text", text: fullText }],
        details: {
          kind: "web_fetch",
          url: input.url,
          finalUrl,
          status: response.status,
          contentType: mime || "text/plain",
          format,
          truncated,
          bytes: bytes.byteLength,
          ...(title ? { title } : {}),
        },
      };
    },
  };
}

export class WebFetchService extends Context.Service<WebFetchService, WebFetchEngine>()(
  "eta/core/service/webfetch/WebFetchService",
) {
  static readonly layer = Layer.effect(
    WebFetchService,
    Effect.map(CoreEnvironmentService, (environment) =>
      WebFetchService.of(
        createWebFetchEngine({
          fallbackUserAgent: environment.userAgent,
        }),
      ),
    ),
  );
}
