import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./button";
import { ScrollArea } from "./scroll-area";

export function Sheet({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
}) {
  useTranslation();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-30 bg-black/15 transition-opacity duration-(--eta-duration-panel) ease-(--eta-ease-out) data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)" />
        <Dialog.Popup className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col overflow-clip bg-raised/95 ring-1 ring-contrast/[0.08] shadow-2xl backdrop-blur-xl outline-none transition-[translate,opacity] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-safe:data-starting-style:translate-x-full data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:translate-x-full data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)">
          <div className="flex shrink-0 items-center justify-between border-b border-contrast/[0.06] px-4 py-3">
            <Dialog.Title className="text-sm font-semibold text-heading">{title}</Dialog.Title>
            <Dialog.Close
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={t("common:sheet.closeSettings")}
                />
              }
            >
              <X size={14.5} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <ScrollArea gutter="overlay" className="min-h-0 flex-1">
            <div className="p-4">{children}</div>
          </ScrollArea>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
