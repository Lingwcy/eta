import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MAX_FIND_QUERY_LENGTH } from "./chat-find";

export interface ChatFindBarProps {
  readonly open: boolean;
  readonly query: string;
  readonly activeIndex: number;
  readonly total: number;
  readonly truncated: boolean;
  readonly focusRequestId: number;
  readonly onQueryChange: (query: string) => void;
  readonly onStep: (delta: 1 | -1) => void;
  readonly onClose: () => void;
}

export function ChatFindBar({
  open,
  query,
  activeIndex,
  total,
  truncated,
  focusRequestId,
  onQueryChange,
  onStep,
  onClose,
}: ChatFindBarProps) {
  useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, focusRequestId]);

  if (!open) return null;

  const hasQuery = query.trim().length > 0;
  const noResults = hasQuery && total === 0;
  const totalDisplay = truncated ? `${total}+` : String(total);
  const countLabel =
    hasQuery && total > 0 && activeIndex >= 0
      ? t("chat:find.matchCount", { current: activeIndex + 1, total: totalDisplay })
      : noResults
        ? t("chat:find.noResults")
        : "";

  return (
    <div
      role="search"
      data-chat-find-bar
      data-chat-find-ignore
      aria-label={t("chat:find.ariaLabel")}
      className="absolute top-2.5 right-3 z-30 flex items-center gap-1 rounded-xl bg-raised/92 px-2.5 py-1 shadow-popup ring-1 ring-contrast/[0.08] backdrop-blur-xl transition-[box-shadow] duration-(--eta-duration-fast) focus-within:ring-contrast/[0.14] motion-safe:transition-[opacity,translate,box-shadow] motion-safe:ease-(--eta-ease-out) motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0"
    >
      <Search size={13} aria-hidden="true" className="shrink-0 text-subtle" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        maxLength={MAX_FIND_QUERY_LENGTH}
        spellCheck={false}
        autoComplete="off"
        aria-label={t("chat:find.ariaLabel")}
        placeholder={t("chat:find.placeholder")}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            // Guard against IME composition confirmation triggering premature match jumps.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (total > 0) onStep(event.shiftKey ? -1 : 1);
          } else if (event.key === "Escape") {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        className="h-6 w-44 bg-transparent px-1 text-xs text-heading outline-none placeholder:text-muted"
      />
      {query.length > 0 && (
        <button
          type="button"
          aria-label={t("common:searchInput.clear")}
          title={t("common:searchInput.clear")}
          onClick={() => {
            onQueryChange("");
            inputRef.current?.focus();
          }}
          className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full bg-contrast/[0.08] text-subtle outline-none transition-[background-color,color] duration-(--eta-duration-fast) hover:bg-contrast/[0.14] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
        >
          <X size={10} strokeWidth={2.2} aria-hidden="true" />
        </button>
      )}
      <span className="sr-only" aria-live="polite">
        {countLabel}
      </span>
      {hasQuery && (
        <span
          aria-hidden="true"
          className={cn(
            "shrink-0 text-[11px] tabular-nums",
            noResults
              ? "rounded-full bg-danger-tint-50 px-1.5 py-0.5 font-medium text-danger-text-700"
              : "min-w-10 px-1 text-right text-subtle",
          )}
        >
          {countLabel}
        </span>
      )}
      <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-contrast/10" />
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t("chat:find.previous")}
        title={t("chat:find.previous")}
        disabled={total === 0}
        onClick={() => onStep(-1)}
      >
        <ChevronUp size={13} aria-hidden="true" />
      </Button>
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t("chat:find.next")}
        title={t("chat:find.next")}
        disabled={total === 0}
        onClick={() => onStep(1)}
      >
        <ChevronDown size={13} aria-hidden="true" />
      </Button>
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t("chat:find.close")}
        title={t("chat:find.close")}
        onClick={onClose}
      >
        <X size={13} aria-hidden="true" />
      </Button>
    </div>
  );
}
