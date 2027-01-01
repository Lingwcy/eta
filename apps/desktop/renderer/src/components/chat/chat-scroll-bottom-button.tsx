import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

export interface ChatScrollBottomButtonProps {
  readonly visible: boolean;
  readonly hasNewOutput: boolean;
  readonly onScrollToBottom: () => void;
  readonly onReturnFocus?: () => void;
}

/** Floating transcript overlay that returns a scrolled-up reader to the latest output. */
export function ChatScrollBottomButton({
  visible,
  hasNewOutput,
  onScrollToBottom,
  onReturnFocus,
}: ChatScrollBottomButtonProps) {
  useTranslation();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const focusedRef = useRef(false);
  const wasVisibleRef = useRef(visible);
  const returnFocusRef = useRef(onReturnFocus);
  returnFocusRef.current = onReturnFocus;

  useLayoutEffect(() => {
    const wasVisible = wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (wasVisible && !visible && focusedRef.current) {
      focusedRef.current = false;
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) {
        returnFocusRef.current?.();
      }
    }
  }, [visible]);

  if (!visible) return null;

  const baseLabel = t("chat:scrollToBottom.label");
  const ariaLabel = hasNewOutput ? t("chat:scrollToBottom.jumpToNewOutput") : baseLabel;

  return (
    <div
      data-chat-find-ignore
      className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center"
    >
      <button
        ref={buttonRef}
        type="button"
        data-scroll-to-bottom
        data-new-output={hasNewOutput ? "true" : undefined}
        aria-label={ariaLabel}
        title={baseLabel}
        onPointerDown={(event) => {
          // Keep keyboard focus in the composer on mouse clicks while allowing Tab focus.
          event.preventDefault();
        }}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onBlur={() => {
          // Live blur while mounted means focus deliberately moved away from this button.
          if (buttonRef.current?.isConnected) focusedRef.current = false;
        }}
        onClick={onScrollToBottom}
        className={cn(
          "pointer-events-auto eta-press-motion inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-raised/92 text-xs font-medium text-heading shadow-popup ring-1 ring-contrast/[0.08] backdrop-blur-xl outline-none select-none hover:bg-raised hover:ring-contrast/[0.14] focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
          "motion-safe:transition-[opacity,translate] motion-safe:duration-(--eta-duration-fast) motion-safe:ease-(--eta-ease-out) motion-safe:starting:translate-y-1.5 motion-safe:starting:opacity-0 motion-safe:active:scale-[0.965]",
          hasNewOutput ? "gap-1.5 px-3" : "w-8",
        )}
      >
        <ArrowDown size={hasNewOutput ? 14 : 15} aria-hidden="true" className="shrink-0" />
        {hasNewOutput && <span>{t("chat:scrollToBottom.newOutput")}</span>}
      </button>
    </div>
  );
}
