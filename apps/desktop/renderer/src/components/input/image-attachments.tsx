import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { X, ImageIcon, LoaderCircle } from "lucide-react";
import type { ImageAttachment, ImageSource } from "@eta/core/images/types";
import { renderMessage, type Message } from "@/i18n/messages";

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
  return (
    <ul className="flex flex-wrap gap-2" aria-label={t("chat:imageAttachments.imageAttachments")}>
      {items.map((item) => (
        <li
          key={item.id}
          className="group/thumb relative size-16 overflow-hidden rounded-xl bg-contrast/[0.04] ring-1 ring-inset ring-contrast/[0.08]"
          title={renderMessage(item.error) ?? item.name}
        >
          {item.image ? (
            <img
              src={`data:${item.image.mimeType};base64,${item.image.data}`}
              alt={item.name}
              className="size-full object-cover"
            />
          ) : (
            <div
              className="flex size-full items-center justify-center"
              aria-label={renderMessage(item.error) ?? t("chat:imageAttachments.processingImage")}
            >
              {item.error ? (
                <ImageIcon size={20} className="text-danger-text-500" />
              ) : (
                <LoaderCircle size={18} className="text-muted motion-safe:animate-spin" />
              )}
            </div>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => onRemove(item.id)}
            aria-label={t("chat:imageAttachments.remove", { name: item.name })}
            className="absolute top-1 right-1 flex size-5 cursor-pointer items-center justify-center rounded-full bg-raised/88 text-subtle opacity-80 ring-1 ring-contrast/[0.1] shadow-xs backdrop-blur-md outline-none transition-[opacity,background-color,color] duration-(--eta-duration-fast) hover:bg-raised hover:text-heading group-hover/thumb:opacity-100 group-focus-within/thumb:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X size={11} strokeWidth={2.2} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
