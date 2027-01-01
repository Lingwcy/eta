import type { ChatEntry } from "./chat-messages";

/** Distance (px) from the bottom before showing the floating jump-to-bottom button. */
export const SCROLL_BOTTOM_SHOW_DISTANCE = 96;

/** Distance (px) from the bottom at which the button hides, matching virtualizer end-follow. */
export const SCROLL_BOTTOM_HIDE_DISTANCE = 24;

export interface ScrollMetrics {
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly scrollTop: number;
}

/** Returns remaining scrollable pixels below the viewport, clamped to zero. */
export function viewportDistanceFromEnd(viewport: ScrollMetrics | null): number {
  if (!viewport) return 0;
  const { scrollHeight, clientHeight, scrollTop } = viewport;
  if (
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(clientHeight) ||
    !Number.isFinite(scrollTop)
  ) {
    return 0;
  }
  return Math.max(0, scrollHeight - clientHeight - scrollTop);
}

/** Computes next button visibility with hysteresis so boundary jiggle does not flicker. */
export function nextScrollBottomVisibility({
  visible,
  distanceFromEnd,
  hasMessages,
  settled,
}: {
  readonly visible: boolean;
  readonly distanceFromEnd: number;
  readonly hasMessages: boolean;
  readonly settled: boolean;
}): boolean {
  if (!hasMessages || !settled || !Number.isFinite(distanceFromEnd)) return false;
  return visible
    ? distanceFromEnd > SCROLL_BOTTOM_HIDE_DISTANCE
    : distanceFromEnd > SCROLL_BOTTOM_SHOW_DISTANCE;
}

/**
 * Lightweight O(1) signature of the raw transcript tail so newly appended or streamed output
 * triggers the unread cue while toggling folded historical activity chains does not.
 */
export function transcriptOutputFingerprint(entries: readonly ChatEntry[]): string {
  const count = entries.length;
  if (count === 0) return "";
  const last = entries[count - 1]!;
  const content = last.message.content;
  let contentSize = 0;
  if (typeof content === "string") {
    contentSize = content.length;
  } else {
    contentSize = content.length;
    for (const part of content) {
      if (part.type === "text") contentSize += part.text.length;
      else if (part.type === "thinking") contentSize += part.thinking.length;
      else if (part.type === "toolCall") contentSize += part.id.length + part.name.length;
      else if (part.type === "image") contentSize += part.data.length;
    }
  }
  return `${count}:${last.id}:${last.streaming ? 1 : 0}:${last.message.role}:${contentSize}`;
}
