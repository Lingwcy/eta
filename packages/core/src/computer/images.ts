import { createHash } from "node:crypto";
import type { ImageContent, Message } from "@earendil-works/pi-ai";

const digests = new WeakMap<ImageContent, string>();
export function computerImageDigest(image: ImageContent) {
  let digest = digests.get(image);
  if (!digest) {
    digest = createHash("sha256")
      .update(image.mimeType)
      .update(":")
      .update(image.data)
      .digest("hex");
    digests.set(image, digest);
  }
  return digest;
}

export function computerImageDigests(details: unknown): string[] {
  if (
    !details ||
    typeof details !== "object" ||
    !("computerImages" in details) ||
    !Array.isArray(details.computerImages)
  )
    return [];
  return details.computerImages.filter(
    (value): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value),
  );
}

/** Bound only identified desktop observations in model input; durable history and other images stay intact. */
export function boundComputerImages(messages: readonly Message[], maximum = 4): readonly Message[] {
  let remaining = Math.max(0, maximum);
  const result = [...messages];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== "toolResult") continue;
    const identified = new Set(computerImageDigests(message.details));
    if (!identified.size) continue;
    const keep = message.content.map(() => true);
    for (let part = message.content.length - 1; part >= 0; part--) {
      const content = message.content[part]!;
      if (content.type !== "image" || !identified.has(computerImageDigest(content))) continue;
      if (remaining > 0) remaining--;
      else keep[part] = false;
    }
    if (keep.some((value) => !value))
      result[index] = { ...message, content: message.content.filter((_value, part) => keep[part]) };
  }
  return result;
}

const ELIDED =
  "[Earlier accessibility tree omitted; its frame is no longer valid. Observe for the current state.]";

/** Results that carry a page or window tree: the tool, its text field and its `details` marker. */
const TREES = {
  computer: { field: "accessibility", marker: "computerTree" },
  browser: { field: "snapshot", marker: "browserTree" },
} as const;

/**
 * Drop superseded trees once they dominate the context. Updates only make sense after the full
 * tree they follow, so the cut is always the latest full tree. It moves only when a new one
 * arrives, which keeps the prompt prefix stable between ordinary steps.
 */
export function boundComputerTrees(
  messages: readonly Message[],
  maximum = 96_000,
): readonly Message[] {
  return (["computer", "browser"] as const).reduce(
    (current, tool) => boundTrees(current, tool, maximum),
    messages,
  );
}

function boundTrees(
  messages: readonly Message[],
  tool: keyof typeof TREES,
  maximum: number,
): readonly Message[] {
  const { field, marker } = TREES[tool];
  let total = 0;
  let latest = -1;
  const trees = messages.map((message, index) => {
    if (message.role !== "toolResult" || message.toolName !== tool) return false;
    const details: unknown = message.details;
    if (!details || typeof details !== "object" || !(marker in details)) return false;
    for (const part of message.content) if (part.type === "text") total += part.text.length;
    if ((details as Record<string, unknown>)[marker] === "full") latest = index;
    return true;
  });
  if (total <= maximum) return messages;
  return messages.map((message, index) => {
    if (!trees[index] || index >= latest || message.role !== "toolResult") return message;
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type !== "text") return part;
        try {
          const value: unknown = JSON.parse(part.text);
          if (!value || typeof value !== "object" || !(field in value)) return part;
          return { ...part, text: JSON.stringify({ ...value, [field]: ELIDED }) };
        } catch {
          return part;
        }
      }),
    };
  });
}
