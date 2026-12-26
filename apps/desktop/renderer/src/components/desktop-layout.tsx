import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
/** The main card floats on the shell; navigation shares the shell plane instead of a second panel. */
export function DesktopLayout({
  sidebar,
  children,
  inspectorOpen = false,
}: {
  sidebar: ReactNode;
  children: ReactNode;
  inspectorOpen?: boolean;
}) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-shell">
      <div
        className={cn(
          "flex min-h-0 flex-1 pb-1.5 transition-[padding-right] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-reduce:transition-none",
          !inspectorOpen && "pr-1.5",
        )}
      >
        {sidebar}
        <main
          className={cn(
            "flex min-w-0 flex-1 flex-col overflow-hidden rounded-l-xl border border-contrast/6 bg-surface transition-[border-radius] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-reduce:transition-none",
            !inspectorOpen && "rounded-r-xl",
          )}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
