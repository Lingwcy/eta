import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, X } from "lucide-react";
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
      className="absolute top-2.5 right-3 z-30 flex items-center gap-1 rounded-[10px] border border-contrast/12 bg-raised/95 px-2.5 py-1 shadow-popup backdrop-blur-xl"
    >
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
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        className="h-6 w-44 bg-transparent px-1 text-xs text-heading outline-none placeholder:text-muted"
      />
      <span className="sr-only" aria-live="polite">
        {countLabel}
      </span>
      {hasQuery && (
        <span
          aria-hidden="true"
          className={cn(
            "min-w-10 px-1 text-right text-[11px] tabular-nums",
            noResults ? "text-danger-text-600" : "text-subtle",
          )}
        >
          {countLabel}
        </span>
      )}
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
