import type { ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";

const alertVariants = cva("break-words", {
  variants: {
    tone: {
      error: "bg-danger-tint-50 text-danger-text-700",
      warning: "bg-warning-tint-50 text-warning-text-900",
      success: "bg-success-tint-50 text-success-text-700",
    },
    size: {
      default: "rounded-xl px-3 py-2 text-xs/5",
      compact: "rounded-lg px-2.5 py-1.5 text-xs/4.5",
    },
  },
  defaultVariants: { tone: "error", size: "default" },
});
export function Alert({
  tone,
  size,
  children,
}: VariantProps<typeof alertVariants> & { children: ReactNode }) {
  return (
    <div
      role={tone === "warning" || tone === "success" ? "status" : "alert"}
      className={alertVariants({ tone, size })}
    >
      {children}
    </div>
  );
}
