import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { withRippleHandlers, type RippleTone } from "./ripple";

const buttonVariants = cva(
  "eta-press-motion relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border border-transparent text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-40 disabled:delay-200 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-solid text-on-solid hover:bg-solid-hover hover:shadow-[0_1px_3px_0_rgb(0_0_0/0.16),0_1px_2px_-1px_rgb(0_0_0/0.12)] active:shadow-none",
        secondary: "bg-contrast/[0.06] text-strong hover:bg-contrast/[0.10]",
        outline:
          "border-border bg-surface text-strong hover:border-border-strong hover:bg-contrast/[0.04]",
        ghost: "text-strong hover:bg-contrast/[0.06]",
        menu: "cursor-default text-heading hover:bg-menu-selected hover:text-white focus-visible:bg-menu-selected focus-visible:text-white",
        "menu-caution":
          "cursor-default text-caution-text-600 hover:bg-menu-selected hover:text-white focus-visible:bg-menu-selected focus-visible:text-white",
        "ghost-muted": "text-subtle hover:bg-contrast/[0.06] hover:text-strong",
        "ghost-destructive": "text-danger-text-600 hover:bg-danger-tint-50",
        info: "bg-info-tint-100 text-info-text-600 hover:bg-info-tint-200",
        accent: "text-brand hover:bg-caution-tint-50 hover:text-brand-strong",
        link: "text-subtle underline-offset-4 hover:text-heading hover:underline",
        timeline: "group rounded-none text-disabled hover:text-secondary",
      },
      size: {
        default: "h-9 px-3",
        sm: "h-8 gap-1.5 px-2.5 text-xs",
        compact: "h-7 gap-1.5 px-2 text-xs",
        toolbar: "h-7 gap-1 px-1 text-xs font-normal",
        pill: "h-8 gap-1.5 rounded-full px-2.5 text-[13px] font-normal",
        "pill-compact": "h-7 gap-1.5 rounded-full px-2.5 text-xs",
        row: "h-auto w-full justify-start px-2 py-1.5 text-left font-normal",
        "row-sm": "h-auto w-full justify-start px-2 py-1.5 text-left text-[13px] font-normal",
        "row-compact": "h-7 w-full justify-start px-2 text-left text-[13px] font-normal",
        "menu-item":
          "h-[26px] w-full justify-start gap-1.5 rounded-[5px] px-2 text-left text-xs font-normal [&_svg]:size-3.5 [&_svg]:stroke-[1.7]",
        "menu-option":
          "min-h-[26px] w-full items-start justify-start gap-1.5 rounded-[5px] px-2 py-1.5 text-left text-xs font-normal [&_svg]:mt-[1px] [&_svg]:size-3.5 [&_svg]:stroke-[1.7]",
        icon: "size-9 rounded-[10px]",
        "icon-sm": "size-[30px] rounded-lg",
        "icon-xs": "size-7 rounded-md",
        "icon-round": "size-[30px] rounded-full",
        "icon-tiny": "size-6 rounded-full",
        tick: "h-2.5 w-7 min-h-0 shrink justify-start gap-0 border-0 p-0",
      },
      selected: { true: "bg-contrast/[0.08] text-heading hover:bg-contrast/[0.11]", false: "" },
      indent: { true: "pl-8", false: "" },
    },
    compoundVariants: [
      {
        variant: [
          "default",
          "secondary",
          "outline",
          "ghost",
          "ghost-muted",
          "ghost-destructive",
          "info",
          "accent",
        ],
        size: ["default", "sm", "compact", "toolbar", "pill", "pill-compact"],
        className: "motion-safe:enabled:active:scale-[0.988]",
      },
      {
        variant: [
          "default",
          "secondary",
          "outline",
          "ghost",
          "ghost-muted",
          "ghost-destructive",
          "info",
          "accent",
        ],
        size: ["icon", "icon-sm", "icon-xs", "icon-round", "icon-tiny"],
        className: "motion-safe:enabled:active:scale-[0.965]",
      },
    ],
    defaultVariants: { variant: "default", size: "default", selected: false, indent: false },
  },
);

type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;
type ButtonProps = Omit<ComponentProps<typeof BaseButton>, "className"> &
  VariantProps<typeof buttonVariants> & { className?: string };

function resolveRippleTone(
  variant: ButtonVariant = "default",
  size: ButtonSize = "default",
): RippleTone {
  if (variant === "link" || variant === "timeline" || size === "tick") return "none";
  if (variant === "default") return "solid";
  if (
    variant === "menu" ||
    variant === "menu-caution" ||
    size === "row" ||
    size === "row-sm" ||
    size === "row-compact" ||
    size === "menu-item" ||
    size === "menu-option"
  ) {
    return "subtle";
  }
  return "default";
}

export function Button({
  className,
  variant,
  size,
  selected,
  indent,
  type = "button",
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: ButtonProps) {
  const rippleHandlers = withRippleHandlers(
    resolveRippleTone(variant ?? "default", size ?? "default"),
    {
      onPointerDown,
      onPointerUp,
      onPointerLeave,
      onPointerCancel,
      onKeyDown,
      onKeyUp,
      onBlur,
    },
  );
  return (
    <BaseButton
      type={type}
      data-slot="button"
      className={cn(buttonVariants({ variant, size, selected, indent }), className)}
      {...props}
      {...rippleHandlers}
    />
  );
}

export { buttonVariants, type ButtonProps, type ButtonSize, type ButtonVariant };
