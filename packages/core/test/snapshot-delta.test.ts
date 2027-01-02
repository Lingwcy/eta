import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vite-plus/test";
import type { SnapshotResponse } from "../src/agent/protocol.ts";
import {
  sameSnapshotValue,
  SnapshotDeltaDecoder,
  SnapshotDeltaEncoder,
} from "../src/shared/snapshot-delta.ts";

function snapshot(texts = ["one", "two", "three"]): SnapshotResponse {
  return {
    contextTokens: 3,
    snapshot: {
      configuration: { model: { provider: "test", modelId: "one" }, thinkingLevel: "off" },
      transcript: texts.map((content, index) => ({
        id: String(index),
        type: "message",
        message: { role: "user", content, timestamp: 0 },
      })),
      operation: null,
      lastResult: null,
      faulted: false,
    },
  };
}

test("incremental snapshots round-trip appends, replacements, deletions, reordering and optional-state removal", () => {
  const encoder = new SnapshotDeltaEncoder();
  const decoder = new SnapshotDeltaDecoder();
  const values = [
    snapshot(),
    snapshot(["one", "changed", "three"]),
    snapshot(["one", "changed", "three", "four"]),
    snapshot(["one", "four"]),
    snapshot(["four", "one"]),
    snapshot([]),
  ];
  values[0]!.snapshot.blockedReason = "unavailable";
  for (const value of values) {
    const encoded = encoder.encode(value);
    expect(decoder.decode(encoded.event, encoded.data)).toEqual(value);
  }
});

test("a live-only update does not resend megabytes of unchanged history", () => {
  const encoder = new SnapshotDeltaEncoder();
  const decoder = new SnapshotDeltaDecoder();
  const first = snapshot(Array.from({ length: 1000 }, (_, i) => `${i}:` + "history ".repeat(1000)));
  const full = encoder.encode(first);
  expect(full.data.length).toBeGreaterThan(8_000_000);
  decoder.decode(full.event, full.data);
  const next = { ...first, contextTokens: 4, snapshot: { ...first.snapshot, compacting: true } };
  const delta = encoder.encode(next);
  expect(delta.event).toBe("snapshot-delta");
  expect(delta.data.length).toBeLessThan(500);
  expect(decoder.decode(delta.event, delta.data)).toEqual(next);
});

test("legacy full snapshots and a reconnect establish independent baselines", () => {
  const decoder = new SnapshotDeltaDecoder();
  const old = snapshot();
  expect(decoder.decode("snapshot", JSON.stringify(old))).toEqual(old);
  expect(decoder.decode("snapshot", JSON.stringify(snapshot(["legacy update"])))).toEqual(
    snapshot(["legacy update"]),
  );
  decoder.reset();
  const encoder = new SnapshotDeltaEncoder();
  for (const value of [snapshot(["new server"]), snapshot(["new server", "next"])]) {
    const frame = encoder.encode(value);
    expect(decoder.decode(frame.event, frame.data)).toEqual(value);
  }
});

test.each(["no-base", "gap", "duplicate", "negative", "overlap", "fraction"])(
  "%s delta rejects without corrupting the current history",
  (kind) => {
    const encoder = new SnapshotDeltaEncoder();
    const decoder = new SnapshotDeltaDecoder();
    const first = encoder.encode(snapshot());
    if (kind !== "no-base") decoder.decode(first.event, first.data);
    const frame = encoder.encode(snapshot(["new"]));
    const delta = JSON.parse(frame.data);
    if (kind === "gap") delta.base = 3;
    if (kind === "negative") delta.transcript.prefix = -1;
    if (kind === "overlap") {
      delta.transcript.prefix = 3;
      delta.transcript.suffix = 1;
    }
    if (kind === "fraction") delta.transcript.prefix = 0.5;
    if (kind === "duplicate") decoder.decode(frame.event, frame.data);
    expect(() => decoder.decode(frame.event, JSON.stringify(delta))).toThrow("sequence");
    const replacement = new SnapshotDeltaEncoder().encode(snapshot(["recovered"]));
    expect(decoder.decode(replacement.event, replacement.data)).toEqual(snapshot(["recovered"]));
  },
);

