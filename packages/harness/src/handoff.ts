import type { Message } from "@earendil-works/pi-ai";

const MAX_HANDOFF_CHARS = 12_000;
const MAX_HANDOFF_MESSAGES = 12;

export interface HarnessPromptContext {
  readonly systemPrompt?: string;
  readonly messages: readonly Message[];
}

function extractMessageText(message: Message): string {
  if (typeof message.content === "string") return message.content.trim();
  if (!Array.isArray(message.content)) return "";
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
      parts.push(block.text.trim());
    }
  }
  return parts.join("\n");
}

/** Returns true when the latest user message carries image attachments that CLI text prompts cannot forward. */
export function latestUserHasImageContent(context: HarnessPromptContext): boolean {
  for (let i = context.messages.length - 1; i >= 0; i--) {
    const msg = context.messages[i];
    if (msg?.role !== "user") continue;
    if (!Array.isArray(msg.content)) return false;
    return msg.content.some((block) => block.type === "image");
  }
  return false;
}

function extractSystemText(context: HarnessPromptContext): string {
  const parts: string[] = [];
  if (context.systemPrompt?.trim()) parts.push(context.systemPrompt.trim());
  for (const msg of context.messages) {
    if (msg.role === "system") {
      const text = extractMessageText(msg);
      if (text) parts.push(text);
    }
  }
  return parts.join("\n\n");
}

/**
 * Extract the prompt to send to a native CLI harness.
 * - When resuming an existing native session, sends only the latest user message.
 * - When starting a fresh native session on a thread that already has prior turns
 *   (e.g. user switched from Eta to Antigravity mid-chat), prepends a concise handoff summary.
 */
export function buildHarnessPrompt(
  context: HarnessPromptContext,
  options: { hasNativeSession: boolean; ephemeral?: boolean },
): string {
  const messages = context.messages;
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      lastUserIndex = i;
      break;
    }
  }

  const latestPrompt = lastUserIndex >= 0 ? extractMessageText(messages[lastUserIndex]!) : "";

  if (options.ephemeral) {
    const sys = extractSystemText(context);
    if (sys && latestPrompt) return `${sys}\n\n${latestPrompt}`;
    return latestPrompt || sys || "";
  }

  if (options.hasNativeSession || lastUserIndex <= 0) {
    return latestPrompt;
  }

  // Mid-thread handoff: include recent prior user/assistant turns cleanly.
  const prior = messages
    .slice(0, lastUserIndex)
    .filter((msg) => msg.role === "user" || msg.role === "assistant")
    .slice(-MAX_HANDOFF_MESSAGES)
    .map((msg) => {
      const text = extractMessageText(msg);
      if (!text) return "";
      const role = msg.role === "user" ? "User" : "Assistant";
      return `${role}: ${text}`;
    })
    .filter(Boolean);

  if (prior.length === 0) return latestPrompt;

  let historyText = prior.join("\n\n");
  if (historyText.length > MAX_HANDOFF_CHARS) {
    historyText = `...\n${historyText.slice(-MAX_HANDOFF_CHARS)}`;
  }

  return [
    "Previous conversation context from this Eta thread (continue naturally from here):",
    historyText,
    "---",
    "Latest user request:",
    latestPrompt,
  ].join("\n\n");
}
