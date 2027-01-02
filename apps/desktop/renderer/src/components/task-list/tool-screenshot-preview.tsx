import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Maximize2 } from "lucide-react";
import type { SnapshotTool } from "@eta/core/agent/protocol";
import { t } from "@/i18n";
import { ImageLightbox, type LightboxImageItem } from "@/components/chat/image-lightbox";

export interface ToolScreenshotImage {
  readonly data: string;
  readonly mimeType: string;
}

/** Extract screenshots that should be surfaced inline at the top of a computer-use tool row. */
export function computerScreenshotImages(tool: SnapshotTool): ToolScreenshotImage[] {
  const images = (tool.result?.content ?? []).flatMap((part) =>
    part.type === "image" ? [{ data: part.data, mimeType: part.mimeType }] : [],
  );
  if (!images.length) return [];
  if (tool.toolName === "computer") return images;
  if (tool.toolName !== "codemode") return [];
  const details = tool.result?.details;
  if (
    details &&
    typeof details === "object" &&
    "computerImages" in details &&
    Array.isArray(details.computerImages) &&
    details.computerImages.length > 0
  ) {
    return images;
  }
  return [];
}

/** Renders recorded computer-use screenshots directly under the tool header with click-to-preview. */
export function ToolScreenshotPreview({
  tool,
  images,
}: {
  tool: SnapshotTool;
  images: readonly ToolScreenshotImage[];
}) {
  useTranslation();
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const alt = t("chat:toolDetails.imageResult", { toolName: tool.toolName });
  const heading = tool.description ?? tool.toolName;
  const lightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      images.map((image) => ({
        src: `data:${image.mimeType};base64,${image.data}`,
        alt,
        title: heading,
        mimeType: image.mimeType,
      })),
    [images, alt, heading],
  );

  return (
    <>
      <div className="mt-1.5 mb-1 flex flex-wrap gap-2 pl-[22px]" data-computer-screenshots>
        {images.map((image, index) => (
          <button
            key={index}
            type="button"
            onClick={() => setPreviewIndex(index)}
            aria-label={t("chat:toolScreenshot.preview")}
            className="group relative block max-w-full cursor-zoom-in overflow-hidden rounded-[10px] bg-contrast/[0.03] p-0 text-left ring-1 ring-contrast/[0.08] outline-none transition-shadow duration-(--eta-duration-fast) hover:shadow-popup focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface motion-reduce:transition-none"
          >
            <img
              src={`data:${image.mimeType};base64,${image.data}`}
              alt={alt}
              className="block max-h-[260px] w-auto max-w-[min(100%,460px)] object-contain"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-black/55 text-white opacity-0 ring-1 ring-white/15 backdrop-blur-md transition-opacity duration-(--eta-duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none"
            >
              <Maximize2 size={11.5} />
            </span>
          </button>
        ))}
      </div>
      <ImageLightbox
        images={lightboxItems}
        index={previewIndex}
        heading={heading}
        closeLabel={t("chat:toolScreenshot.close")}
        onIndexChange={setPreviewIndex}
      />
    </>
  );
}
