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

/**
 * Structural equality for JSON-like snapshot values without JSON.stringify allocation.
 * Preserved large string references (e.g. 24 MiB base64 images) short-circuit via === in O(1),
 * and omitted undefined object fields match JSON.stringify semantics.
 */
export function sameSnapshotValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameSnapshotValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (
    typeof (a as { toJSON?: unknown }).toJSON === "function" ||
    typeof (b as { toJSON?: unknown }).toJSON === "function"
  ) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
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
    this.previous = transcript;
    if (!previous) return { event: "snapshot", data: JSON.stringify(value) };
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
    const delta: SnapshotDelta = {
      version: 1,
      base: this.revision,
      revision: ++this.revision,
      contextTokens: value.contextTokens,
      snapshot,
      transcript: { prefix, suffix, insert: transcript.slice(prefix, transcript.length - suffix) },
    };
    return { event: "snapshot-delta", data: JSON.stringify(delta) };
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
      this.value = JSON.parse(data) as SnapshotResponse;
      this.revision = 0;
      return this.value;
    }
    if (event !== "snapshot-delta") return;
    const delta = JSON.parse(data) as SnapshotDelta;
    const previous = this.value?.snapshot.transcript;
    const change = delta.transcript;
    if (
      !previous ||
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
