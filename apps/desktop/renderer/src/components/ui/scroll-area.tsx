import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type RootProps = Omit<ComponentProps<typeof BaseScrollArea.Root>, "className"> & {
  className?: string;
};
type ScrollOverscroll = "contain" | "auto";
type ViewportProps = Omit<ComponentProps<typeof BaseScrollArea.Viewport>, "className"> & {
  className?: string;
  overscroll?: ScrollOverscroll;
};
type ScrollGutter = "reserved" | "overlay";
type ContentProps = Omit<ComponentProps<typeof BaseScrollArea.Content>, "className"> & {
  className?: string;
  gutter?: ScrollGutter;
};

export function ScrollAreaRoot({ className, ...props }: RootProps) {
  return (
    <BaseScrollArea.Root
      className={cn("relative min-h-0 min-w-0 overflow-hidden", className)}
      {...props}
    />
  );
}
export function ScrollAreaViewport({ className, overscroll = "contain", ...props }: ViewportProps) {
  return (
    <BaseScrollArea.Viewport
      className={cn(
        "h-full w-full rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400/60",
        overscroll === "contain" ? "overscroll-contain" : "overscroll-auto",
        className,
      )}
      {...props}
    />
  );
}
export function ScrollAreaContent({ className, gutter = "reserved", ...props }: ContentProps) {
  return (
    <BaseScrollArea.Content
      className={cn("min-w-0! w-full", gutter === "reserved" && "pr-3", className)}
      {...props}
    />
  );
}
export function ScrollAreaScrollbar() {
  return (
    <BaseScrollArea.Scrollbar
      orientation="vertical"
      className="absolute inset-y-1 right-0 flex w-2 touch-none justify-center px-0.5 opacity-0 transition-opacity duration-(--eta-duration-fast) ease-(--eta-ease-in-out) select-none data-hovering:opacity-100 data-scrolling:opacity-100 motion-reduce:transition-none"
    >
      <BaseScrollArea.Thumb className="w-full rounded-full bg-control-muted/50 transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) hover:bg-control-muted/80 contrast-more:bg-heading/75" />
    </BaseScrollArea.Scrollbar>
  );
}

export function ScrollAreaFade({ edge }: { edge: "top" | "bottom" }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-x-0 z-10 h-8 from-surface to-transparent",
        edge === "top" ? "top-0 bg-linear-to-b" : "bottom-0 bg-linear-to-t",
      )}
    />
  );
}

export function ScrollArea({
  children,
  gutter,
  overscroll,
  ...props
}: RootProps & { gutter?: ScrollGutter; overscroll?: ScrollOverscroll }) {
  return (
    <ScrollAreaRoot {...props}>
      <ScrollAreaViewport overscroll={overscroll}>
        <ScrollAreaContent gutter={gutter}>{children}</ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollAreaScrollbar />
    </ScrollAreaRoot>
  );
}
