import { inputMessageId, submittedMessages, type SubmittedInput } from "@/agent/submitted-inputs";
import { messageText } from "@eta/core/agent/message-text";
import type { AgentSnapshot } from "@eta/core/agent/protocol";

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
    .map(({ id, message, streaming, sourceId, durationMs, completedAt }) => {
      if (message.role !== "assistant") return { id, message, streaming, sourceId };
      const identity = `assistant:${message.timestamp}:${message.provider}:${message.model}`;
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);
      return {
        id: `${identity}:${occurrence}`,
        message,
        streaming,
        sourceId,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(completedAt !== undefined ? { completedAt } : {}),
      };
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
