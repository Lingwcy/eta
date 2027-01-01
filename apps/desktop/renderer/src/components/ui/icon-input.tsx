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
        "flex items-center overflow-hidden bg-contrast/[0.045] transition-[background-color,box-shadow] duration-(--eta-duration-fast) ease-(--eta-ease-in-out) hover:bg-contrast/[0.07] focus-within:bg-surface focus-within:ring-2 focus-within:ring-focus-ring-400/60",
        variant === "compact" ? "rounded-lg pl-2.5" : "rounded-xl pl-3",
      )}
    >
      <span className="flex shrink-0 items-center justify-center text-muted" aria-hidden="true">
        {icon}
      </span>
      <Input variant={variant === "compact" ? "embedded-compact" : "embedded"} {...props} />
    </div>
  );
}
