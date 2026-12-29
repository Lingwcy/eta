import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { menuSeparatorStyle } from "./menu-styles";

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;

const popoverWidthStyles = {
  auto: "w-max max-w-[calc(100vw-32px)]",
  compact: "w-44",
  default: "w-[300px]",
  medium: "w-64",
  wide: "w-80",
} as const;

const menuPopoverWidthStyles = {
  auto: "min-w-40 w-max max-w-[calc(100vw-32px)]",
  compact: "w-44",
  default: "w-56",
  medium: "w-64",
  wide: "w-80",
} as const;

export function PopoverContent({
  variant = "default",
  size = "default",
  side = "top",
  align = "start",
  sideOffset = 8,
  ...props
}: Omit<ComponentProps<typeof BasePopover.Popup>, "className"> & {
  variant?: "default" | "menu" | "panel";
  size?: keyof typeof popoverWidthStyles;
  side?: "top" | "bottom" | "inline-end";
  align?: "start" | "center" | "end";
  sideOffset?: number;
}) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={8}
        className="z-50"
      >
        <BasePopover.Popup
          className={cn(
            "flex max-h-[min(420px,var(--available-height))] max-w-[calc(100vw-32px)] origin-(--transform-origin) flex-col overflow-hidden border outline-none transition-[opacity,scale,translate] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:translate-y-1 motion-safe:data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)",
            variant === "menu"
              ? "rounded-[10px] border-contrast/12 bg-raised/95 p-1 text-xs font-normal text-heading shadow-popup backdrop-blur-xl"
              : variant === "panel"
                ? "rounded-[10px] border-contrast/12 bg-raised/95 p-2 text-xs font-normal text-heading shadow-popup backdrop-blur-xl"
                : "rounded-2xl border-contrast/10 bg-raised shadow-popup",
            variant === "menu" || variant === "panel"
              ? menuPopoverWidthStyles[size]
              : popoverWidthStyles[size],
          )}
          {...props}
        />
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}

export function PopoverSeparator() {
  return <div className={menuSeparatorStyle} />;
}
