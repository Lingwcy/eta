import { childSessionReport } from "../../src/acp/children.ts";
import type { Fields } from "../../src/acp/peer.ts";

type Handle = { id: string; runId: string };
type Outcome = "succeeded" | "failed" | "cancelled";
export type Evidence =
  | {
      type: "live";
      restart: boolean;
      child: { handle: Handle; state: "working" | "idle"; description?: string };
    }
  | { type: "ended"; handle: Handle; outcome: Outcome; lastMessage?: string }
  | { type: "session-ended"; observedAt: number };
export type TimelineEvent =
  | {
      type: "text.delta";
      channel: "assistant" | "reasoning";
      text: string;
      producer: { agentId: string };
    }
  | { type: "tool"; name: string; status: string; producer: { agentId: string } };

const OUTCOMES = { completed: "succeeded", failed: "failed", stopped: "cancelled" } as const;

/** Records what the observer reports, as the chat reads it, in the terms the ported tests use. */
export class Timeline {
  private readonly children = new Map<string, { open: boolean; run: number }>();
  private evidence: Evidence[] = [];

  readonly subagents = {
    has: (id: string) => this.children.has(id),
    drainEvidence: () => this.evidence.splice(0),
    openIds: [] as string[],
  };

  notification(method: string, params: unknown): TimelineEvent[] {
    const report = childSessionReport(method, params as Fields);
    if (!report) return [];
    const { id, state, update, label, error } = report;
    const child = this.children.get(id) ?? { open: false, run: 0 };
    this.children.set(id, child);
    if (state) {
      const live = state === "working" || state === "idle";
      const restart = live && !child.open && child.run > 0;
      if (live && !child.open) child.run++;
      child.open = live;
      const handle = { id, runId: `${id}:${child.run}` };
      this.evidence.push(
        live
          ? {
              type: "live",
              restart,
              child: { handle, state, ...(label ? { description: label } : {}) },
            }
          : {
              type: "ended",
              handle,
              outcome: OUTCOMES[state],
              ...(error ? { lastMessage: error } : {}),
            },
      );
      this.subagents.openIds = [...this.children].flatMap(([key, item]) => (item.open ? key : []));
    }
    if (!update) return [];
    const producer = { agentId: id };
    const text = (update.content as Fields | undefined)?.text;
    if (update.sessionUpdate === "agent_message_chunk" && typeof text === "string")
      return [{ type: "text.delta", channel: "assistant", text, producer }];
    if (update.sessionUpdate === "agent_thought_chunk" && typeof text === "string")
      return [{ type: "text.delta", channel: "reasoning", text, producer }];
    const name = String(update.kind ?? update.title ?? update.name);
    return [{ type: "tool", name, status: String(update.status), producer }];
  }
}

/** The newest state of each child by name; `generation` counts the attachments that saw it live. */
export class Members {
  private readonly rows = new Map<
    string,
    { name: string; state: string; generation: number; attachment: number }
  >();
  private attachment = 0;

  apply(evidence: readonly Evidence[]): void {
    for (const item of evidence) {
      if (item.type === "session-ended") {
        this.attachment++;
        for (const row of this.rows.values()) row.state = "done";
        continue;
      }
      const id = item.type === "live" ? item.child.handle.id : item.handle.id;
      const row = this.rows.get(id);
      if (item.type === "ended") {
        if (row) row.state = "done";
        continue;
      }
      const reopened = row !== undefined && row.attachment !== this.attachment;
      this.rows.set(id, {
        name: item.child.description ?? row?.name ?? id,
        state: item.child.state,
        generation: (row?.generation ?? 1) + (reopened ? 1 : 0),
        attachment: this.attachment,
      });
    }
  }

  get(): Record<string, [string, number]> {
    return Object.fromEntries(
      [...this.rows.values()].map((row) => [row.name, [row.state, row.generation]]),
    );
  }
}
