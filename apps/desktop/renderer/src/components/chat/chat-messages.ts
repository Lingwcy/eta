import {
  HARNESS_TOOL_META_KEY,
  isExternalHarnessProvider,
  type HarnessToolMeta,
} from "@eta/harness/types";
import { inputMessageId, submittedMessages, type SubmittedInput } from "@/agent/submitted-inputs";
import { messageText } from "@eta/core/agent/message-text";
import type { AgentSnapshot } from "@eta/core/agent/protocol";

type AssistantMessage = Extract<
  AgentSnapshot["transcript"][number]["message"],
  { role: "assistant" }
>;

const splitReplies = new WeakMap<AssistantMessage, readonly AssistantMessage[]>();
const wholeReplies = new WeakMap<AssistantMessage, AssistantMessage>();

/** The complete reply behind one displayed part of it. */
export const wholeReply = (message: AssistantMessage) => wholeReplies.get(message) ?? message;

const isVisibleText = (part: AssistantMessage["content"][number]) =>
  (part.type === "text" && Boolean(part.text.trim())) ||
  (part.type === "thinking" && Boolean(part.thinking.trim()));

/**
 * A local agent runs its tools inside one response, so a single message can hold a whole turn.
 * It is shown as the messages Eta's own agent would have written: prose, then the steps after it.
 */
function splitReply(message: AssistantMessage): readonly AssistantMessage[] {
  if (!isExternalHarnessProvider(message.provider)) return [message];
  const cached = splitReplies.get(message);
  if (cached) return cached;
  const calls = new Map(
    message.content.flatMap((part) => (part.type === "toolCall" ? [[part.id, part] as const] : [])),
  );
  const parentOf = (id: string) => {
    const meta = calls.get(id)?.arguments[HARNESS_TOOL_META_KEY] as
      | Partial<HarnessToolMeta>
      | undefined;
    return meta?.parentCallId && calls.has(meta.parentCallId) ? meta.parentCallId : undefined;
  };
  const parts: AssistantMessage["content"][] = [[]];
  for (const part of message.content) {
    // A child's calls are listed under its parent, wherever they happened.
    if (part.type === "toolCall" && parentOf(part.id)) continue;
    const current = parts.at(-1)!;
    const starts =
      isVisibleText(part) &&
      current.some(
        (item) =>
          item.type === "toolCall" ||
          (part.type === "thinking" && item.type === "text" && isVisibleText(item)),
      );
    if (starts) parts.push([part]);
    else current.push(part);
  }
  let result: readonly AssistantMessage[] = [message];
  if (parts.length > 1) {
    const footer = parts.findLastIndex((content) =>
      content.some((part) => part.type === "text" && part.text.trim()),
    );
    result = parts.map((content, index) => {
      const shown: AssistantMessage = {
        ...message,
        content,
        // Only the end of the reply carries its actions and usage.
        ...(index === footer ? {} : { stopReason: "toolUse" as const }),
      };
      wholeReplies.set(shown, message);
      return shown;
    });
  }
  splitReplies.set(message, result);
  return result;
}

export interface ChatEntry {
  id: string;
  /** The transcript entry this comes from; the parts of one reply share it. */
  sourceId: string;
  message: AgentSnapshot["transcript"][number]["message"];
  streaming: boolean;
  durationMs?: number;
  completedAt?: number;
}

/** Streaming and saved responses share a key so saving never replays their entrance. */
export function getChatMessages(
  snapshot?: AgentSnapshot,
  submittedInputs: readonly SubmittedInput[] = [],
) {
  const entries =
    snapshot?.transcript.filter(
      ({ message }) => message.role === "user" || message.role === "assistant",
    ) ?? [];
  const streaming = snapshot?.operation?.streamingMessage;
  const last = entries.at(-1)?.message;
  const saved =
    last?.role === "assistant" &&
    last.timestamp === streaming?.timestamp &&
    last.provider === streaming.provider &&
    last.model === streaming.model;
  const messages = entries.map(({ id, message, requestId, durationMs, completedAt }) => ({
    id: requestId === undefined ? id : inputMessageId(requestId),
    sourceId: id,
    message,
    streaming: false,
    durationMs,
    completedAt,
  }));
  if (streaming && !saved)
    messages.push({
      id: "streaming",
      sourceId: "streaming",
      message: streaming,
      streaming:
        snapshot.operation?.status === "running" &&
        !snapshot.recoveryRequired &&
        !snapshot.faulted &&
        !snapshot.operation.retry &&
        !snapshot.operation.deferred,
      durationMs: undefined,
      completedAt: undefined,
    });
  messages.push(
    ...submittedMessages(snapshot, submittedInputs).map((entry) => ({
      ...entry,
      sourceId: entry.id,
      durationMs: undefined,
      completedAt: undefined,
    })),
  );
  const occurrences = new Map<string, number>();
  return messages
    .filter(
      ({ message }) =>
        message.role !== "assistant" ||
        message.content.some(
          (part) =>
            part.type === "toolCall" ||
            (part.type === "text" && part.text.trim()) ||
            (part.type === "thinking" && part.thinking.trim()),
        ),
    )
    .flatMap(({ id, message, streaming, sourceId, durationMs, completedAt }): ChatEntry[] => {
      if (message.role !== "assistant") return [{ id, message, streaming, sourceId }];
      const identity = `assistant:${message.timestamp}:${message.provider}:${message.model}`;
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);
      return splitReply(message).map((part, index, all) => ({
        id: `${identity}:${occurrence}${index ? `:${index}` : ""}`,
        message: part,
        streaming: streaming && index === all.length - 1,
        sourceId,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(completedAt !== undefined ? { completedAt } : {}),
      }));
    });
}

type TranscriptMessage = AgentSnapshot["transcript"][number]["message"];

const EMPTY_CALL_IDS: readonly string[] = [];

export function messageToolCallIds(message: TranscriptMessage): readonly string[] {
  if (message.role !== "assistant") return EMPTY_CALL_IDS;
  let ids: string[] | undefined;
  for (const part of message.content) {
    if (part.type === "toolCall") {
      if (!ids) ids = [part.id];
      else ids.push(part.id);
    }
  }
  return ids ?? EMPTY_CALL_IDS;
}

function hasThinking(message: TranscriptMessage) {
  return (
    message.role === "assistant" &&
    message.content.some((part) => part.type === "thinking" && part.thinking.trim())
  );
}

function hasNarrativeOrMedia(message: TranscriptMessage) {
  const hasImages =
    typeof message.content !== "string" && message.content.some((part) => part.type === "image");
  return hasImages || messageText(message).trim().length > 0;
}

function hasToolCalls(message: TranscriptMessage) {
  return message.role === "assistant" && message.content.some((part) => part.type === "toolCall");
}

/** Thinking and tool-only responses form one compact activity sequence. */
export function isActivityMessage(message: TranscriptMessage) {
  return (
    message.role === "assistant" &&
    (hasThinking(message) || hasToolCalls(message)) &&
    !hasNarrativeOrMedia(message)
  );
}
