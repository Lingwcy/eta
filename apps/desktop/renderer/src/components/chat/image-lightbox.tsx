import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronLeft, ChevronRight, Copy, Download, X, ZoomIn, ZoomOut } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  LIGHTBOX_ZOOM_STEPS,
  copyImageToClipboard,
  downloadLightboxImage,
  formatZoomPercent,
  stepLightboxIndex,
  stepLightboxZoom,
  type LightboxImageItem,
} from "./image-lightbox-state";

export type { LightboxImageItem };

export interface ImageLightboxProps {
  readonly images: readonly LightboxImageItem[];
  readonly index: number | null;
  readonly heading?: string;
  readonly closeLabel?: string;
  readonly onIndexChange: (index: number | null) => void;
}

const MIN_ZOOM = LIGHTBOX_ZOOM_STEPS[0];
const MAX_ZOOM = LIGHTBOX_ZOOM_STEPS[LIGHTBOX_ZOOM_STEPS.length - 1];

/** Full-size image preview dialog with zoom, gallery navigation, copy, and download controls. */
export function ImageLightbox({
  images,
  index,
  heading,
  closeLabel,
  onIndexChange,
}: ImageLightboxProps) {
  useTranslation();
  const safeIndex =
    index !== null && Number.isFinite(index) && images.length > 0
      ? Math.max(0, Math.min(images.length - 1, Math.trunc(index)))
      : null;
  const current = safeIndex === null ? undefined : images[safeIndex];
  const open = current !== undefined;
  const [zoom, setZoom] = useState(1);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const copyTokenRef = useRef(0);
  const [stageElement, setStageElement] = useState<HTMLDivElement | null>(null);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== undefined) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    copyTokenRef.current += 1;
    setZoom(1);
    setCopied(false);
    clearCopyTimer();
  }, [safeIndex, open, clearCopyTimer]);

  useEffect(
    () => () => {
      copyTokenRef.current += 1;
      clearCopyTimer();
    },
    [clearCopyTimer],
  );

  const stepImage = useCallback(
    (delta: -1 | 1) => {
      if (safeIndex === null || images.length < 2) return;
      onIndexChange(stepLightboxIndex(safeIndex, images.length, delta));
    },
    [safeIndex, images.length, onIndexChange],
  );

  const adjustZoom = useCallback((delta: -1 | 1) => {
    setZoom((value) => stepLightboxZoom(value, delta));
  }, []);

  const resetZoom = useCallback(() => {
    setZoom(1);
  }, []);

  const toggleZoom = useCallback(() => {
    setZoom((value) => (value > 1 ? 1 : 2));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.isComposing) return;
      const bare = !event.metaKey && !event.ctrlKey && !event.shiftKey;
      if (bare && images.length > 1 && event.key === "ArrowLeft") {
        event.preventDefault();
        stepImage(-1);
        return;
      }
      if (bare && images.length > 1 && event.key === "ArrowRight") {
        event.preventDefault();
        stepImage(1);
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        adjustZoom(1);
        return;
      }
      if (event.key === "-") {
        event.preventDefault();
        adjustZoom(-1);
        return;
      }
      if (event.key === "0") {
        event.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, images.length, stepImage, adjustZoom, resetZoom]);

  useEffect(() => {
    if (!open || !stageElement) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (event.deltaY < 0) adjustZoom(1);
      else if (event.deltaY > 0) adjustZoom(-1);
    };
    stageElement.addEventListener("wheel", onWheel, { passive: false });
    return () => stageElement.removeEventListener("wheel", onWheel);
  }, [open, stageElement, adjustZoom]);

  const handleCopy = useCallback(async () => {
    if (!current) return;
    const token = ++copyTokenRef.current;
    const ok = await copyImageToClipboard(current);
    if (!ok || copyTokenRef.current !== token) return;
    setCopied(true);
    clearCopyTimer();
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = undefined;
      if (copyTokenRef.current === token) setCopied(false);
    }, 1500);
  }, [current, clearCopyTimer]);

  const handleDownload = useCallback(() => {
    if (!current || safeIndex === null) return;
    downloadLightboxImage(current, safeIndex);
  }, [current, safeIndex]);

  const resolvedTitle = heading ?? current?.title ?? current?.alt ?? "";
  const resolvedCloseLabel = closeLabel ?? t("chat:imageLightbox.close");
  const canCopy =
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem === "function";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onIndexChange(null);
      }}
    >
      {current && safeIndex !== null && (
        <DialogContent variant="media" data-image-lightbox>
          <div className="mb-2 flex items-center justify-between gap-3 px-1">
            <div className="flex min-w-0 items-center gap-2">
              <DialogTitle className="min-w-0 truncate text-xs font-medium text-heading">
                {resolvedTitle}
              </DialogTitle>
              {images.length > 1 && (
                <span
                  data-image-lightbox-count
                  className="shrink-0 rounded-full bg-contrast/[0.06] px-2 py-0.5 text-[11px] font-medium tabular-nums text-subtle"
                >
                  {safeIndex + 1} / {images.length}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {images.length > 1 && (
                <div className="flex items-center rounded-full bg-contrast/[0.05] p-0.5">
                  <Button
                    variant="ghost-muted"
                    size="icon-tiny"
                    aria-label={t("chat:imageLightbox.previous")}
                    title={t("chat:imageLightbox.previous")}
                    onClick={() => stepImage(-1)}
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost-muted"
                    size="icon-tiny"
                    aria-label={t("chat:imageLightbox.next")}
                    title={t("chat:imageLightbox.next")}
                    onClick={() => stepImage(1)}
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </Button>
                </div>
              )}
              <div className="flex items-center rounded-full bg-contrast/[0.05] p-0.5">
                <Button
                  variant="ghost-muted"
                  size="icon-tiny"
                  disabled={zoom <= MIN_ZOOM}
                  aria-label={t("chat:imageLightbox.zoomOut")}
                  title={t("chat:imageLightbox.zoomOut")}
                  onClick={() => adjustZoom(-1)}
                >
                  <ZoomOut size={13.5} aria-hidden="true" />
                </Button>
                <button
                  type="button"
                  aria-label={t("chat:imageLightbox.resetZoom")}
                  title={t("chat:imageLightbox.resetZoom")}
                  onClick={resetZoom}
                  className="inline-flex h-6 cursor-pointer items-center justify-center rounded-full px-1.5 text-[11px] font-medium tabular-nums text-subtle outline-none transition-colors hover:bg-contrast/[0.06] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
                >
                  <span data-image-lightbox-zoom>{formatZoomPercent(zoom)}</span>
                </button>
                <Button
                  variant="ghost-muted"
                  size="icon-tiny"
                  disabled={zoom >= MAX_ZOOM}
                  aria-label={t("chat:imageLightbox.zoomIn")}
                  title={t("chat:imageLightbox.zoomIn")}
                  onClick={() => adjustZoom(1)}
                >
                  <ZoomIn size={13.5} aria-hidden="true" />
                </Button>
              </div>
              <div className="flex items-center gap-0.5">
                {canCopy && (
                  <Button
                    variant="ghost-muted"
                    size="icon-tiny"
                    aria-label={
                      copied ? t("chat:imageLightbox.copied") : t("chat:imageLightbox.copy")
                    }
                    title={copied ? t("chat:imageLightbox.copied") : t("chat:imageLightbox.copy")}
                    onClick={() => void handleCopy()}
                  >
                    {copied ? (
                      <Check size={14} className="text-success-text-600" aria-hidden="true" />
                    ) : (
                      <Copy size={14} aria-hidden="true" />
                    )}
                  </Button>
                )}
                <Button
                  variant="ghost-muted"
                  size="icon-tiny"
                  aria-label={t("chat:imageLightbox.download")}
                  title={t("chat:imageLightbox.download")}
                  onClick={handleDownload}
                >
                  <Download size={14} aria-hidden="true" />
                </Button>
                <DialogClose
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-tiny"
                      aria-label={resolvedCloseLabel}
                      title={resolvedCloseLabel}
                    />
                  }
                >
                  <X size={14} aria-hidden="true" />
                </DialogClose>
              </div>
            </div>
          </div>
          <div
            ref={setStageElement}
            data-image-lightbox-stage
            className="flex max-h-[calc(90dvh-68px)] max-w-[calc(92vw-24px)] items-center justify-center overflow-auto overscroll-contain rounded-[10px] bg-contrast/[0.03] ring-1 ring-contrast/[0.06]"
          >
            <img
              src={current.src}
              alt={current.alt}
              draggable={false}
              onDoubleClick={toggleZoom}
              style={
                zoom > 1
                  ? { width: `${Math.round(zoom * 100)}%`, maxWidth: "none", maxHeight: "none" }
                  : undefined
              }
              className={cn(
                "block select-none",
                zoom > 1
                  ? "h-auto cursor-zoom-out"
                  : "max-h-[calc(90dvh-68px)] w-auto max-w-[calc(92vw-24px)] cursor-zoom-in object-contain",
              )}
            />
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
