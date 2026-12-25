import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { messageText } from "@eta/core/agent/message-text";
import { memo } from "react";
import { EntranceAnimation, Reveal } from "@/components/ui/reveal";
import { MessageMarkdown } from "./message-markdown";
import type { AgentSnapshot, SnapshotTool } from "@eta/core/agent/protocol";
import { TaskList } from "@/components/task-list";
import { MessageUsage } from "./message-usage";
import { ThinkingMessage } from "./thinking-message";
import { isActivityMessage } from "./chat-messages";
import { ActivitySummary } from "./activity-summary";
import {
  thinkingStep,
  toolsPrecedeText,
  type ActivityChain,
  type ActivityView,
} from "./activity-chains";

export function ChatMessage({
  message,
  tools,
  streaming = false,
  animate = true,
  activity,
  onToggleChain,
}: {
  message: AgentSnapshot["transcript"][number]["message"];
  /** Already associated with this message, including its nested calls. */
  tools: readonly SnapshotTool[];
  streaming?: boolean;
  animate?: boolean;
  activity?: ActivityView;
  onToggleChain?: (id: string) => void;
}) {
  useTranslation();
  if (message.role !== "user" && message.role !== "assistant") return null;
  const rawText = messageText(message);
  const text = rawText.trim() ? rawText : "";
  const images =
    typeof message.content === "string"
      ? []
      : message.content.filter((part) => part.type === "image");
  const thinking =
    message.role === "assistant"
      ? message.content
          .filter((part) => part.type === "thinking")
          .map((part) => part.thinking)
          .filter((text) => text.trim())
          .join("\n\n")
      : "";
  const toolsBeforeText = tools.length > 0 && toolsPrecedeText(message);
  const summary = (chain?: ActivityChain) =>
    chain && onToggleChain && <ActivitySummary chain={chain} onToggle={onToggleChain} />;
  if (!text && !thinking && !images.length && !tools.length) return null;
  return (
    <EntranceAnimation value={animate}>
      <Reveal entrance={message.role === "user" ? "send" : "rise"}>
        <div
          className={isActivityMessage(message) ? "flex flex-col gap-0.5" : "flex flex-col gap-3"}
        >
          {summary(activity?.before)}
          {thinking && !activity?.hidden.has(thinkingStep) && (
            <ThinkingMessage
              text={thinking}
              active={
                streaming &&
                message.role === "assistant" &&
                message.content.at(-1)?.type === "thinking"
              }
            />
          )}
          {toolsBeforeText && <TaskList tools={tools} hidden={activity?.hidden} />}
          {images.length > 0 && (
            <div className="ml-auto flex max-w-[85%] flex-wrap justify-end gap-2">
              {images.map((image, index) => (
                <img
                  key={index}
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt={t("chat:chatMessage.attachedImage", { value1: index + 1 })}
                  className="max-h-56 max-w-full rounded-[12px] border border-border object-contain"
                />
              ))}
            </div>
          )}
          {text &&
            (message.role === "user" ? (
              <article className="ml-auto max-w-[85%] rounded-[18px] bg-surface-subtle px-4 py-2.5 text-sm/6 text-heading whitespace-pre-wrap break-words">
                {text}
              </article>
            ) : (
              <div className="flex flex-col gap-2.5">
                <MarkdownMessage text={text} />
                {(message.stopReason === "stop" || message.stopReason === "length") && (
                  <MessageUsage usage={message.usage} />
                )}
              </div>
            ))}
          {summary(activity?.after)}
          {tools.length > 0 && !toolsBeforeText && (
            <TaskList tools={tools} hidden={activity?.hidden} />
          )}
        </div>
      </Reveal>
    </EntranceAnimation>
  );
}

export const MarkdownMessage = memo(function MarkdownMessage({ text }: { text: string }) {
  return (
    <article className="eta-prose">
      <MessageMarkdown text={text} />
    </article>
  );
});
