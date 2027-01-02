import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  FileDiff,
  FileText,
  Film,
  Folder,
  ImageIcon,
  LoaderCircle,
  Terminal,
  X,
} from "lucide-react";
import { isVideoMimeType, type ImageAttachment, type ImageSource } from "@eta/core/images/types";
import type {
  ComposerContextItem,
  ComposerContextKind,
} from "../../../../src/shared/composer-context.ts";
import { t } from "@/i18n";
import { renderMessage, type Message } from "@/i18n/messages";
import { cn } from "@/lib/utils";
import { FileTypeIcon } from "@/components/files/file-type-icon";
import { ImageLightbox, type LightboxImageItem } from "@/components/chat/image-lightbox";

export type ComposerAttachmentKind = "image" | "video" | ComposerContextKind;

export interface ComposerAttachmentItem {
  readonly id: string;
  readonly dedupeKey?: string;
  readonly kind: ComposerAttachmentKind;
  readonly status: "loading" | "ready" | "error";
  readonly label: string;
  readonly path?: string;
  readonly rawPath?: string;
  readonly line?: number;
  readonly endLine?: number;
  readonly meta?: string;
  readonly image?: ImageAttachment;
  readonly source?: ImageSource;
  readonly context?: ComposerContextItem;
  readonly error?: Message;
}

function parentDirectoryName(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const cleaned = filePath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  if (parts.length < 2) return undefined;
  return parts.at(-2);
}

function ChipIcon({ item }: { item: ComposerAttachmentItem }) {
  if (item.status === "loading") {
    return (
      <LoaderCircle
        className="size-3.5 shrink-0 text-muted motion-safe:animate-spin"
        aria-hidden="true"
      />
    );
  }
  if (item.status === "error") {
    return <AlertCircle className="size-3.5 shrink-0 text-danger-text-500" aria-hidden="true" />;
  }
  switch (item.kind) {
    case "folder":
      return <Folder className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
    case "diff":
      return <FileDiff className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
    case "terminal":
      return <Terminal className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
    case "pdf":
    case "pasted":
      return <FileText className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
    case "file":
    case "text":
    case "file-ref":
      return <FileTypeIcon name={item.label} size={14} />;
    default:
      return <FileText className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
  }
}

function isOpenableFile(item: ComposerAttachmentItem): boolean {
  return (
    item.status === "ready" &&
    Boolean(item.rawPath ?? item.path) &&
    (item.kind === "file" || item.kind === "text" || item.kind === "file-ref")
  );
}

