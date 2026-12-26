import { ContextMenu as BaseMenu } from "@base-ui/react/context-menu";
import type { ComponentProps, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { withRippleHandlers } from "./ripple";

export const ContextMenu = BaseMenu.Root;
export const ContextMenuTrigger = BaseMenu.Trigger;
export const ContextMenuSubmenu = BaseMenu.SubmenuRoot;

const popupWidthStyles = {
  default: "w-40",
  auto: "min-w-44 w-max max-w-64",
} as const;

export const menuPopupStyle =
  "max-h-[var(--available-height)] origin-(--transform-origin) overflow-y-auto rounded-[10px] border border-contrast/12 bg-raised/95 p-1 text-xs font-normal text-heading shadow-popup outline-none backdrop-blur-xl select-none transition-[opacity,scale] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)";

const itemStyle =
  "relative flex h-[26px] cursor-default items-center gap-1.5 rounded-[5px] px-2 outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) data-highlighted:bg-menu-selected data-highlighted:text-white data-disabled:opacity-35 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.7]";

export function ContextMenuContent({
  children,
  submenu = false,
  size = "default",
}: {
  children: ReactNode;
  submenu?: boolean;
  size?: keyof typeof popupWidthStyles;
}) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        side={submenu ? "inline-end" : "bottom"}
        align="start"
        // Submenus anchor to the inset row, so include the popup's padding and border.
        sideOffset={submenu ? 12 : 4}
        alignOffset={submenu ? -5 : 0}
        collisionPadding={8}
        collisionAvoidance={
          submenu ? { side: "flip", align: "shift", fallbackAxisSide: "none" } : undefined
        }
        className="z-50"
      >
        <BaseMenu.Popup className={`${menuPopupStyle} ${popupWidthStyles[size]}`}>
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}
export function ContextMenuItem({
  destructive = false,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: ComponentProps<typeof BaseMenu.Item> & { destructive?: boolean }) {
  const rippleHandlers = withRippleHandlers("subtle", {
    onPointerDown,
    onPointerUp,
    onPointerLeave,
    onPointerCancel,
    onKeyDown,
    onKeyUp,
    onBlur,
  });
  return (
    <BaseMenu.Item
      {...props}
      {...rippleHandlers}
      className={`${itemStyle} ${destructive ? "text-danger-text-600" : "text-heading"}`}
    />
  );
}
export function ContextMenuSubmenuTrigger({
  children,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: ComponentProps<typeof BaseMenu.SubmenuTrigger>) {
  const rippleHandlers = withRippleHandlers("subtle", {
    onPointerDown,
    onPointerUp,
    onPointerLeave,
    onPointerCancel,
    onKeyDown,
    onKeyUp,
    onBlur,
  });
  return (
    <BaseMenu.SubmenuTrigger {...props} {...rippleHandlers} className={`${itemStyle} text-heading`}>
      {children}
      <ChevronRight size={14} className="ml-auto" />
    </BaseMenu.SubmenuTrigger>
  );
}
export function ContextMenuSeparator() {
  return <BaseMenu.Separator className="mx-1.5 my-1 h-px bg-contrast/10" />;
}
