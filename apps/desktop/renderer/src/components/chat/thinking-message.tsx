import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Brain, ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import {
  ScrollAreaRoot,
  ScrollAreaViewport,
  ScrollAreaContent,
  ScrollAreaScrollbar,
} from "@/components/ui/scroll-area";
import { useScrollFollow } from "./use-scroll-follow";
import { useMessageExpansion } from "./chat-message-state";

/** Live thinking previews its newest paragraph; once saved, the opening line names the thought. */
function thinkingPreview(text: string, active: boolean) {
  const trimmed = text.trim();
  const from = active ? trimmed.split(/\n\s*\n/).at(-1)! : trimmed;
  return from.split(/\r\n|\r|\n/, 1)[0]!.replace(/^#{1,6}\s+|\*\*/g, "");
}

/** Keeps the chosen open state when a streamed thought becomes saved history. */
export function ThinkingMessage({ text, active }: { text: string; active: boolean }) {
  useTranslation();
  const [open, setOpen] = useMessageExpansion("thinking");
  const preview = thinkingPreview(text, active) || t("chat:thinkingMessage.thinkingContent2");
  const title = open ? t("chat:thinkingMessage.thinkingContent2") : preview;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="group/think -mx-2">
      <CollapsibleTrigger
        variant="ghost-muted"
        size="menu-item"
        title={title}
        aria-label={`${title} · ${t("chat:thinkingMessage.thinkingContent", {
          value1: open ? t("chat:thinkingMessage.collapse") : t("chat:thinkingMessage.expand"),
        })}`}
      >
        <Brain size={14} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <ChevronRight
          size={12.5}
          aria-hidden="true"
          className={cn(
            "shrink-0 transition-[transform,opacity] duration-(--eta-duration-fast) motion-reduce:transition-none",
            open
              ? "rotate-90 opacity-65"
              : "opacity-0 group-hover/think:opacity-65 group-focus-within/think:opacity-65",
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ThinkingOutput text={text} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Expanded thinking follows new output until the reader scrolls upward. */
function ThinkingOutput({ text }: { text: string }) {
  useTranslation();
  const scroll = useScrollFollow();
  return (
    <div className="mt-0.5 mr-2 ml-[15px] border-l border-contrast/[0.08] pl-3.5 text-subtle">
      <ScrollAreaRoot className="max-h-60">
        <ScrollAreaViewport
          ref={scroll.viewport}
          onScroll={scroll.onScroll}
          overscroll="auto"
          className="max-h-60"
          role="region"
          aria-label={t("chat:thinkingMessage.thinkingContent2")}
        >
          <ScrollAreaContent ref={scroll.content}>
            <div className="py-1 text-xs/5 whitespace-pre-wrap break-words">{text}</div>
          </ScrollAreaContent>
        </ScrollAreaViewport>
        <ScrollAreaScrollbar />
      </ScrollAreaRoot>
    </div>
  );
}
