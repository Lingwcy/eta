import { useState } from "react";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { X, ImageIcon, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ImageAttachment, ImageSource } from "@eta/core/images/types";
import { renderMessage, type Message } from "@/i18n/messages";
import { ImageLightbox, type LightboxImageItem } from "@/components/chat/image-lightbox";

export interface AttachmentItem {
  id: string;
  name: string;
  image?: ImageAttachment;
  source?: ImageSource;
  error?: Message;
}

export function ImageAttachments({
  items,
  disabled,
  onRemove,
}: {
  items: readonly AttachmentItem[];
  disabled: boolean;
  onRemove: (id: string) => void;
}) {
  useTranslation();
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const lightboxImages: LightboxImageItem[] = [];
  const lightboxIndexById = new Map<string, number>();
  for (const item of items) {
    if (!item.image) continue;
    lightboxIndexById.set(item.id, lightboxImages.length);
    lightboxImages.push({
      src: `data:${item.image.mimeType};base64,${item.image.data}`,
      alt: item.name,
      title: item.name,
      mimeType: item.image.mimeType,
    });
  }
  return (
    <>
      <ul className="flex flex-wrap gap-2" aria-label={t("chat:imageAttachments.imageAttachments")}>
        {items.map((item) => (
          <li
            key={item.id}
            className="relative size-16 overflow-hidden rounded-[12px] border border-border bg-surface-soft"
            title={renderMessage(item.error) ?? item.name}
          >
            {item.image ? (
              <button
                type="button"
                onClick={() => setPreviewIndex(lightboxIndexById.get(item.id) ?? 0)}
                aria-label={t("chat:imageLightbox.previewImage", { label: item.name })}
                className="block size-full cursor-zoom-in p-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400"
              >
                <img
                  src={`data:${item.image.mimeType};base64,${item.image.data}`}
                  alt={item.name}
                  className="size-full object-cover"
                />
              </button>
            ) : (
              <div
                className="flex size-full items-center justify-center"
                aria-label={renderMessage(item.error) ?? t("chat:imageAttachments.processingImage")}
              >
                {item.error ? (
                  <ImageIcon size={20} className="text-danger-text-500" />
                ) : (
                  <LoaderCircle size={18} className="text-muted" />
                )}
              </div>
            )}
            <div className="absolute top-1 right-1 z-10 rounded-full bg-surface/90">
              <Button
                variant="ghost-muted"
                size="icon-tiny"
                disabled={disabled}
                onClick={() => onRemove(item.id)}
                aria-label={t("chat:imageAttachments.remove", { name: item.name })}
              >
                <X size={13} />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {lightboxImages.length > 0 && (
        <ImageLightbox
          images={lightboxImages}
          index={previewIndex}
          onIndexChange={setPreviewIndex}
        />
      )}
    </>
  );
}
