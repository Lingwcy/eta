import type { AgentSnapshot, SnapshotResponse } from "@eta/core/agent/protocol";
import type { AgentEvent } from "./bridge.ts";

type Transcript = AgentSnapshot["transcript"];

export interface IpcSnapshotDelta {
  readonly version: 1;
  readonly base: number;
  readonly revision: number;
  readonly contextTokens: number;
  readonly snapshot: Omit<AgentSnapshot, "transcript">;
  readonly transcript: {
    readonly prefix: number;
    readonly suffix: number;
    readonly insert: Transcript;
  };
}

export type AgentIpcEvent =
  | AgentEvent
  | { readonly type: "snapshot-delta"; readonly value: IpcSnapshotDelta };

/**
 * Structural equality for JSON-like snapshot values without JSON.stringify allocation.
 * Preserved large string references (e.g. 24 MiB base64 images) short-circuit via Object.is in O(1).
 */
export function sameSnapshotValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameSnapshotValue(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  for (const key of keysA) {
    if (!Object.hasOwn(recordB, key)) return false;
    if (!sameSnapshotValue(recordA[key], recordB[key])) return false;
  }
  return true;
}

/** Encode an incremental transcript delta over Electron IPC without serializing snapshot payloads. */
export function encodeIpcSnapshotDelta(
  previousTranscript: Transcript,
  base: number,
  next: SnapshotResponse,
): IpcSnapshotDelta {
  const { transcript, ...rest } = next.snapshot;
  let prefix = 0;
  while (
    prefix < previousTranscript.length &&
    prefix < transcript.length &&
    sameSnapshotValue(previousTranscript[prefix], transcript[prefix])
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < previousTranscript.length - prefix &&
    suffix < transcript.length - prefix &&
    sameSnapshotValue(
      previousTranscript[previousTranscript.length - suffix - 1],
      transcript[transcript.length - suffix - 1],
    )
  ) {
    suffix++;
  }
  return {
    version: 1,
    base,
    revision: base + 1,
    contextTokens: next.contextTokens,
    snapshot: rest,
    transcript: {
      prefix,
      suffix,
      insert: transcript.slice(prefix, transcript.length - suffix),
    },
  };
}

/** Reconstruct a full SnapshotResponse from a prior baseline and an IPC snapshot delta. */
export function applyIpcSnapshotDelta(
  previous: SnapshotResponse | undefined,
  expectedRevision: number,
  delta: IpcSnapshotDelta,
): { readonly value: SnapshotResponse; readonly revision: number } | undefined {
  const previousTranscript = previous?.snapshot.transcript;
  const change = delta?.transcript;
  if (
    !previousTranscript ||
    delta.version !== 1 ||
    delta.base !== expectedRevision ||
    delta.revision !== expectedRevision + 1 ||
    !change ||
    !Number.isSafeInteger(change.prefix) ||
    !Number.isSafeInteger(change.suffix) ||
    change.prefix < 0 ||
    change.suffix < 0 ||
    change.prefix + change.suffix > previousTranscript.length ||
    !Array.isArray(change.insert)
  ) {
    return undefined;
  }
  const unchangedTranscript =
    change.insert.length === 0 && change.prefix + change.suffix === previousTranscript.length;
  return {
    revision: delta.revision,
    value: {
      contextTokens: delta.contextTokens,
      snapshot: {
        ...delta.snapshot,
        transcript: unchangedTranscript
          ? previousTranscript
          : [
              ...previousTranscript.slice(0, change.prefix),
              ...change.insert,
              ...previousTranscript.slice(previousTranscript.length - change.suffix),
            ],
      },
    },
  };
}
