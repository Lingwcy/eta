import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { TextQuote } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  extractAssistantSelection,
  resolveSelectionToolbarPosition,
  type SelectionRect,
  type ToolbarPosition,
} from "./chat-quote";

const DEFAULT_TOOLBAR_WIDTH = 76;
const DEFAULT_TOO_LONG_WIDTH = 140;
const DEFAULT_TOOLBAR_HEIGHT = 32;

const FOCUSGROUP_TOOLBAR_ATTR: Record<string, string> = {
  focusgroup: "toolbar wrap",
};

interface ActiveSelectionState {
  readonly text: string;
  readonly tooLong: boolean;
  readonly selectionRect: SelectionRect;
  readonly viewportRect: SelectionRect;
  readonly position: ToolbarPosition;
}

export interface ChatSelectionToolbarProps {
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly active: boolean;
  readonly onQuote?: (text: string) => void;
}

/** Floating selection toolbar that lets users quote highlighted assistant reply text into the composer. */
export const ChatSelectionToolbar = memo(function ChatSelectionToolbar({
  viewportRef,
  active,
  onQuote,
}: ChatSelectionToolbarProps) {
  useTranslation();
  const [selectionState, setSelectionState] = useState<ActiveSelectionState | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const pointerSelectingRef = useRef(false);
  const onQuoteRef = useRef(onQuote);
  onQuoteRef.current = onQuote;
  const enabled = active && Boolean(onQuote);

  useEffect(() => {
    if (!enabled) {
      pointerSelectingRef.current = false;
      setSelectionState(null);
      return;
    }
    const viewport = viewportRef.current;
    if (!viewport) return;

    const dismiss = () => {
      setSelectionState((current) => (current ? null : current));
    };

    const syncSelection = () => {
      if (pointerSelectingRef.current) return;
      const currentViewport = viewportRef.current;
      const extracted = extractAssistantSelection(currentViewport, window.getSelection?.() ?? null);
      if (!currentViewport || !extracted) {
        dismiss();
        return;
      }
      const rawViewportRect = currentViewport.getBoundingClientRect();
      const viewportRect: SelectionRect = {
        left: rawViewportRect.left,
        top: rawViewportRect.top,
        right: rawViewportRect.right,
        bottom: rawViewportRect.bottom,
        width: rawViewportRect.width,
        height: rawViewportRect.height,
      };
      const measured = toolbarRef.current?.getBoundingClientRect();
      const toolbarWidth =
        measured && measured.width > 0
          ? measured.width
          : extracted.tooLong
            ? DEFAULT_TOO_LONG_WIDTH
            : DEFAULT_TOOLBAR_WIDTH;
      const toolbarHeight =
        measured && measured.height > 0 ? measured.height : DEFAULT_TOOLBAR_HEIGHT;
      const position = resolveSelectionToolbarPosition({
        selectionRect: extracted.rect,
        viewportRect,
        toolbarWidth,
        toolbarHeight,
      });
      if (!position) {
        dismiss();
        return;
      }
      setSelectionState({
        text: extracted.text,
        tooLong: extracted.tooLong,
        selectionRect: extracted.rect,
        viewportRect,
        position,
      });
    };

    const handleViewportPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pointerSelectingRef.current = true;
      dismiss();
    };

    const handleWindowPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && toolbarRef.current?.contains(target)) return;
      if (target && viewport.contains(target)) return;
      dismiss();
    };

    const handleWindowPointerEnd = () => {
      if (!pointerSelectingRef.current) return;
      pointerSelectingRef.current = false;
      syncSelection();
    };

    const handleWindowBlur = () => {
      pointerSelectingRef.current = false;
    };

    const handleSelectionChange = () => {
      if (pointerSelectingRef.current) return;
      syncSelection();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };

    viewport.addEventListener("pointerdown", handleViewportPointerDown);
    viewport.addEventListener("scroll", dismiss, { passive: true });
    window.addEventListener("pointerdown", handleWindowPointerDown);
    window.addEventListener("pointerup", handleWindowPointerEnd);
    window.addEventListener("pointercancel", handleWindowPointerEnd);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("resize", dismiss);
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("selectionchange", handleSelectionChange);

    return () => {
      pointerSelectingRef.current = false;
      viewport.removeEventListener("pointerdown", handleViewportPointerDown);
      viewport.removeEventListener("scroll", dismiss);
      window.removeEventListener("pointerdown", handleWindowPointerDown);
      window.removeEventListener("pointerup", handleWindowPointerEnd);
      window.removeEventListener("pointercancel", handleWindowPointerEnd);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("selectionchange", handleSelectionChange);
    };
  }, [enabled, viewportRef]);

  // Re-clamp against actual rendered width/height when label text changes (e.g. locale or limit).
  useLayoutEffect(() => {
    if (!selectionState || !toolbarRef.current) return;
    const measured = toolbarRef.current.getBoundingClientRect();
    if (measured.width <= 0 || measured.height <= 0) return;
    const next = resolveSelectionToolbarPosition({
      selectionRect: selectionState.selectionRect,
      viewportRect: selectionState.viewportRect,
      toolbarWidth: measured.width,
      toolbarHeight: measured.height,
    });
    if (!next) return;
    if (
      next.left !== selectionState.position.left ||
      next.top !== selectionState.position.top ||
      next.placement !== selectionState.position.placement
    ) {
      setSelectionState((current) => (current ? { ...current, position: next } : current));
    }
  }, [selectionState]);

  const toolbarVisible = Boolean(selectionState);

  // Roving tabindex fallback only when native focusgroup is unavailable.
  useEffect(() => {
    if (!toolbarVisible) return;
    const bar = toolbarRef.current;
    if (!bar || "focusGroup" in HTMLElement.prototype) return;
    const getItems = () => Array.from(bar.querySelectorAll<HTMLButtonElement>("button"));
    const items = getItems();
    items.forEach((button, index) => {
      button.tabIndex = index === 0 ? 0 : -1;
    });
    const onFocusIn = (event: FocusEvent) => {
      const currentItems = getItems();
      const target = event.target instanceof HTMLButtonElement ? event.target : null;
      if (!target || !currentItems.includes(target)) return;
      currentItems.forEach((button) => {
        button.tabIndex = button === target ? 0 : -1;
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const currentItems = getItems();
      if (currentItems.length <= 1) return;
      const activeIndex = currentItems.indexOf(document.activeElement as HTMLButtonElement);
      if (activeIndex < 0) return;
      const rtl = getComputedStyle(bar).direction === "rtl";
      let nextIndex = -1;
      if (event.key === "ArrowRight") {
        nextIndex = (activeIndex + (rtl ? -1 : 1) + currentItems.length) % currentItems.length;
      } else if (event.key === "ArrowLeft") {
        nextIndex = (activeIndex + (rtl ? 1 : -1) + currentItems.length) % currentItems.length;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = currentItems.length - 1;
      }
      if (nextIndex < 0) return;
      event.preventDefault();
      currentItems.forEach((button, index) => {
        button.tabIndex = index === nextIndex ? 0 : -1;
      });
      currentItems[nextIndex]?.focus();
    };
    bar.addEventListener("focusin", onFocusIn);
    bar.addEventListener("keydown", onKeyDown);
    return () => {
      bar.removeEventListener("focusin", onFocusIn);
      bar.removeEventListener("keydown", onKeyDown);
    };
  }, [toolbarVisible]);

  if (!enabled || !selectionState) return null;

  const { text, tooLong, position } = selectionState;
  const label = tooLong ? t("chat:quoteSelection.tooLong") : t("chat:quoteSelection.quote");
  const ariaLabel = tooLong
    ? t("chat:quoteSelection.tooLongAria")
    : t("chat:quoteSelection.quoteAria");

  const handleQuote = () => {
    if (tooLong) return;
    window.getSelection?.()?.removeAllRanges();
    setSelectionState(null);
    onQuoteRef.current?.(text);
  };

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      {...FOCUSGROUP_TOOLBAR_ATTR}
      data-chat-selection-toolbar
      data-placement={position.placement}
      data-chat-find-ignore
      aria-label={t("chat:quoteSelection.toolbarLabel")}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      className={cn(
        "absolute z-20 flex items-center rounded-full bg-raised/92 p-0.5 shadow-popup ring-1 ring-contrast/[0.08] backdrop-blur-xl select-none forced-colors:border forced-colors:border-[ButtonText]",
        !tooLong && "[@media(hover:hover)]:hover:ring-contrast/[0.14]",
        "motion-safe:transition-[opacity,translate,box-shadow] motion-safe:duration-(--eta-duration-fast) motion-safe:ease-(--eta-ease-out) motion-safe:starting:opacity-0",
        position.placement === "above"
          ? "motion-safe:starting:translate-y-1"
          : "motion-safe:starting:-translate-y-1",
      )}
    >
      <button
        type="button"
        data-quote-selection-action
        aria-label={ariaLabel}
        aria-disabled={tooLong ? "true" : undefined}
        title={ariaLabel}
        onPointerDown={(event) => {
          // Preserve the active text selection until click fires.
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={handleQuote}
        className={cn(
          "group inline-flex min-h-7 min-w-7 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface forced-colors:text-[ButtonText]",
          tooLong
            ? "cursor-not-allowed text-muted opacity-75"
            : "eta-press-motion cursor-pointer text-heading [@media(hover:hover)]:hover:bg-contrast/[0.07] motion-safe:active:scale-[0.97]",
        )}
      >
        <TextQuote
          size={13}
          aria-hidden="true"
          className={cn(
            "shrink-0",
            !tooLong && "text-subtle [@media(hover:hover)]:group-hover:text-heading",
          )}
        />
        <span>{label}</span>
      </button>
    </div>
  );
});
