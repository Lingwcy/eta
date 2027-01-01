import { PreviewCard as BasePreviewCard } from "@base-ui/react/preview-card";
import type { ReactNode } from "react";

export const PreviewCard = BasePreviewCard.Root;
export const PreviewCardTrigger = BasePreviewCard.Trigger;

/** Shared popup follows the active trigger without replaying its entrance animation. */
export function PreviewCardContent({ children }: { children: ReactNode }) {
  return (
    <BasePreviewCard.Portal>
      <BasePreviewCard.Positioner
        side="right"
        sideOffset={12}
        className="z-40 transition-transform duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-reduce:transition-none"
      >
        <BasePreviewCard.Popup className="w-[320px] max-w-[calc(100vw-48px)] origin-(--transform-origin) overflow-hidden rounded-xl bg-raised/92 p-3 ring-1 ring-contrast/[0.08] shadow-popup outline-none backdrop-blur-xl transition-[opacity,scale,translate] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:translate-x-1 motion-safe:data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)">
          {children}
        </BasePreviewCard.Popup>
      </BasePreviewCard.Positioner>
    </BasePreviewCard.Portal>
  );
}
