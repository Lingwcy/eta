import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useState, type ReactNode } from "react";
import { ExternalLink, FileCode2, Globe, Maximize2 } from "lucide-react";
import type { SnapshotTool } from "@eta/core/agent/protocol";
import { ImageLightbox, type LightboxImageItem } from "@/components/chat/image-lightbox";
import type {
  WebFetchToolDetails,
  WebSearchResultItem,
  WebSearchToolDetails,
} from "@eta/core/shared/web-search";
import { cn } from "@/lib/utils";
import { WebSearchProviderIcon } from "./web-search-provider-icon";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseWebSearchDetails(raw: unknown): WebSearchToolDetails | undefined {
  if (!isRecord(raw) || raw.kind !== "web_search") return undefined;
  if (
    typeof raw.provider !== "string" ||
    typeof raw.providerName !== "string" ||
    typeof raw.query !== "string" ||
    !Array.isArray(raw.results)
  ) {
    return undefined;
  }
  const results: WebSearchResultItem[] = [];
  for (const item of raw.results) {
    if (!isRecord(item) || typeof item.url !== "string" || typeof item.title !== "string") continue;
    if (!/^https?:\/\//iu.test(item.url)) continue;
    results.push({
      url: item.url,
      title: item.title,
      domain: typeof item.domain === "string" ? item.domain : item.url,
      ...(typeof item.snippet === "string" ? { snippet: item.snippet } : {}),
      ...(typeof item.publishedAt === "string" ? { publishedAt: item.publishedAt } : {}),
    });
  }
  return {
    kind: "web_search",
    provider: raw.provider as WebSearchToolDetails["provider"],
    providerName: raw.providerName,
    ...(typeof raw.model === "string" && raw.model.trim() ? { model: raw.model } : {}),
    query: raw.query,
    cached: raw.cached === true,
    resultCount: typeof raw.resultCount === "number" ? raw.resultCount : results.length,
    results,
  };
}

function parseWebFetchDetails(raw: unknown): WebFetchToolDetails | undefined {
  if (!isRecord(raw) || raw.kind !== "web_fetch") return undefined;
  if (typeof raw.finalUrl !== "string" || !/^https?:\/\//iu.test(raw.finalUrl)) return undefined;
  return {
    kind: "web_fetch",
    url: typeof raw.url === "string" ? raw.url : raw.finalUrl,
    finalUrl: raw.finalUrl,
    status: typeof raw.status === "number" ? raw.status : 200,
    contentType: typeof raw.contentType === "string" ? raw.contentType : "text/plain",
    format: raw.format === "text" || raw.format === "html" ? raw.format : "markdown",
    truncated: raw.truncated === true,
    bytes: typeof raw.bytes === "number" ? raw.bytes : 0,
    ...(typeof raw.title === "string" ? { title: raw.title } : {}),
  };
}

function openExternalSafely(url: string) {
  if (!/^https?:\/\//iu.test(url)) return;
  void window.eta?.openExternalUrl?.(url).catch(() => {});
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ToolBranch({ children, continued = false }: { children: ReactNode; continued?: boolean }) {
  return (
    <li className="relative min-w-0 py-1 pl-4">
      <span
        className="pointer-events-none absolute inset-y-0 left-0 w-3 text-(--task-guide)"
        aria-hidden="true"
      >
        <svg
          className="absolute top-0 left-0"
          width="12"
          height="15"
          viewBox="0 0 12 15"
          fill="none"
        >
          <path d="M0.5 0V8Q0.5 14 6.5 14H11.5" stroke="currentColor" />
        </svg>
        {continued && <span className="absolute top-2 bottom-0 left-0 w-px bg-current" />}
      </span>
      {children}
    </li>
  );
}

export function ToolDetails({
  tool,
  hideImages = false,
}: {
  tool: SnapshotTool;
  hideImages?: boolean;
}) {
  useTranslation();
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const webSearchDetails = !tool.isError ? parseWebSearchDetails(tool.result?.details) : undefined;
  const webFetchDetails = !tool.isError ? parseWebFetchDetails(tool.result?.details) : undefined;
  const resource = typeof tool.args.path === "string" ? tool.args.path : undefined;
  const output = tool.result?.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  const images = hideImages
    ? []
    : (tool.result?.content.filter((part) => part.type === "image") ?? []);
  const imageAlt = t("chat:toolDetails.imageResult", { toolName: tool.toolName });
  const imageHeading = resource ?? tool.description ?? tool.toolName;
  const lightboxImages: LightboxImageItem[] = images.map((image) => ({
    src: `data:${image.mimeType};base64,${image.data}`,
    alt: imageAlt,
    title: imageHeading,
    mimeType: image.mimeType,
  }));

  if (webSearchDetails) {
    return (
      <ul className="mt-0.5 ml-[15px] flex min-w-0 list-none flex-col p-0">
        <ToolBranch continued={webSearchDetails.results.length > 0}>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span
              className="inline-flex items-center gap-1 rounded-md bg-(--task-chip-bg) px-1.5 py-0.5 text-[11px]/[15px] font-medium text-(--task-primary)"
              title={
                webSearchDetails.model
                  ? `${webSearchDetails.providerName} · ${webSearchDetails.model}`
                  : webSearchDetails.providerName
              }
            >
              <WebSearchProviderIcon provider={webSearchDetails.provider} size={13} />
              <span>{webSearchDetails.providerName}</span>
              {webSearchDetails.model && (
                <span className="font-normal text-subtle">· {webSearchDetails.model}</span>
              )}
            </span>
            <span className="min-w-0 truncate text-strong">{webSearchDetails.query}</span>
            <span className="text-[11px] tabular-nums text-subtle">
              {t("chat:toolDetails.webSearchCount", { count: webSearchDetails.resultCount })}
              {webSearchDetails.cached ? ` · ${t("chat:toolDetails.webSearchCached")}` : ""}
            </span>
          </div>
        </ToolBranch>
        {webSearchDetails.results.length > 0 ? (
          <ToolBranch>
            <ul className="flex flex-col gap-1.5">
              {webSearchDetails.results.map((item) => (
                <li
                  key={item.url}
                  className="rounded-lg bg-(--task-chip-bg)/55 px-2.5 py-1.5 text-xs transition-colors duration-(--eta-duration-fast) hover:bg-(--task-chip-bg)/85"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openExternalSafely(item.url)}
                      className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left font-medium text-heading outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus-ring-400"
                      title={item.url}
                    >
                      <span className="truncate">{item.title}</span>
                      <ExternalLink size={11} className="shrink-0 text-subtle" aria-hidden="true" />
                    </button>
                    <span className="shrink-0 text-[11px] tabular-nums text-subtle">
                      {item.publishedAt ? `${item.domain} · ${item.publishedAt}` : item.domain}
                    </span>
                  </div>
                  {item.snippet && (
                    <p className="mt-0.5 line-clamp-2 text-[11px]/4 text-subtle">{item.snippet}</p>
                  )}
                </li>
              ))}
            </ul>
          </ToolBranch>
        ) : (
          <ToolBranch>
            <span className="text-xs text-subtle">{t("chat:toolDetails.webSearchNoResults")}</span>
          </ToolBranch>
        )}
      </ul>
    );
  }

  const hasOutput = Boolean(output || images.length);
  return (
    <ul className="mt-0.5 ml-[15px] flex min-w-0 list-none flex-col p-0">
      <ToolBranch continued={hasOutput}>
        {webFetchDetails ? (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => openExternalSafely(webFetchDetails.finalUrl)}
              title={webFetchDetails.finalUrl}
              className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md bg-(--task-chip-bg) px-1.5 py-0.5 text-[11px]/[15px] font-medium text-(--task-primary) outline-none transition-colors duration-(--eta-duration-fast) hover:bg-(--task-chip-hover) hover:underline focus-visible:ring-2 focus-visible:ring-focus-ring-400"
            >
              <Globe size={12} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{webFetchDetails.title ?? webFetchDetails.finalUrl}</span>
              <ExternalLink size={11} className="shrink-0" aria-hidden="true" />
            </button>
            <span className="text-[11px] tabular-nums text-subtle">
              HTTP {webFetchDetails.status} · {webFetchDetails.contentType} ·{" "}
              {formatBytes(webFetchDetails.bytes)}
              {webFetchDetails.truncated ? ` · ${t("chat:toolDetails.webFetchTruncated")}` : ""}
            </span>
          </div>
        ) : resource ? (
          <div className="flex min-w-0 items-center gap-1.5 text-[11px]/4 font-medium text-muted">
            <span>{t("chat:toolDetails.file")}</span>
            <span
              className="inline-flex min-w-0 items-center gap-1 rounded-md bg-(--task-chip-bg) px-1.5 py-0.5 text-(--task-primary)"
              title={resource}
            >
              <FileCode2 size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate text-[11px]/[15px] font-medium">{resource}</span>
            </span>
          </div>
        ) : (
          <span className="block text-[11px]/4 font-medium text-muted">
            {t("chat:toolDetails.arguments")}
          </span>
        )}
        {!webFetchDetails && (
          <pre className="mt-1 rounded-lg bg-(--task-chip-bg)/60 px-2.5 py-2 font-mono text-[11.5px]/4.5 whitespace-pre-wrap break-words text-heading">
            {tool.toolName === "codemode" && typeof tool.args.code === "string"
              ? tool.args.code
              : JSON.stringify(tool.args, null, 2)}
          </pre>
        )}
      </ToolBranch>
      {hasOutput && (
        <ToolBranch>
          {output && (
            <pre
              className={cn(
                "rounded-lg px-2.5 py-2 font-mono text-[11.5px]/4.5 whitespace-pre-wrap break-words",
                tool.isError
                  ? "bg-danger-tint-50/75 text-danger-text-600"
                  : "bg-(--task-chip-bg)/60 text-heading",
              )}
            >
              {output}
            </pre>
          )}
          {images.map((image, index) => (
            <button
              key={index}
              type="button"
              onClick={() => setPreviewIndex(index)}
              aria-label={t("chat:imageLightbox.previewImage", { label: imageAlt })}
              className="group relative mt-2 block max-w-full cursor-zoom-in overflow-hidden rounded-[10px] bg-contrast/[0.03] p-0 text-left ring-1 ring-contrast/[0.08] outline-none transition-shadow duration-(--eta-duration-fast) hover:shadow-popup focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface motion-reduce:transition-none"
            >
              <img
                src={`data:${image.mimeType};base64,${image.data}`}
                alt={imageAlt}
                className="block max-h-64 max-w-full object-contain"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-black/55 text-white opacity-0 ring-1 ring-white/15 backdrop-blur-md transition-opacity duration-(--eta-duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none"
              >
                <Maximize2 size={11.5} />
              </span>
            </button>
          ))}
          {lightboxImages.length > 0 && (
            <ImageLightbox
              images={lightboxImages}
              index={previewIndex}
              heading={imageHeading}
              onIndexChange={setPreviewIndex}
            />
          )}
        </ToolBranch>
      )}
    </ul>
  );
}
