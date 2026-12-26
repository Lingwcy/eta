import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Textarea } from "@/components/ui/textarea";
import type { PromptTextareaProps } from "./types";

export function PromptTextarea({
  value,
  onChange,
  onSubmit,
  textareaRef,
  onCaretChange,
  onBeforeKeyDown,
  onKeyUp,
  onBlur,
  allowFollowUp = false,
  placeholder = "Hi, what do you need today?",
  disabled = false,
  readOnly = false,
  minRows = 2,
  className,
}: PromptTextareaProps) {
  useTranslation();

  const emitCaret = (target: HTMLTextAreaElement) => {
    onCaretChange?.(target.selectionStart ?? target.value.length);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Guard all keyboard interception while an IME composition session is active.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (onBeforeKeyDown?.(e) === true || e.defaultPrevented) return;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.ctrlKey &&
      (!e.metaKey || allowFollowUp) &&
      !e.altKey
    ) {
      e.preventDefault();
      if (!disabled) {
        onSubmit(e.metaKey ? "followUp" : undefined);
      }
    }
  };

  return (
    <div className="w-full">
      <Textarea
        ref={textareaRef}
        rows={minRows}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(e) => {
          onChange(e.target.value);
          emitCaret(e.target);
        }}
        onSelect={(e) => emitCaret(e.currentTarget)}
        onClick={(e) => emitCaret(e.currentTarget)}
        onKeyDown={handleKeyDown}
        onKeyUp={(e) => {
          onKeyUp?.(e);
          emitCaret(e.currentTarget);
        }}
        onBlur={onBlur}
        placeholder={placeholder}
        className={className}
        aria-label={t("chat:promptTextarea.promptMessageInput")}
      />
    </div>
  );
}
