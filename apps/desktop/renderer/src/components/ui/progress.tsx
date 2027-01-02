import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type ProgressProps = Omit<ComponentProps<"progress">, "className" | "children"> & {
  size?: "compact" | "default";
};

/** Native determinate progress bar styled via separated vendor pseudo-elements in `style.css`. */
export function Progress({ size = "compact", max = 100, value, ...props }: ProgressProps) {
  const clamped =
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(Number(max) || 100, Math.max(0, value))
      : value;
  return (
    <progress
      data-slot="progress"
      max={max}
      value={clamped}
      className={cn("eta-progress", size === "compact" ? "h-[3px]" : "h-1.5")}
      {...props}
    />
  );
}
