import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { OperationResult, SnapshotResponse } from "../agent/protocol.ts";

/** HTTP admission namespaces requests internally; observations return the caller's original identity. */
function messageRequestId(requestId: string, prefix: string) {
  return requestId.startsWith(prefix) ? requestId.slice(prefix.length) : requestId;
}

function hasContinuationSignature(message: AssistantMessage): boolean {
  for (const part of message.content) {
    if (part.type === "thinking" && Object.hasOwn(part, "thinkingSignature")) return true;
    if (part.type === "toolCall" && Object.hasOwn(part, "thoughtSignature")) return true;
  }
  return false;
}

function displayMessage(message: AssistantMessage): AssistantMessage {
  if (!hasContinuationSignature(message)) return message;
  return {
    ...message,
    content: message.content.map((part) => {
      if (part.type === "thinking" && Object.hasOwn(part, "thinkingSignature")) {
        const content = { ...part };
        delete content.thinkingSignature;
        return content;
      }
      if (part.type === "toolCall" && Object.hasOwn(part, "thoughtSignature")) {
        const content = { ...part };
        delete content.thoughtSignature;
        return content;
      }
      // textSignature carries display phase metadata used to distinguish progress and final text.
      return part;
    }),
  };
}

/** Operation polling is a display boundary too; keep the original receipt and messages in Core. */
export function displayOperation(operation: OperationResult): OperationResult {
  return {
    ...operation,
    messages: operation.messages.map((message) =>
      message.role === "assistant" ? displayMessage(message) : message,
    ),
  };
}

/** Provider continuation signatures stay in Core; clients only need display content. */
export function displaySnapshot<T extends SnapshotResponse>(response: T, prefix: string): T {
  const snapshot = response.snapshot;
  let queuedInputs = snapshot.queuedInputs;
  if (
    queuedInputs &&
    prefix.length > 0 &&
    queuedInputs.some((input) => input.requestId?.startsWith(prefix))
  ) {
    queuedInputs = queuedInputs.map((input) =>
      input.requestId?.startsWith(prefix)
        ? { ...input, requestId: messageRequestId(input.requestId, prefix) }
        : input,
    );
  }
  let transcript = snapshot.transcript;
  let transcriptChanged = false;
  for (let i = 0; i < transcript.length; i++) {
    const entry = transcript[i]!;
    const stripRequestId = prefix.length > 0 && entry.requestId?.startsWith(prefix) === true;
    const nextMessage =
      entry.message.role === "assistant" ? displayMessage(entry.message) : entry.message;
    if (stripRequestId || nextMessage !== entry.message) {
      if (!transcriptChanged) {
        transcript = transcript.slice();
        transcriptChanged = true;
      }
      transcript[i] = {
        ...entry,
        ...(stripRequestId ? { requestId: messageRequestId(entry.requestId!, prefix) } : {}),
        message: nextMessage,
      };
    }
  }
  const streamingMessage = snapshot.operation?.streamingMessage;
  const nextStreaming = streamingMessage ? displayMessage(streamingMessage) : undefined;
  const operation =
    snapshot.operation && nextStreaming && nextStreaming !== streamingMessage
      ? { ...snapshot.operation, streamingMessage: nextStreaming }
      : snapshot.operation;
  if (
    queuedInputs === snapshot.queuedInputs &&
    transcript === snapshot.transcript &&
    operation === snapshot.operation
  ) {
    return response;
  }
  return {
    ...response,
    snapshot: {
      ...snapshot,
      ...(queuedInputs !== undefined ? { queuedInputs } : {}),
      transcript,
      operation,
    },
  };
}
