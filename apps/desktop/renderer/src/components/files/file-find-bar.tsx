import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CaseSensitive, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { MAX_FILE_FIND_QUERY_LENGTH } from "./file-find";

export interface FileFindBarProps {
  readonly open: boolean;
  readonly query: string;
  readonly matchCase: boolean;
  readonly activeIndex: number;
  readonly total: number;
  readonly truncated: boolean;
  readonly focusRequestId: number;
  readonly onQueryChange: (query: string) => void;
  readonly onToggleMatchCase: () => void;
  readonly onStep: (delta: 1 | -1) => void;
  readonly onClose: () => void;
}

/** Compact docked search bar for stepping through matches inside an open file preview. */
export function FileFindBar({
  open,
  query,
  matchCase,
  activeIndex,
  total,
  truncated,
  focusRequestId,
  onQueryChange,
  onToggleMatchCase,
  onStep,
  onClose,
}: FileFindBarProps) {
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

  const hasQuery = query.length > 0;
  const noResults = hasQuery && total === 0;
  const totalDisplay = truncated ? `${total}+` : String(total);
  const countLabel =
    hasQuery && total > 0 && activeIndex >= 0
      ? t("inspector:fileViewer.findMatchCount", { current: activeIndex + 1, total: totalDisplay })
      : noResults
        ? t("inspector:fileViewer.findNoResults")
        : "";

  return (
    <div
      role="search"
      data-file-find-bar
      aria-label={t("inspector:fileViewer.find")}
      className="mx-2.5 my-1 flex h-8 shrink-0 items-center gap-1 rounded-[9px] bg-contrast/[0.045] px-2 transition-[background-color,box-shadow] duration-(--eta-duration-fast) focus-within:bg-contrast/[0.065] focus-within:ring-1 focus-within:ring-contrast/[0.08] motion-safe:transition-[opacity,translate,background-color,box-shadow] motion-safe:ease-(--eta-ease-out) motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0"
    >
      <Search size={13} aria-hidden="true" className="shrink-0 text-subtle" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        maxLength={MAX_FILE_FIND_QUERY_LENGTH}
        spellCheck={false}
        autoComplete="off"
        aria-label={t("inspector:fileViewer.find")}
        placeholder={t("inspector:fileViewer.findPlaceholder")}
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
        className="h-6 min-w-0 flex-1 bg-transparent px-1 text-xs text-heading outline-none placeholder:text-muted"
      />
      {hasQuery && (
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
              : "min-w-9 px-1 text-right text-subtle",
          )}
        >
          {countLabel}
        </span>
      )}
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        selected={matchCase}
        aria-pressed={matchCase}
        aria-label={t("inspector:fileViewer.findMatchCase")}
        title={t("inspector:fileViewer.findMatchCase")}
        onClick={onToggleMatchCase}
      >
        <CaseSensitive size={14} aria-hidden="true" />
      </Button>
      <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-contrast/10" />
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t("inspector:fileViewer.findPrevious")}
        title={t("inspector:fileViewer.findPrevious")}
        disabled={total === 0}
        onClick={() => onStep(-1)}
      >
        <ChevronUp size={13} aria-hidden="true" />
      </Button>
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t("inspector:fileViewer.findNext")}
        title={t("inspector:fileViewer.findNext")}
        disabled={total === 0}
        onClick={() => onStep(1)}
      >
        <ChevronDown size={13} aria-hidden="true" />
      </Button>
      <Button
        variant="ghost-muted"
        size="icon-tiny"
        aria-label={t("inspector:fileViewer.findClose")}
        title={t("inspector:fileViewer.findClose")}
        onClick={onClose}
      >
        <X size={13} aria-hidden="true" />
      </Button>
    </div>
  );
}
