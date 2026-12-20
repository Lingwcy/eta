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

export function ChatMessage({
  message,
  tools,
  streaming = false,
  animate = true,
}: {
  message: AgentSnapshot["transcript"][number]["message"];
  /** Already associated with this message, including its nested calls. */
  tools: readonly SnapshotTool[];
  streaming?: boolean;
  animate?: boolean;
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
  const firstToolIndex =
    message.role === "assistant"
      ? message.content.findIndex((part) => part.type === "toolCall")
      : -1;
  const firstTextIndex =
    message.role === "assistant"
      ? message.content.findIndex((part) => part.type === "text" && part.text.trim())
      : -1;
  const toolsBeforeText =
    tools.length > 0 &&
    firstToolIndex >= 0 &&
    firstTextIndex >= 0 &&
    firstToolIndex < firstTextIndex;
  if (!text && !thinking && !images.length && !tools.length) return null;
  return (
    <EntranceAnimation value={animate}>
      <Reveal>
        <div
          className={isActivityMessage(message) ? "flex flex-col gap-0.5" : "flex flex-col gap-3"}
        >
          {thinking && (
            <ThinkingMessage
              text={thinking}
              active={
                streaming &&
                message.role === "assistant" &&
                message.content.at(-1)?.type === "thinking"
              }
            />
          )}
          {toolsBeforeText && <TaskList tools={tools} />}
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
              <article className="ml-auto max-w-[85%] rounded-[14px] border border-border/70 bg-surface-soft px-3.5 py-2.5 text-sm/6 whitespace-pre-wrap break-words">
                {text}
              </article>
            ) : (
              <div className="flex flex-col gap-1">
                <MarkdownMessage text={text} />
                {(message.stopReason === "stop" || message.stopReason === "length") && (
                  <MessageUsage usage={message.usage} />
                )}
              </div>
            ))}
          {tools.length > 0 && !toolsBeforeText && <TaskList tools={tools} />}
        </div>
      </Reveal>
    </EntranceAnimation>
  );
}

export const MarkdownMessage = memo(function MarkdownMessage({ text }: { text: string }) {
  return (
    <article className="text-sm/7 break-words [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-5 [&>*:last-child]:mb-0">
      <MessageMarkdown text={text} />
    </article>
  );
});
