import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Card({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "rounded-xl bg-contrast/[0.028] px-4 [&>*+*]:border-t [&>*+*]:border-contrast/[0.06]",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
