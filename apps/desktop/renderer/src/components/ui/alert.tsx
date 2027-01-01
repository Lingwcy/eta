import type { ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";

const alertVariants = cva("rounded-lg px-3 py-2 text-xs/5 break-words", {
  variants: {
    tone: {
      error: "bg-danger-tint-50 text-danger-text-700",
      warning: "bg-warning-tint-50 text-warning-text-900",
    },
  },
  defaultVariants: { tone: "error" },
});
export function Alert({
  tone,
  children,
}: VariantProps<typeof alertVariants> & { children: ReactNode }) {
  return (
    <div role={tone === "warning" ? "status" : "alert"} className={alertVariants({ tone })}>
      {children}
    </div>
  );
}
