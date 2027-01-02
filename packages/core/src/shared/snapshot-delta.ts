import type { AgentSnapshot, SnapshotResponse } from "../agent/protocol.ts";

type Transcript = AgentSnapshot["transcript"];

export interface SnapshotDelta {
  version: 1;
  base: number;
  revision: number;
  contextTokens: number;
  snapshot: Omit<AgentSnapshot, "transcript">;
  transcript: { prefix: number; suffix: number; insert: Transcript };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Structural equality for JSON-like snapshot values without JSON.stringify allocation.
 * Preserved large string references (e.g. 24 MiB base64 images) short-circuit via === in O(1),
 * and omitted undefined object fields and non-finite numbers match JSON.stringify semantics.
 */
export function sameSnapshotValue(a: unknown, b: unknown): boolean {
  const left = typeof a === "number" && !Number.isFinite(a) ? null : a;
  const right = typeof b === "number" && !Number.isFinite(b) ? null : b;
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!sameSnapshotValue(left[i], right[i])) return false;
    }
    return true;
  }
  if (
    typeof (left as { toJSON?: unknown }).toJSON === "function" ||
    typeof (right as { toJSON?: unknown }).toJSON === "function"
  ) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  const recordA = left as Record<string, unknown>;
  const recordB = right as Record<string, unknown>;
  const keysA = Object.keys(recordA);
  const keysB = Object.keys(recordB);
  let countA = 0;
  for (const key of keysA) {
    const valA = recordA[key];
    if (valA === undefined) continue;
    countA++;
    if (!Object.hasOwn(recordB, key)) return false;
    if (!sameSnapshotValue(valA, recordB[key])) return false;
  }
  let countB = 0;
  for (const key of keysB) {
    if (recordB[key] !== undefined) countB++;
  }
  return countA === countB;
}

/** Each SSE connection starts with a full snapshot, then replaces only changed transcript entries. */
export class SnapshotDeltaEncoder {
  private previous?: Transcript;
  private revision = 0;

  encode(value: SnapshotResponse) {
    const { transcript, ...snapshot } = value.snapshot;
    const previous = this.previous;
    if (!previous) {
      const data = JSON.stringify(value);
      this.previous = transcript;
      return { event: "snapshot", data };
    }
    let prefix = 0;
    let suffix = 0;
    if (previous === transcript) {
      prefix = transcript.length;
    } else {
      while (
        prefix < previous.length &&
        prefix < transcript.length &&
        sameSnapshotValue(previous[prefix], transcript[prefix])
      )
        prefix++;
      while (
        suffix < previous.length - prefix &&
        suffix < transcript.length - prefix &&
        sameSnapshotValue(
          previous[previous.length - suffix - 1],
          transcript[transcript.length - suffix - 1],
        )
      )
        suffix++;
    }
    const nextRevision = this.revision + 1;
    const delta: SnapshotDelta = {
      version: 1,
      base: this.revision,
      revision: nextRevision,
      contextTokens: value.contextTokens,
      snapshot,
      transcript: { prefix, suffix, insert: transcript.slice(prefix, transcript.length - suffix) },
    };
    const data = JSON.stringify(delta);
    this.previous = transcript;
    this.revision = nextRevision;
    return { event: "snapshot-delta", data };
  }
}

/** A missing base or sequence gap must reconnect for a full snapshot instead of guessing at history. */
export class SnapshotDeltaDecoder {
  private value?: SnapshotResponse;
  private revision = 0;

  reset() {
    this.value = undefined;
    this.revision = 0;
  }

  decode(event: string | undefined, data: string): SnapshotResponse | undefined {
    if (event === "snapshot") {
      const parsed: unknown = JSON.parse(data);
      if (
        !isRecord(parsed) ||
        !isRecord(parsed.snapshot) ||
        !Array.isArray(parsed.snapshot.transcript)
      )
        throw new Error("Bot snapshot sequence is incomplete; reconnecting.");
      this.value = parsed as unknown as SnapshotResponse;
      this.revision = 0;
      return this.value;
    }
    if (event !== "snapshot-delta") return;
    const parsed: unknown = JSON.parse(data);
    const delta = isRecord(parsed) ? (parsed as unknown as SnapshotDelta) : undefined;
    const previous = this.value?.snapshot.transcript;
    const change = delta && isRecord(delta.transcript) ? delta.transcript : undefined;
    if (
      !delta ||
      !previous ||
      !isRecord(delta.snapshot) ||
      delta.version !== 1 ||
      delta.base !== this.revision ||
      delta.revision !== this.revision + 1 ||
      !change ||
      !Number.isSafeInteger(change.prefix) ||
      !Number.isSafeInteger(change.suffix) ||
      change.prefix < 0 ||
      change.suffix < 0 ||
      change.prefix + change.suffix > previous.length ||
      !Array.isArray(change.insert)
    )
      throw new Error("Bot snapshot sequence is incomplete; reconnecting.");
    const unchangedTranscript =
      change.insert.length === 0 && change.prefix + change.suffix === previous.length;
    this.value = {
      contextTokens: delta.contextTokens,
      snapshot: {
        ...delta.snapshot,
        transcript: unchangedTranscript
          ? previous
          : [
              ...previous.slice(0, change.prefix),
              ...change.insert,
              ...previous.slice(previous.length - change.suffix),
            ],
      },
    };
    this.revision = delta.revision;
    return this.value;
  }
}
