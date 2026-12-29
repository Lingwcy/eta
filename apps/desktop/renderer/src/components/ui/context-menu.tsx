import { ContextMenu as BaseMenu } from "@base-ui/react/context-menu";
import type { ComponentProps, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import {
  menuItemStyle,
  menuPopupStyle,
  menuPopupWidthStyles,
  menuSeparatorStyle,
} from "./menu-styles";
import { withRippleHandlers } from "./ripple";

export { menuPopupStyle };

export const ContextMenu = BaseMenu.Root;
export const ContextMenuTrigger = BaseMenu.Trigger;
export const ContextMenuSubmenu = BaseMenu.SubmenuRoot;

export function ContextMenuContent({
  children,
  submenu = false,
  size = "default",
}: {
  children: ReactNode;
  submenu?: boolean;
  size?: keyof typeof menuPopupWidthStyles;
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
        <BaseMenu.Popup className={`${menuPopupStyle} ${menuPopupWidthStyles[size]}`}>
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
      className={`${menuItemStyle} ${destructive ? "text-danger-text-600" : "text-heading"}`}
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
    <BaseMenu.SubmenuTrigger
      {...props}
      {...rippleHandlers}
      className={`${menuItemStyle} text-heading`}
    >
      {children}
      <ChevronRight size={14} className="ml-auto" />
    </BaseMenu.SubmenuTrigger>
  );
}
export function ContextMenuSeparator() {
  return <BaseMenu.Separator className={menuSeparatorStyle} />;
}
