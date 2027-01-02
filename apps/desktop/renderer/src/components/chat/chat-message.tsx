import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { isVideoMimeType } from "@eta/core/images/types";
import { messageText } from "@eta/core/agent/message-text";
import { memo, useState } from "react";
import { FileDiff, FileText, Folder, Maximize2, Terminal } from "lucide-react";
import { EntranceAnimation, Reveal } from "@/components/ui/reveal";
import { ImageLightbox, type LightboxImageItem } from "./image-lightbox";
import { MessageMarkdown } from "./message-markdown";
import type { AgentSnapshot, SnapshotTool } from "@eta/core/agent/protocol";
import { TaskList } from "@/components/task-list";
import { MessageFooter, type MessageForkAction } from "./message-footer";
import { ThinkingMessage } from "./thinking-message";
import { isActivityMessage, wholeReply } from "./chat-messages";
import { ActivitySummary } from "./activity-summary";
import {
  thinkingStep,
  toolsPrecedeText,
  type ActivityChain,
  type ActivityView,
} from "./activity-chains";
import {
  parseComposerPrompt,
  type ParsedComposerContext,
} from "../../../../src/shared/composer-context.ts";
import { useMarkdownActions } from "@/agent/markdown-actions";
import { FileTypeIcon } from "@/components/files/file-type-icon";

function parseLineMeta(meta?: string): { line?: number; endLine?: number } {
  if (!meta) return {};
  const match = /^L(\d+)(?:-(\d+))?$/.exec(meta.trim());
  if (!match) return {};
  const line = Number.parseInt(match[1]!, 10);
  const endLine = match[2] ? Number.parseInt(match[2], 10) : undefined;
  return {
    ...(Number.isFinite(line) && line > 0 ? { line } : {}),
    ...(endLine !== undefined && Number.isFinite(endLine) && endLine >= line ? { endLine } : {}),
  };
}

function ContextChipIcon({ context }: { context: ParsedComposerContext }) {
  switch (context.kind) {
    case "folder":
      return <Folder className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
    case "diff":
      return <FileDiff className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
    case "terminal":
      return <Terminal className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
    case "pdf":
    case "pasted":
      return <FileText className="size-3.5 shrink-0 text-subtle" aria-hidden="true" />;
    case "file":
    case "text":
    case "file-ref":
      return <FileTypeIcon name={context.label} size={14} />;
  }
}

