import type { HarnessToolCallUpdate } from "../types.ts";
import { objects, record, string, type Fields } from "./peer.ts";

/** What an agent said about one of its subagents, independent of which protocol dialect said it. */
export interface ChildReport {
  readonly id: string;
  readonly parentId?: string;
  readonly label?: string;
  readonly state?: ChildReportState;
  readonly error?: string;
  /** The child's own session update: a message chunk or a tool call. */
  readonly update?: Fields;
}

export type ChildReportState = "working" | "idle" | "completed" | "failed" | "stopped";

// A Map, so that a state named like an Object.prototype member stays unknown.
const STATES: ReadonlyMap<string, ChildReportState> = new Map([
  ["created", "working"],
  ["pending", "working"],
  ["running", "working"],
  ["working", "working"],
  ["requires_action", "working"],
  ["idle", "idle"],
  ["completed", "completed"],
  ["success", "completed"],
  ["failed", "failed"],
  ["error", "failed"],
  ["interrupted", "stopped"],
  ["cancelled", "stopped"],
  ["canceled", "stopped"],
  ["aborted", "stopped"],
  ["killed", "stopped"],
  ["stopped", "stopped"],
  // The agent lost track of it; it is no longer known to be working.
  ["unverifiable", "stopped"],
  ["timeout", "stopped"],
]);

function childState(value: unknown): ChildReportState | undefined {
  return typeof value === "string" ? STATES.get(value.trim().toLowerCase()) : undefined;
}

function errorText(value: unknown): string | undefined {
  return string(value) ?? string(record(value)?.message);
}

const isReplay = (params: Fields) => record(params._meta)?.isReplay === true;

/**
 * `<vendor>/session/child_update`: Antigravity's local observer, OpenCode, Hermes and agents built on
 * Orca's generic extension all report a child's status or one of its frames in this envelope.
 */
export function childSessionReport(method: string, params: Fields): ChildReport | undefined {
  if (!/^_?[a-z]+\/session\/child_update$/.test(method) || isReplay(params)) return;
  const id = string(params.childSessionId);
  if (!id) return;
  const parent = string(params.parentSessionId);
  const label = string(params.label) ?? string(params.title);
  const identity = {
    id,
    ...(parent && parent !== params.rootSessionId ? { parentId: parent } : {}),
    ...(label ? { label: label.trim() } : {}),
  };
  if (params.type === "status") {
    const state = childState(params.state ?? params.status);
    const error = errorText(params.error);
    return state && { ...identity, state, ...(state === "failed" && error ? { error } : {}) };
  }
  const update = record(params.update);
  if (params.type !== "update" || !update) return;
  // OpenCode repeats the child's title in front of each of its tool titles.
  const prefix = label ? `${label}: ` : undefined;
  const title = string(update.title);
  return {
    ...identity,
    update:
      prefix && title?.startsWith(prefix)
        ? { ...update, title: title.slice(prefix.length) }
        : update,
  };
}

/** The standard ACP `subagent_update` (RFD #1992), including Hermes' tool progress in `_meta`. */
export function standardSubagentReport(update: Fields): ChildReport | undefined {
  if (update.sessionUpdate !== "subagent_update") return;
  const id = string(update.sessionId);
  if (!id) return;
  const hermes = record(record(update._meta)?.hermes);
  const label = string(update.title) ?? string(update.description);
  const reported = record(update.state);
  let state = childState(reported?.state);
  if (state === "idle") {
    const reason = reported?.stopReason;
    state =
      reason === "end_turn"
        ? "completed"
        : reason === "cancelled"
          ? "stopped"
          : reason
            ? "failed"
            : (childState(hermes?.status) ?? "idle");
  }
  const tool = string(hermes?.tool);
  const error = errorText(reported?.message);
  return {
    id,
    ...(label ? { label: label.trim() } : {}),
    ...(state ? { state } : {}),
    ...(state === "failed" && error ? { error } : {}),
    ...(tool
      ? {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: `${JSON.stringify(hermes?.tool_count ?? "")}:${tool}`,
            name: tool,
            status: "completed",
          },
        }
      : {}),
  };
}

const MACHINE_BLOCKS = /<subagent_(meta|result)>[\s\S]*?<\/subagent_\1>/g;

/** Grok announces subagents as `subagent_spawned`, `subagent_progress` and `subagent_finished`. */
export function grokSubagentReport(update: Fields): ChildReport | undefined {
  const id = string(update.subagent_id);
  if (!id) return;
  switch (update.sessionUpdate) {
    case "subagent_spawned": {
      const label = string(update.description) ?? string(update.subagent_type);
      return { id, state: "working", ...(label ? { label: label.trim() } : {}) };
    }
    case "subagent_progress":
      return { id, state: "working" };
    case "subagent_finished": {
      const state = childState(update.status) ?? "completed";
      const text = string(update.output)?.replace(MACHINE_BLOCKS, "").trim();
      const error = errorText(update.error);
      return {
        id,
        state,
        ...(state === "failed" && error ? { error } : {}),
        ...(text
          ? {
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text },
              },
            }
          : {}),
      };
    }
  }
}

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** agy sends a child's tool calls on the root session, with IDs prefixed `<childUuid>:`. */
export function antigravityToolOwner(rootId: string, toolCallId: string): string | undefined {
  const colon = toolCallId.indexOf(":");
  const owner = toolCallId.slice(0, colon);
  return colon > 0 &&
    colon < toolCallId.length - 1 &&
    CONVERSATION_ID.test(owner) &&
    owner.toLowerCase() !== rootId.toLowerCase()
    ? owner
    : undefined;
}

/** The name an agy call gives the child it starts, which that child's own reports repeat. */
export function antigravityLaunch(tool: HarnessToolCallUpdate): string | undefined {
  if (tool.rawName === "invoke_subagent") return string(tool.args.Role);
  if (tool.rawName === "swarm" && tool.args.action === "add") return string(tool.args.name);
}

/** Joins the text blocks of a tool call or message. */
export function contentText(value: unknown): string {
  return objects(value)
    .flatMap((part) => {
      const content = record(part.content) ?? part;
      return content.type === "text" && typeof content.text === "string" ? [content.text] : [];
    })
    .join("\n");
}
