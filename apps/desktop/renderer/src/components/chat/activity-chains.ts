import type { SnapshotTool } from "@eta/core/agent/protocol";
import { messageText } from "@eta/core/agent/message-text";
import { toolRows } from "@/components/task-list/tool-rows";
import type { getChatMessages } from "./chat-messages";

type ChatEntry = ReturnType<typeof getChatMessages>[number];
type ChatMessage = ChatEntry["message"];

/** Steps left on screen while a chain is still the newest thing in the chat. */
const liveSteps = 4;
/** A finished chain shorter than this reads faster open than behind a summary. */
const foldFrom = 4;

export const thinkingStep = "thinking";

export interface ActivityChain {
  id: string;
  open: boolean;
  /** Every step, including those on screen, so the count never changes when folding. */
  steps: number;
  failed: number;
  /** Tool names in order of first use. */
  kinds: readonly { name: string; count: number }[];
}

/** What one message shows of the chains passing through it. */
export interface ActivityView {
  hidden: ReadonlySet<string>;
  /** Summary placed before the steps above this message's text. */
  before?: ActivityChain;
  /** Summary placed before the steps below this message's text. */
  after?: ActivityChain;
  startsWithActivity: boolean;
  endsWithActivity: boolean;
}

interface Step {
  key: string;
  tool?: SnapshotTool;
}

interface ChainPart {
  entry: ChatEntry;
  slot: "before" | "after";
  steps: readonly Step[];
}

function hasThinking(message: ChatMessage) {
  return (
    message.role === "assistant" &&
    message.content.some((part) => part.type === "thinking" && part.thinking.trim())
  );
}

function hasNarrative(message: ChatMessage) {
  return (
    message.role !== "assistant" ||
    message.content.some((part) => (part.type as string) === "image") ||
    messageText(message).trim().length > 0
  );
}

/** Tools called before any text are shown above it; everything else follows the text. */
export function toolsPrecedeText(message: ChatMessage) {
  if (message.role !== "assistant") return false;
  const tool = message.content.findIndex((part) => part.type === "toolCall");
  const text = message.content.findIndex((part) => part.type === "text" && part.text.trim());
  return tool >= 0 && text >= 0 && tool < text;
}

/** Results the user must act on, or came to see, are never folded away. */
function staysVisible({ tool }: Step) {
  return Boolean(
    tool &&
    (tool.status === "running" ||
      tool.status === "waiting" ||
      tool.toolName === "schedule" ||
      tool.result?.content.some((part) => part.type === "image")),
  );
}

/**
 * Joins the thinking and tool calls between two pieces of prose into one chain. The newest chain
 * keeps its last steps on screen; once something follows it, only its summary remains.
 */
export function foldActivity(
  entries: readonly ChatEntry[],
  toolsFor: (entry: ChatEntry) => readonly SnapshotTool[],
  {
    openChains,
    isExpanded,
  }: {
    openChains: ReadonlySet<string>;
    /** Steps whose details the reader opened stay where they are. */
    isExpanded: (entryId: string, step: string) => boolean;
  },
) {
  const views = new Map<string, ActivityView>();
  const hiddenEntries = new Set<string>();
  let chain: ChainPart[] = [];

  const finish = (followed: boolean) => {
    const parts = chain;
    chain = [];
    const first = parts[0];
    if (!first) return;
    const steps = parts.flatMap((part) => part.steps.map((step) => ({ ...step, part })));
    const candidates = followed
      ? steps.length >= foldFrom
        ? steps
        : []
      : steps.slice(0, -liveSteps);
    const foldable = candidates.filter(
      (step) => !staysVisible(step) && !isExpanded(step.part.entry.id, step.key),
    );
    // A summary standing in for a single row would save nothing.
    const summarized = foldable.length > 1;
    const id = `${first.entry.id}:${first.slot}`;
    const open = openChains.has(id);
    const hidden = new Set(summarized && !open ? foldable : []);
    if (summarized) {
      const kinds = new Map<string, number>();
      for (const { tool } of steps)
        if (tool) kinds.set(tool.toolName, (kinds.get(tool.toolName) ?? 0) + 1);
      views.set(first.entry.id, {
        ...view(first.entry.id),
        [first.slot]: {
          id,
          open,
          steps: steps.length,
          failed: steps.filter(({ tool }) => tool?.status === "settled" && tool.isError).length,
          kinds: [...kinds].map(([name, count]) => ({ name, count })),
        } satisfies ActivityChain,
      });
    }
    for (const part of parts) {
      const removed = steps.filter((step) => step.part === part && hidden.has(step));
      const current = view(part.entry.id);
      const visible = Boolean(current[part.slot]) || removed.length < part.steps.length;
      const narrative = hasNarrative(part.entry.message);
      views.set(part.entry.id, {
        ...current,
        hidden: new Set([...current.hidden, ...removed.map((step) => step.key)]),
        ...(!narrative || part.slot === "before" ? { startsWithActivity: visible } : {}),
        ...(!narrative || part.slot === "after" ? { endsWithActivity: visible } : {}),
      });
      if (!narrative && !visible) hiddenEntries.add(part.entry.id);
    }
  };
  const view = (id: string): ActivityView =>
    views.get(id) ?? { hidden: new Set(), startsWithActivity: false, endsWithActivity: false };
  const append = (entry: ChatEntry, slot: ChainPart["slot"], steps: readonly Step[]) => {
    if (steps.length) chain.push({ entry, slot, steps });
  };

  for (const entry of entries) {
    if (entry.message.role !== "assistant") {
      finish(true);
      continue;
    }
    const thinking: Step[] = hasThinking(entry.message) ? [{ key: thinkingStep }] : [];
    const tools = toolRows(toolsFor(entry)).map((tool) => ({ key: tool.toolCallId, tool }));
    if (!hasNarrative(entry.message)) {
      append(entry, "before", [...thinking, ...tools]);
      continue;
    }
    const above = toolsPrecedeText(entry.message);
    append(entry, "before", above ? [...thinking, ...tools] : thinking);
    finish(true);
    if (!above) append(entry, "after", tools);
  }
  finish(false);

  return { entries: entries.filter((entry) => !hiddenEntries.has(entry.id)), views };
}
