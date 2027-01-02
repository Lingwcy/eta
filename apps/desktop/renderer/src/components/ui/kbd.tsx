import type { ReactNode } from "react";
export function Kbd({
  children,
  variant = "plain",
}: {
  children: ReactNode;
  variant?: "plain" | "badge";
}) {
  return (
    <kbd
      className={
        variant === "badge"
          ? "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[5px] bg-contrast/[0.06] px-1.5 font-sans text-[11px] font-medium tabular-nums text-subtle"
          : "font-sans text-[11px] text-secondary"
      }
    >
      {children}
    </kbd>
  );
}
