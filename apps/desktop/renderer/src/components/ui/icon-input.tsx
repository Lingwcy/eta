import type { ComponentProps, ReactNode } from "react";
import { Input } from "./input";
import { cn } from "@/lib/utils";

export function IconInput({
  icon,
  variant = "default",
  ...props
}: Omit<ComponentProps<typeof Input>, "className" | "variant"> & {
  icon: ReactNode;
  variant?: "default" | "compact";
}) {
  return (
    <div
      className={cn(
        "flex items-center overflow-hidden border border-border bg-surface transition-[border-color,box-shadow] duration-(--eta-duration-fast) ease-(--eta-ease-in-out) hover:border-border-strong focus-within:border-focus focus-within:ring-2 focus-within:ring-focus/20",
        variant === "compact" ? "rounded-lg" : "rounded-xl",
      )}
    >
      <span
        className={cn(
          "flex shrink-0 items-center justify-center border-r border-border text-strong",
          variant === "compact" ? "size-8" : "size-11",
        )}
        aria-hidden="true"
      >
        {icon}
      </span>
      <Input variant={variant === "compact" ? "embedded-compact" : "embedded"} {...props} />
    </div>
  );
}
