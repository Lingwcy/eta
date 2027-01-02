import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";

export function Tooltip({
  children,
  content,
  side = "top",
}: {
  children: ReactElement;
  content: ReactNode;
  side?: "top" | "right" | "bottom";
}) {
  return (
    <BaseTooltip.Provider>
      <BaseTooltip.Root>
        <BaseTooltip.Trigger render={children} />
        <BaseTooltip.Portal>
          <BaseTooltip.Positioner side={side} sideOffset={6} collisionPadding={8} className="z-50">
            <BaseTooltip.Popup className="origin-(--transform-origin) rounded-[8px] bg-raised/96 px-2.5 py-1.5 text-[11px]/4 font-medium text-heading ring-1 ring-contrast/[0.08] shadow-popup backdrop-blur-xl transition-[opacity,scale] duration-(--eta-duration-fast) ease-(--eta-ease-out) forced-colors:border forced-colors:border-[CanvasText] motion-safe:data-starting-style:scale-[0.95] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast)">
              {content}
            </BaseTooltip.Popup>
          </BaseTooltip.Positioner>
        </BaseTooltip.Portal>
      </BaseTooltip.Root>
    </BaseTooltip.Provider>
  );
}