export function ChatMessage({
  message,
  tools,
  streaming = false,
  animate = true,
  activity,
  onToggleChain,
  entryId,
  durationMs,
  completedAt,
  fork,
}: {
  message: AgentSnapshot["transcript"][number]["message"];
  /** Already associated with this message, including its nested calls. */
  tools: readonly SnapshotTool[];
  streaming?: boolean;
  animate?: boolean;
  activity?: ActivityView;
  onToggleChain?: (id: string) => void;
  entryId?: number;
  durationMs?: number;
  completedAt?: number;
  fork?: MessageForkAction;
}) {
  useTranslation();
  const markdownActions = useMarkdownActions();
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  if (message.role !== "user" && message.role !== "assistant") return null;
  const rawText = messageText(message);
  const parsedUser = message.role === "user" ? parseComposerPrompt(rawText) : undefined;
  const displayText = parsedUser ? parsedUser.text : rawText;
  const text = displayText.trim() ? displayText : "";
  const contexts = parsedUser?.contexts ?? [];
  const images =
    typeof message.content === "string"
      ? []
      : message.content.filter((part) => part.type === "image");
  const lightboxImages: LightboxImageItem[] = [];
  const lightboxIndexByPart = new Map<number, number>();
  for (let index = 0; index < images.length; index++) {
    const image = images[index]!;
    if (isVideoMimeType(image.mimeType)) continue;
    const alt = t("chat:chatMessage.attachedImage", { value1: index + 1 });
    lightboxIndexByPart.set(index, lightboxImages.length);
    lightboxImages.push({
      src: `data:${image.mimeType};base64,${image.data}`,
      alt,
      title: alt,
      mimeType: image.mimeType,
    });
  }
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
  if (!text && !thinking && !images.length && !contexts.length && !tools.length) return null;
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
              {images.map((image, index) =>
                isVideoMimeType(image.mimeType) ? (
                  <video
                    key={index}
                    src={`data:${image.mimeType};base64,${image.data}`}
                    controls
                    playsInline
                    preload="metadata"
                    aria-label={t("chat:chatMessage.attachedVideo", { value1: index + 1 })}
                    className="max-h-56 max-w-full rounded-xl bg-contrast/[0.04] object-contain ring-1 ring-contrast/[0.08]"
                  />
                ) : (
                  <button
                    key={index}
                    type="button"
                    onClick={() => setPreviewIndex(lightboxIndexByPart.get(index) ?? 0)}
                    aria-label={t("chat:imageLightbox.previewImage", {
                      label: t("chat:chatMessage.attachedImage", { value1: index + 1 }),
                    })}
                    className="group relative block max-w-full cursor-zoom-in overflow-hidden rounded-xl bg-contrast/[0.04] p-0 text-left ring-1 ring-contrast/[0.08] outline-none transition-shadow duration-(--eta-duration-fast) hover:shadow-popup focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface motion-reduce:transition-none"
                  >
                    <img
                      src={`data:${image.mimeType};base64,${image.data}`}
                      alt={t("chat:chatMessage.attachedImage", { value1: index + 1 })}
                      className="block max-h-56 max-w-full object-contain"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-black/55 text-white opacity-0 ring-1 ring-white/15 backdrop-blur-md transition-opacity duration-(--eta-duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none"
                    >
                      <Maximize2 size={11.5} />
                    </span>
                  </button>
                ),
              )}
              {lightboxImages.length > 0 && (
                <ImageLightbox
                  images={lightboxImages}
                  index={previewIndex}
                  onIndexChange={setPreviewIndex}
                />
              )}
            </div>
          )}
          {contexts.length > 0 && (
            <div
              className="ml-auto flex max-w-[85%] flex-wrap justify-end gap-1.5"
              aria-label={t("chat:chatMessage.attachedContext")}
            >
              {contexts.map((context, index) => {
                const clickable =
                  Boolean(markdownActions) &&
                  Boolean(context.path) &&
                  (context.kind === "file" ||
                    context.kind === "text" ||
                    context.kind === "file-ref");
                const chipContent = (
                  <>
                    <ContextChipIcon context={context} />
                    <span className="min-w-0 truncate">{context.label}</span>
                    {context.meta && (
                      <span className="shrink-0 text-[11px] text-subtle">{context.meta}</span>
                    )}
                  </>
                );
                const tooltip = context.path ?? context.label;
                if (clickable) {
                  return (
                    <button
                      key={`${context.kind}:${context.path ?? context.label}:${index}`}
                      type="button"
                      title={tooltip}
                      onClick={() =>
                        markdownActions!.openFile({
                          workspaceId: markdownActions!.workspaceId,
                          path: context.path!,
                          ...parseLineMeta(context.meta),
                        })
                      }
                      className="inline-flex h-7 max-w-52 cursor-pointer items-center gap-1.5 rounded-lg bg-contrast/[0.045] px-2 text-xs text-heading outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.08] focus-visible:ring-2 focus-visible:ring-focus-ring-400/70 motion-reduce:transition-none"
                    >
                      {chipContent}
                    </button>
                  );
                }
                return (
                  <span
                    key={`${context.kind}:${context.path ?? context.label}:${index}`}
                    title={tooltip}
                    className="inline-flex h-7 max-w-52 items-center gap-1.5 rounded-lg bg-contrast/[0.045] px-2 text-xs text-heading"
                  >
                    {chipContent}
                  </span>
                );
              })}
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
                  <MessageFooter
                    text={messageText(wholeReply(message))}
                    usage={message.usage}
                    durationMs={durationMs}
                    completedAt={completedAt}
                    entryId={entryId}
                    fork={entryId !== undefined ? fork : undefined}
                  />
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
    <article className="eta-prose" data-quote-source>
      <MessageMarkdown text={text} />
    </article>
  );
});
