import { Input as BaseInput } from "@base-ui/react/input";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type InputProps = Omit<ComponentProps<typeof BaseInput>, "className"> & {
  className?: string;
  variant?:
    | "default"
    | "compact"
    | "tonal-compact"
    | "search"
    | "embedded"
    | "embedded-compact"
    | "menu";
};

export function Input({ className, variant = "default", ...props }: InputProps) {
  return (
    <BaseInput
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-transparent bg-contrast/[0.055] px-2.5 py-0 text-[13px] text-heading outline-none transition-[color,background-color,box-shadow] duration-(--eta-duration-fast) ease-(--eta-ease-in-out) placeholder:text-subtle hover:bg-contrast/[0.08] focus:bg-surface focus:ring-2 focus:ring-focus-ring-400/50 disabled:opacity-50 forced-colors:border-[FieldText]",
        variant === "compact" && "h-7 px-2.5 text-xs",
        variant === "tonal-compact" && "h-7 px-2.5 text-xs tabular-nums",
        variant === "search" && "h-auto py-1.5 pl-9 text-[13px]",
        variant === "embedded" &&
          "h-11 rounded-none border-0 bg-transparent px-3 py-2 text-sm hover:bg-transparent focus:bg-transparent focus:ring-0",
        variant === "embedded-compact" &&
          "h-8 rounded-none border-0 bg-transparent px-2.5 py-0 text-xs hover:bg-transparent focus:bg-transparent focus:ring-0",
        variant === "menu" &&
          "h-7 rounded-[5px] border-0 bg-transparent px-2 py-0 text-xs hover:bg-transparent focus:bg-transparent focus:ring-0",
        className,
      )}
      {...props}
    />
  );
}
