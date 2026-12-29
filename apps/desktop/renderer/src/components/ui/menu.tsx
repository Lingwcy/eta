import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { ComponentProps, ReactNode } from "react";
import { Check, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  menuItemStyle,
  menuLabelStyle,
  menuPopupStyle,
  menuPopupWidthStyles,
  menuSeparatorStyle,
} from "./menu-styles";
import { withRippleHandlers } from "./ripple";

export const Menu = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;
export const MenuSubmenu = BaseMenu.SubmenuRoot;
export const MenuGroup = BaseMenu.Group;
export const MenuRadioGroup = BaseMenu.RadioGroup;

export function MenuContent({
  children,
  submenu = false,
  side,
  align,
  size = "auto",
  noDrag = false,
  ...props
}: Omit<ComponentProps<typeof BaseMenu.Popup>, "className" | "children"> & {
  children?: ReactNode;
  submenu?: boolean;
  side?: "top" | "bottom" | "inline-start" | "inline-end";
  align?: "start" | "center" | "end";
  size?: keyof typeof menuPopupWidthStyles;
  noDrag?: boolean;
}) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        side={side ?? (submenu ? "inline-end" : "bottom")}
        align={align ?? (submenu ? "start" : "end")}
        sideOffset={submenu ? 12 : 4}
        alignOffset={submenu ? -5 : 0}
        collisionPadding={8}
        collisionAvoidance={
          submenu ? { side: "flip", align: "shift", fallbackAxisSide: "none" } : undefined
        }
        className="z-50"
      >
        <BaseMenu.Popup
          {...props}
          className={cn(
            menuPopupStyle,
            menuPopupWidthStyles[size],
            noDrag && "[-webkit-app-region:no-drag]",
          )}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function MenuItem({
  destructive = false,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof BaseMenu.Item>, "className"> & { destructive?: boolean }) {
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
      className={cn(menuItemStyle, destructive ? "text-danger-text-600" : "text-heading")}
    />
  );
}

export function MenuCheckboxItem({
  children,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof BaseMenu.CheckboxItem>, "className" | "children"> & {
  children?: ReactNode;
}) {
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
    <BaseMenu.CheckboxItem
      {...props}
      {...rippleHandlers}
      className={cn(menuItemStyle, "text-heading")}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <BaseMenu.CheckboxItemIndicator
        keepMounted
        className={({ checked }) =>
          cn("ml-auto flex w-3.5 shrink-0 justify-center", !checked && "invisible")
        }
      >
        <Check size={14} aria-hidden="true" />
      </BaseMenu.CheckboxItemIndicator>
    </BaseMenu.CheckboxItem>
  );
}

export function MenuRadioItem({
  children,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof BaseMenu.RadioItem>, "className" | "children"> & {
  children?: ReactNode;
}) {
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
    <BaseMenu.RadioItem
      {...props}
      {...rippleHandlers}
      className={cn(menuItemStyle, "text-heading")}
    >
      <BaseMenu.RadioItemIndicator
        keepMounted
        className={({ checked }) =>
          cn("flex w-3.5 shrink-0 justify-center", !checked && "invisible")
        }
      >
        <Check size={14} aria-hidden="true" />
      </BaseMenu.RadioItemIndicator>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </BaseMenu.RadioItem>
  );
}

export function MenuSubmenuTrigger({
  children,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof BaseMenu.SubmenuTrigger>, "className">) {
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
      className={cn(menuItemStyle, "text-heading")}
    >
      {children}
      <ChevronRight size={14} className="ml-auto opacity-70" aria-hidden="true" />
    </BaseMenu.SubmenuTrigger>
  );
}

export function MenuGroupLabel(
  props: Omit<ComponentProps<typeof BaseMenu.GroupLabel>, "className">,
) {
  return <BaseMenu.GroupLabel {...props} className={menuLabelStyle} />;
}

export function MenuSeparator() {
  return <BaseMenu.Separator className={menuSeparatorStyle} />;
}
