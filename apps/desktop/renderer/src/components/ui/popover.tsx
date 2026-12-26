import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;

export function PopoverContent({
  variant = "default",
  size = "default",
  side = "top",
  ...props
}: Omit<ComponentProps<typeof BasePopover.Popup>, "className"> & {
  variant?: "default" | "menu";
  size?: "default" | "wide";
  side?: "top" | "bottom" | "inline-end";
}) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner side={side} align="start" sideOffset={8} className="z-50">
        <BasePopover.Popup
          className={cn(
            "flex max-h-[min(420px,var(--available-height))] max-w-[calc(100vw-32px)] origin-(--transform-origin) flex-col overflow-hidden border outline-none transition-[opacity,scale,translate] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:translate-y-1 motion-safe:data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)",
            variant === "menu"
              ? "rounded-[10px] border-contrast/12 bg-raised/95 p-1 text-xs font-normal text-heading shadow-popup backdrop-blur-xl"
              : "rounded-2xl border-contrast/10 bg-raised shadow-popup",
            size === "wide" ? "w-80" : variant === "menu" ? "w-56" : "w-[300px]",
          )}
          {...props}
        />
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}
