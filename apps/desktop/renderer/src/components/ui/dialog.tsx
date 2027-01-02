import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";

export const Dialog = BaseDialog.Root;
export const DialogTrigger = BaseDialog.Trigger;
export const DialogClose = BaseDialog.Close;
export const DialogTitle = BaseDialog.Title;

export function DialogHeader({
  icon,
  title,
  closeLabel,
  disabled,
  onClose,
}: {
  icon?: ReactNode;
  title: ReactNode;
  closeLabel: string;
  disabled?: boolean;
  onClose?: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        {icon}
        <BaseDialog.Title className="min-w-0 truncate text-sm font-semibold text-heading">
          {title}
        </BaseDialog.Title>
      </div>
      {onClose ? (
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={closeLabel}
          disabled={disabled}
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </Button>
      ) : (
        <BaseDialog.Close
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={closeLabel}
              disabled={disabled}
            />
          }
        >
          <X size={15} aria-hidden="true" />
        </BaseDialog.Close>
      )}
    </div>
  );
}

export function DialogFooter({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-contrast/[0.06] pt-3">
      {children}
    </div>
  );
}

export function DialogContent({
  className,
  variant = "default",
  ...props
}: Omit<ComponentProps<typeof BaseDialog.Popup>, "className"> & {
  className?: string;
  variant?: "default" | "form" | "dense-form" | "compact-form" | "media";
}) {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="fixed inset-0 z-30 overflow-hidden overscroll-contain bg-black/20 transition-opacity duration-(--eta-duration-normal) ease-(--eta-ease-out) data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) data-ending-style:opacity-0 dark:bg-black/50 motion-reduce:duration-(--eta-duration-fast)" />
      <BaseDialog.Popup
        className={cn(
          "fixed top-[10dvh] left-1/2 z-40 flex max-h-[80dvh] w-[calc(100vw-32px)] max-w-[560px] -translate-x-1/2 flex-col overflow-clip overscroll-contain rounded-[14px] bg-raised/94 shadow-2xl ring-1 ring-contrast/[0.08] backdrop-blur-xl outline-none transition-[opacity,scale] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-safe:data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)",
          className,
          variant === "form" && "top-1/2 max-w-[600px] -translate-y-1/2 bg-raised p-5",
          variant === "dense-form" &&
            "top-1/2 max-w-[480px] -translate-y-1/2 rounded-xl bg-raised p-4 shadow-popup",
          variant === "compact-form" &&
            "top-1/2 max-w-[420px] -translate-y-1/2 overflow-y-auto rounded-xl bg-raised p-4 shadow-popup",
          variant === "media" &&
            "top-1/2 max-h-[90dvh] w-auto max-w-[min(92vw,1120px)] -translate-y-1/2 rounded-[16px] bg-raised/94 p-2.5 ring-1 ring-contrast/[0.1] shadow-2xl backdrop-blur-xl",
        )}
        {...props}
      />
    </BaseDialog.Portal>
  );
}