test("sameSnapshotValue handles omitted undefined properties and prototype keys safely", () => {
  expect(sameSnapshotValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  expect(sameSnapshotValue({ a: 1, b: undefined }, { a: 1, b: null })).toBe(false);
  expect(
    sameSnapshotValue(
      JSON.parse('{"__proto__":"v1","constructor":"c"}'),
      JSON.parse('{"__proto__":"v1","constructor":"c"}'),
    ),
  ).toBe(true);
  expect(
    sameSnapshotValue(JSON.parse('{"__proto__":"v1"}'), JSON.parse('{"__proto__":"v2"}')),
  ).toBe(false);
});

test("decoder reuses unchanged transcript array reference on pure streaming deltas", () => {
  const encoder = new SnapshotDeltaEncoder();
  const decoder = new SnapshotDeltaDecoder();
  const first = snapshot(["one", "two"]);
  const full = encoder.encode(first);
  const decodedFirst = decoder.decode(full.event, full.data)!;

  const liveUpdate: SnapshotResponse = {
    ...first,
    contextTokens: 10,
    snapshot: { ...first.snapshot, compacting: true },
  };
  const delta = encoder.encode(liveUpdate);
  const decodedLive = decoder.decode(delta.event, delta.data)!;
  expect(decodedLive.snapshot.transcript).toBe(decodedFirst.snapshot.transcript);
});

test("streaming deltas with a large image fit a bounded heap without re-serializing unchanged entries", async () => {
  const result = await promisify(execFile)(
    process.execPath,
    [
      "--max-old-space-size=64",
      fileURLToPath(new URL("./snapshot-delta-memory-worker.ts", import.meta.url)),
    ],
    { timeout: 20_000, maxBuffer: 16 * 1024 },
  );
  expect(result.stdout).toContain(
    "snapshot delta encoder stayed within heap budget without serializing unchanged images",
  );
}, 25_000);

test("sameSnapshotValue aligns non-finite numbers with JSON, encoder stays atomic on stringify errors, and decoder rejects malformed frames", () => {
  expect(sameSnapshotValue(Number.NaN, Number.NaN)).toBe(true);
  expect(sameSnapshotValue(Number.NaN, null)).toBe(true);
  expect(sameSnapshotValue(Number.POSITIVE_INFINITY, null)).toBe(true);

  const encoder = new SnapshotDeltaEncoder();
  const decoder = new SnapshotDeltaDecoder();
  const base = snapshot(["one", "two"]);
  const first = encoder.encode(base);
  expect(decoder.decode(first.event, first.data)).toEqual(base);

  // A serialization failure must not advance encoder revision or overwrite its baseline.
  const bad = {
    ...snapshot(["one", "two", "three"]),
    snapshot: { ...snapshot(["one", "two", "three"]).snapshot, badField: 1n },
  } as unknown as SnapshotResponse;
  expect(() => encoder.encode(bad)).toThrow();

  const next = snapshot(["one", "two", "recovered"]);
  const delta = encoder.encode(next);
  expect(decoder.decode(delta.event, delta.data)).toEqual(next);

  // Malformed snapshot or delta payloads reject cleanly without throwing TypeError or corrupting state.
  expect(() => decoder.decode("snapshot", "null")).toThrow("sequence");
  expect(() => decoder.decode("snapshot", "{}")).toThrow("sequence");
  expect(() => decoder.decode("snapshot-delta", "null")).toThrow("sequence");
  expect(() =>
    decoder.decode(
      "snapshot-delta",
      JSON.stringify({
        version: 1,
        base: 1,
        revision: 2,
        contextTokens: 3,
        snapshot: null,
        transcript: { prefix: 0, suffix: 0, insert: [] },
      }),
    ),
  ).toThrow("sequence");
});
