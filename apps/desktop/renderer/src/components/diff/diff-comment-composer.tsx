import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TextQuote, X } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { formatDiffLineRange, type NormalizedDiffSelection } from "./diff-comments";

export interface DiffCommentComposerProps {
  readonly path: string;
  readonly selection: NormalizedDiffSelection;
  readonly onSubmit: (comment: string) => void;
  readonly onQuote: () => void;
  readonly onCancel: () => void;
}

/** Inline review comment composer mounted inside a Pierre diff line annotation slot. */
export function DiffCommentComposer({
  path,
  selection,
  onSubmit,
  onQuote,
  onCancel,
}: DiffCommentComposerProps) {
  useTranslation();
  const inputId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [comment, setComment] = useState("");
  const rangeLabel = formatDiffLineRange(path, selection);

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const canSubmit = comment.trim().length > 0;

  return (
    <div
      data-diff-comment-composer
      contentEditable={false}
      onPointerDown={(event) => event.stopPropagation()}
      className="my-2 mr-3 ml-2 rounded-xl bg-raised/96 p-2.5 font-sans text-foreground shadow-popup ring-1 ring-contrast/[0.08] backdrop-blur-md caret-brand selection:bg-info-tint-200 selection:text-heading"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            title={rangeLabel}
            className="inline-flex min-w-0 items-center truncate rounded-md bg-contrast/[0.045] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-heading"
          >
            {rangeLabel}
          </span>
          {selection.side === "deletions" && (
            <span className="shrink-0 rounded-full bg-danger-tint-50 px-1.5 py-px text-[10px] font-medium text-danger-text-600">
              {t("diff:comment.removed")}
            </span>
          )}
        </div>
        <Button
          variant="ghost-muted"
          size="icon-tiny"
          aria-label={t("diff:comment.cancel")}
          title={t("diff:comment.cancel")}
          onClick={onCancel}
        >
          <X size={13} aria-hidden="true" />
        </Button>
      </div>
      <form
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = comment.trim();
          if (!trimmed) return;
          onSubmit(trimmed);
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          {t("diff:comment.label", { range: rangeLabel })}
        </label>
        <textarea
          ref={textareaRef}
          id={inputId}
          rows={2}
          value={comment}
          placeholder={t("diff:comment.placeholder")}
          onChange={(event) => setComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
              return;
            }
            if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
              if (event.metaKey || event.ctrlKey) {
                event.preventDefault();
                if (canSubmit) formRef.current?.requestSubmit();
                return;
              }
              // Guard IME confirmation Enter strokes before submitting inline review comments.
              event.preventDefault();
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (canSubmit) formRef.current?.requestSubmit();
            }
          }}
          className="h-auto min-h-[2.5lh] max-h-[8lh] w-full resize-none rounded-lg bg-contrast/[0.045] px-2.5 py-2 text-xs/5 text-heading outline-none transition-[background-color,box-shadow] duration-(--eta-duration-fast) [field-sizing:content] placeholder:text-muted hover:bg-contrast/[0.065] focus:bg-surface focus:ring-2 focus:ring-focus-ring-400/50"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <Button
            variant="ghost-muted"
            size="compact"
            type="button"
            onClick={onQuote}
            aria-label={t("diff:comment.quoteLinesAria")}
          >
            <TextQuote size={13} aria-hidden="true" />
            {t("diff:comment.quoteLines")}
          </Button>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost-muted" size="compact" type="button" onClick={onCancel}>
              {t("diff:comment.cancel")}
            </Button>
            <Button
              variant="default"
              size="compact"
              type="submit"
              title="↵ / ⌘↵"
              disabled={!canSubmit}
            >
              {t("diff:comment.addToChat")}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
