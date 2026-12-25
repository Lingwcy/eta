import { Input as BaseInput } from "@base-ui/react/input";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type InputProps = Omit<ComponentProps<typeof BaseInput>, "className"> & {
  className?: string;
  variant?: "default" | "compact" | "search" | "embedded" | "embedded-compact" | "menu";
};

export function Input({ className, variant = "default", ...props }: InputProps) {
  return (
    <BaseInput
      data-slot="input"
      className={cn(
        "w-full min-w-0 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-heading outline-none placeholder:text-subtle focus:border-border-control focus:ring-2 focus:ring-border disabled:opacity-50",
        variant === "compact" && "h-7 px-2.5 py-0 text-[13px]",
        variant === "search" &&
          "border-transparent bg-contrast/5 py-1.5 pl-9 text-[13px] focus:border-border-control focus:bg-surface",
        variant === "embedded" && "h-11 rounded-none border-0 focus:ring-0",
        variant === "embedded-compact" &&
          "h-8 rounded-none border-0 bg-transparent px-2.5 py-0 text-xs focus:ring-0",
        variant === "menu" &&
          "h-7 rounded-[5px] border-0 bg-transparent px-2 py-0 text-xs focus:ring-0",
        className,
      )}
      {...props}
    />
  );
}
