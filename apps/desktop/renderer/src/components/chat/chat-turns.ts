import { t } from "@/i18n";
import { messageText } from "@eta/core/agent/message-text";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import { parseComposerPrompt } from "../../../../src/shared/composer-context.ts";

export interface ChatTurn {
  id: string;
  title: string;
  preview: string;
}

type TurnMessage = AgentSnapshot["transcript"][number]["message"];

const parsedUserTitleCache = new WeakMap<TurnMessage, string | null>();

function userTurnTitle(message: TurnMessage): string {
  const cached = parsedUserTitleCache.get(message);
  if (cached !== undefined) {
    return cached ?? t("chat:chatTurns.messageWithAttachments");
  }
  const parsed = parseComposerPrompt(messageText(message));
  const chipFallback = parsed.contexts.map((item) => item.label).join(", ");
  const resolved = parsed.text.trim() || chipFallback || null;
  parsedUserTitleCache.set(message, resolved);
  return resolved ?? t("chat:chatTurns.messageWithAttachments");
}

/** One tick per user turn; tool rounds stay within that turn's preview. */
export function getChatTurns(
  messages: readonly Pick<AgentSnapshot["transcript"][number], "id" | "message">[],
): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const { id, message } of messages) {
    if (message.role === "user") {
      turns.push({
        id,
        title: userTurnTitle(message),
        preview: "",
      });
    } else if (turns.length) {
      const turn = turns[turns.length - 1];
      if (turn && turn.preview.length < 500) {
        const text = messageText(message);
        if (text) turn.preview = `${turn.preview}${turn.preview ? "\n" : ""}${text}`.slice(0, 500);
      }
    }
  }
  return turns;
}

export function getActiveTurn(positions: { id: string; top: number }[], readingLine: number) {
  return positions.findLast(({ top }) => top <= readingLine)?.id ?? positions[0]?.id;
}