export function ComposerAttachments({
  items,
  disabled,
  onRemove,
  onOpenFile,
}: {
  items: readonly ComposerAttachmentItem[];
  disabled: boolean;
  onRemove: (id: string) => void;
  onOpenFile?: (request: { path: string; line?: number; endLine?: number }) => void;
}) {
  useTranslation();
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const images = items.filter((item) => item.kind === "image" || item.kind === "video");
  const chips = items.filter((item) => item.kind !== "image" && item.kind !== "video");
  const lightboxImages: LightboxImageItem[] = [];
  const lightboxIndexById = new Map<string, number>();
  for (const item of images) {
    if (!item.image || isVideoMimeType(item.image.mimeType)) continue;
    lightboxIndexById.set(item.id, lightboxImages.length);
    lightboxImages.push({
      src: `data:${item.image.mimeType};base64,${item.image.data}`,
      alt: item.label,
      title: item.label,
      mimeType: item.image.mimeType,
    });
  }

  const labelCounts = new Map<string, number>();
  for (const chip of chips) {
    labelCounts.set(chip.label, (labelCounts.get(chip.label) ?? 0) + 1);
  }

  return (
    <div className="flex flex-col gap-1.5">
      {images.length > 0 && (
        <ul
          className="flex flex-wrap gap-2"
          aria-label={t("chat:imageAttachments.imageAttachments")}
        >
          {images.map((item) => (
            <li
              key={item.id}
              className="group/thumb relative size-14 overflow-hidden rounded-xl bg-contrast/[0.04] ring-1 ring-contrast/[0.08]"
              title={renderMessage(item.error) ?? item.path ?? item.label}
            >
              {item.image ? (
                isVideoMimeType(item.image.mimeType) ? (
                  <>
                    <video
                      src={`data:${item.image.mimeType};base64,${item.image.data}`}
                      muted
                      playsInline
                      preload="metadata"
                      aria-label={item.label}
                      className="size-full object-cover"
                    />
                    <span
                      className="pointer-events-none absolute bottom-1 left-1 inline-flex size-4 items-center justify-center rounded-md bg-black/55 text-white backdrop-blur-md"
                      aria-hidden="true"
                    >
                      <Film size={10} />
                    </span>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPreviewIndex(lightboxIndexById.get(item.id) ?? 0)}
                    aria-label={t("chat:imageLightbox.previewImage", { label: item.label })}
                    className="block size-full cursor-zoom-in p-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400"
                  >
                    <img
                      src={`data:${item.image.mimeType};base64,${item.image.data}`}
                      alt={item.label}
                      className="size-full object-cover"
                    />
                  </button>
                )
              ) : (
                <div
                  className="flex size-full items-center justify-center"
                  aria-label={
                    renderMessage(item.error) ??
                    (item.kind === "video"
                      ? t("chat:imageAttachments.processingVideo")
                      : t("chat:imageAttachments.processingImage"))
                  }
                >
                  {item.error ? (
                    item.kind === "video" ? (
                      <Film size={18} className="text-danger-text-500" aria-hidden="true" />
                    ) : (
                      <ImageIcon size={18} className="text-danger-text-500" aria-hidden="true" />
                    )
                  ) : (
                    <LoaderCircle
                      size={16}
                      className="text-muted motion-safe:animate-spin"
                      aria-hidden="true"
                    />
                  )}
                </div>
              )}
              <button
                type="button"
                disabled={disabled}
                onClick={() => onRemove(item.id)}
                aria-label={t("chat:imageAttachments.remove", { name: item.label })}
                className="absolute top-1 right-1 z-10 inline-flex size-5 cursor-pointer items-center justify-center rounded-full bg-raised/88 text-subtle opacity-80 ring-1 ring-contrast/[0.1] shadow-xs backdrop-blur-md outline-none transition-[opacity,background-color,color] duration-(--eta-duration-fast) hover:bg-raised hover:text-heading group-hover/thumb:opacity-100 group-focus-within/thumb:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
              >
                <X size={11} strokeWidth={2.2} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {lightboxImages.length > 0 && (
        <ImageLightbox
          images={lightboxImages}
          index={previewIndex}
          onIndexChange={setPreviewIndex}
        />
      )}
      {chips.length > 0 && (
        <ul
          className="flex flex-wrap gap-1.5"
          aria-label={t("chat:composerAttachments.attachments")}
        >
          {chips.map((item) => {
            const duplicated = (labelCounts.get(item.label) ?? 0) > 1;
            const disambiguator = duplicated
              ? parentDirectoryName(item.path ?? item.rawPath)
              : undefined;
            const meta = item.meta ?? disambiguator;
            const tooltip =
              renderMessage(item.error) ??
              item.path ??
              item.rawPath ??
              (meta ? `${item.label} · ${meta}` : item.label);
            const openable = Boolean(onOpenFile) && isOpenableFile(item);

            const content = (
              <>
                <ChipIcon item={item} />
                <span className="min-w-0 truncate">{item.label}</span>
                {meta && (
                  <span
                    className={cn(
                      "shrink-0 text-[11px]",
                      item.status === "error" ? "text-danger-text-500" : "text-subtle",
                    )}
                  >
                    {meta}
                  </span>
                )}
              </>
            );

            return (
              <li
                key={item.id}
                title={tooltip}
                className={cn(
                  "inline-flex h-7 max-w-52 items-center gap-1 rounded-lg px-2 text-xs transition-colors duration-(--eta-duration-fast) motion-reduce:transition-none",
                  item.status === "error"
                    ? "bg-danger-tint-50 text-danger-text-600"
                    : "bg-contrast/[0.045] text-heading hover:bg-contrast/[0.08]",
                )}
              >
                {openable ? (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      onOpenFile?.({
                        path: item.rawPath ?? item.path!,
                        ...(item.line ? { line: item.line } : {}),
                        ...(item.endLine ? { endLine: item.endLine } : {}),
                      })
                    }
                    aria-label={t("chat:composerAttachments.openFile", { name: item.label })}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400/70 disabled:cursor-not-allowed"
                  >
                    {content}
                  </button>
                ) : (
                  <span
                    className="flex min-w-0 flex-1 items-center gap-1.5"
                    aria-label={
                      item.status === "loading"
                        ? t("chat:composerAttachments.processingAttachment")
                        : undefined
                    }
                  >
                    {content}
                  </span>
                )}
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onRemove(item.id)}
                  aria-label={t("chat:imageAttachments.remove", { name: item.label })}
                  className="ml-0.5 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-subtle outline-none transition-colors hover:bg-contrast/10 hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400/70 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
