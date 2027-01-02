import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { withRippleHandlers } from "./ripple";

export const Tabs = BaseTabs.Root;

type TabsVariant = "default" | "inspector" | "sidebar" | "segmented";

export function TabsList({
  variant = "default",
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof BaseTabs.List>, "className"> & {
  variant?: TabsVariant;
  className?: string;
}) {
  return (
    <BaseTabs.List
      className={cn(
        "relative",
        variant === "segmented" &&
          "inline-flex items-center gap-0.5 rounded-[9px] bg-contrast/[0.055] p-[3px]",
        className,
      )}
      {...props}
    >
      {(variant === "sidebar" || variant === "inspector" || variant === "segmented") && (
        <BaseTabs.Indicator
          aria-hidden="true"
          className={cn(
            "eta-spring-slide pointer-events-none absolute top-0 left-0 h-(--active-tab-height) w-(--active-tab-width) translate-x-(--active-tab-left) translate-y-(--active-tab-top) forced-colors:border forced-colors:border-current",
            variant === "segmented"
              ? "rounded-[6px] bg-surface shadow-xs ring-1 ring-contrast/[0.05] dark:bg-contrast/14 dark:ring-contrast/[0.09]"
              : variant === "sidebar"
                ? "rounded-[6px] bg-contrast/[0.08]"
                : "rounded-[5px] bg-contrast/[0.08]",
          )}
        />
      )}
      {children}
    </BaseTabs.List>
  );
}

export function TabsTrigger({
  variant = "default",
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: Omit<ComponentProps<typeof BaseTabs.Tab>, "className"> & {
  variant?: TabsVariant;
}) {
  const rippleHandlers = withRippleHandlers(variant === "inspector" ? "default" : "subtle", {
    onPointerDown,
    onPointerUp,
    onPointerLeave,
    onPointerCancel,
    onKeyDown,
    onKeyUp,
    onBlur,
  });
  return (
    <BaseTabs.Tab
      className={cn(
        "eta-press-motion relative z-[1]",
        variant === "inspector"
          ? "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-xs text-subtle outline-none hover:bg-contrast/[0.06] hover:text-heading motion-safe:active:scale-[0.965] focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:opacity-40 data-active:text-heading [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.7]"
          : variant === "segmented"
            ? "flex h-[26px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[6px] px-2.5 text-xs font-medium whitespace-nowrap text-subtle outline-none transition-colors duration-(--eta-duration-fast) hover:text-heading motion-safe:active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:cursor-not-allowed disabled:opacity-40 data-active:text-heading"
            : variant === "sidebar"
              ? "flex h-7 w-full shrink-0 cursor-pointer items-center gap-2 rounded-[6px] px-2 text-left text-[13px] text-strong outline-none hover:bg-contrast/[0.05] focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:opacity-40 data-active:font-medium data-active:text-heading [&_svg]:size-[14.5px] [&_svg]:shrink-0 [&_svg]:stroke-[1.7] [&_svg]:text-subtle [&_svg]:transition-colors [&_svg]:duration-(--eta-duration-fast) data-active:[&_svg]:text-heading"
              : "flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 text-left text-sm text-strong outline-none hover:bg-contrast/[0.05] focus-visible:ring-2 focus-visible:ring-focus-ring-400 disabled:opacity-40 data-active:bg-contrast/[0.08] [&_svg]:shrink-0",
      )}
      {...props}
      {...rippleHandlers}
    />
  );
}

export function TabsPanel({
  className,
  ...props
}: Omit<ComponentProps<typeof BaseTabs.Panel>, "className"> & { className?: string }) {
  return (
    <BaseTabs.Panel
      className={cn(
        "min-w-0 outline-none motion-safe:[&:not([hidden])]:animate-[eta-tab-enter_var(--eta-duration-normal)_var(--eta-ease-out)]",
        className,
      )}
      {...props}
    />
  );
}
