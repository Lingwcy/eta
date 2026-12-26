import { t } from "@/i18n";
import { messageText } from "@eta/core/agent/message-text";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import { parseComposerPrompt } from "../../../../src/shared/composer-context.ts";

export interface ChatTurn {
  id: string;
  title: string;
  preview: string;
}

/** One tick per user turn; tool rounds stay within that turn's preview. */
export function getChatTurns(
  messages: readonly Pick<AgentSnapshot["transcript"][number], "id" | "message">[],
): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const { id, message } of messages) {
    const text = messageText(message);
    if (message.role === "user") {
      const parsed = parseComposerPrompt(text);
      const chipFallback = parsed.contexts.map((item) => item.label).join(", ");
      turns.push({
        id,
        title: parsed.text.trim() || chipFallback || t("chat:chatTurns.messageWithAttachments"),
        preview: "",
      });
    } else if (text && turns.length) {
      const turn = turns[turns.length - 1];
      if (turn) turn.preview = `${turn.preview}${turn.preview ? "\n" : ""}${text}`.slice(0, 500);
    }
  }
  return turns;
}

export function getActiveTurn(positions: { id: string; top: number }[], readingLine: number) {
  return positions.findLast(({ top }) => top <= readingLine)?.id ?? positions[0]?.id;
}
