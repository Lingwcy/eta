// Read and classify Swarm worker state from Antigravity's local members.json snapshot.

import { readFile, stat } from "node:fs/promises";
import type { ChildState as NativeChatSubagentState } from "./support.ts";
import {
  classifyReadAgainstCache,
  isStatCleanUnchanged,
  type CachedFileStat,
} from "./racy-stat.ts";
import { attempt, dict, flag, isFileMissing, optional, shape, text as string } from "./support.ts";

const MAX_MEMBERS_BYTES = 256 * 1024;

const rawMember = shape({
  conversation_id: optional(string),
  role: optional(string),
  desired_state: optional(string),
  phase: optional(string),
  wake_mode: optional(string),
  killed: optional(flag),
  model: optional(string),
  applied_model: optional(string),
  desired_model: optional(string),
});

const membersFile = shape({ members: optional(dict(rawMember)) });

export type SwarmMemberSnapshot = {
  id: string;
  label: string;
  state: NativeChatSubagentState;
};

export type SwarmMembersReadResult =
  | { kind: "missing" | "invalid" | "error" }
  | { kind: "unchanged"; stat?: CachedFileStat }
  | {
      kind: "snapshot";
      stat: CachedFileStat;
      members: SwarmMemberSnapshot[];
    };

export async function readSwarmMembersFile(
  membersPath: string,
  prevStat: CachedFileStat,
  forceRead = false,
): Promise<SwarmMembersReadResult> {
  const statStartedAt = Date.now();
  let st;
  try {
    st = await stat(membersPath);
  } catch (error) {
    return { kind: isFileMissing(error) ? "missing" : "error" };
  }
  if (!st.isFile()) {
    return { kind: "missing" };
  }
  if (!forceRead && isStatCleanUnchanged(st, prevStat)) {
    return { kind: "unchanged" };
  }
  if (st.size > MAX_MEMBERS_BYTES) {
    return { kind: "invalid" };
  }
  let text: string;
  try {
    text = await readFile(membersPath, "utf8");
  } catch {
    return { kind: "error" };
  }
  const cacheCheck = classifyReadAgainstCache(
    st,
    forceRead ? undefined : prevStat,
    text,
    statStartedAt,
  );
  if (cacheCheck.kind === "unchanged") {
    return cacheCheck;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "invalid" };
  }
  const parsed = attempt(membersFile, raw);
  if (!parsed?.members) {
    return { kind: "invalid" };
  }
  const members: SwarmMemberSnapshot[] = [];
  for (const [name, member] of Object.entries(parsed.members)) {
    if (member.role === "coordinator" || name === "coordinator") {
      continue;
    }
    const id = member.conversation_id?.trim();
    if (!id) {
      continue;
    }
    const phase = (member.phase ?? "").toUpperCase();
    const desired = (member.desired_state ?? "").toUpperCase();
    const wakeMode = (member.wake_mode ?? "").toLowerCase();
    const state: NativeChatSubagentState =
      member.killed === true ||
      phase === "KILLED" ||
      desired === "KILLED" ||
      phase === "STOPPED" ||
      desired === "STOPPED"
        ? "stopped"
        : wakeMode === "mentions" ||
            wakeMode === "anything" ||
            wakeMode === "all" ||
            wakeMode === "any"
          ? "idle"
          : "working";
    const model = member.applied_model || member.model || member.desired_model;
    members.push({ id, label: model ? `${name} (${model})` : name, state });
  }
  return { kind: "snapshot", stat: cacheCheck.stat, members };
}
