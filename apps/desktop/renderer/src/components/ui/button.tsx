import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border border-transparent text-sm font-medium outline-none transition-[color,background-color,border-color,scale,opacity] duration-(--eta-duration-fast) ease-(--eta-ease-out) focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-40 disabled:delay-200 motion-reduce:transition-[color,background-color,border-color,opacity] [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-solid text-on-solid hover:bg-solid-hover",
        secondary: "bg-surface-subtle text-strong hover:bg-surface-hover",
        outline: "border-border bg-surface text-strong hover:bg-surface-soft",
        ghost: "text-strong hover:bg-surface-hover/50",
        menu: "cursor-default text-heading hover:bg-menu-selected hover:text-white",
        "ghost-muted": "text-subtle hover:bg-surface-hover/50 hover:text-strong",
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
        row: "h-auto w-full justify-start px-2 py-1.5 text-left font-normal",
        "row-sm": "h-auto w-full justify-start px-2 py-1.5 text-left text-[13px] font-normal",
        "row-compact": "h-7 w-full justify-start px-2 text-left text-[13px] font-normal",
        "menu-item":
          "h-[26px] w-full justify-start gap-1.5 rounded-[5px] px-2 text-left text-xs font-normal [&_svg]:size-3.5 [&_svg]:stroke-[1.7]",
        icon: "size-9 rounded-[10px]",
        "icon-sm": "size-[30px] rounded-lg",
        "icon-xs": "size-7 rounded-md",
        "icon-round": "size-[30px] rounded-full",
        "icon-tiny": "size-6 rounded-full",
        tick: "h-2.5 w-7 min-h-0 shrink justify-start gap-0 border-0 p-0",
      },
      selected: { true: "bg-surface-hover/70 text-heading hover:bg-surface-hover/70", false: "" },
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
        size: ["default", "sm", "compact", "toolbar", "pill"],
        className: "motion-safe:enabled:active:scale-[0.97]",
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
        className: "motion-safe:enabled:active:scale-[0.94]",
      },
    ],
    defaultVariants: { variant: "default", size: "default", selected: false, indent: false },
  },
);

type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;
type ButtonProps = Omit<ComponentProps<typeof BaseButton>, "className"> &
  VariantProps<typeof buttonVariants> & { className?: string };

export function Button({
  className,
  variant,
  size,
  selected,
  indent,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <BaseButton
      type={type}
      data-slot="button"
      className={cn(buttonVariants({ variant, size, selected, indent }), className)}
      {...props}
    />
  );
}

export { buttonVariants, type ButtonProps, type ButtonSize, type ButtonVariant };
