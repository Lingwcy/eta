import { useId, type ReactNode } from "react";
import { t } from "@/i18n";
import { useInspectorWidth } from "@/components/inspector/use-inspector-width";
import { useInspectorMinimumWidth } from "@/components/inspector/desktop-inspector";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";

function filePaneBounds(available: number) {
  const max = Math.max(0, available - 80);
  return { min: Math.min(112, max), max };
}

export function DiffFilePane({ children }: { children: ReactNode }) {
  const id = useId();
  const resize = useInspectorWidth<HTMLDivElement>(true, {
    storageKey: "eta.diff-tree-width.v1",
    defaultWidth: 240,
    bounds: filePaneBounds,
  });
  useInspectorMinimumWidth(resize.preferredWidth + 80);
  return (
    <div
      ref={resize.ref}
      style={{ width: resize.width }}
      className="relative min-h-0 min-w-0 shrink-0 overflow-hidden border-l border-contrast/[0.06] bg-surface-soft"
    >
      <div
        role="separator"
        tabIndex={0}
        aria-label={t("diff:resizeFiles")}
        aria-orientation="vertical"
        aria-controls={id}
        aria-valuemin={resize.min}
        aria-valuemax={resize.max}
        aria-valuenow={resize.width}
        className="group/resize absolute inset-y-0 left-0 z-10 flex w-2 cursor-col-resize touch-none items-center justify-start focus-visible:outline-none"
        onPointerDown={resize.onPointerDown}
        onPointerMove={resize.onPointerMove}
        onPointerUp={resize.onPointerUp}
        onPointerCancel={resize.onPointerCancel}
        onLostPointerCapture={resize.onLostPointerCapture}
        onKeyDown={resize.onKeyDown}
      >
        <span
          aria-hidden="true"
          className={cn(
            "h-full w-[2px] transition-colors duration-(--eta-duration-fast) group-focus-visible/resize:bg-sky-border-500",
            resize.dragging ? "bg-focus/75" : "bg-transparent group-hover/resize:bg-contrast/20",
          )}
        />
      </div>
      <ScrollArea gutter="overlay" className="h-full">
        <nav id={id} aria-label={t("diff:files")} className="min-w-0 px-1 pt-8 pb-1">
          {children}
        </nav>
      </ScrollArea>
    </div>
  );
}
