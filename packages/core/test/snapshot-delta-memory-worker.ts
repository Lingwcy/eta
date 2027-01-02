import assert from "node:assert/strict";
import type { SnapshotResponse } from "../src/agent/protocol.ts";
import { SnapshotDeltaEncoder } from "../src/shared/snapshot-delta.ts";

const data = "a".repeat(20 * 1024 * 1024);

function makeSnapshot(tick: number): SnapshotResponse {
  // Fresh containers on every tick (matching ObservationService copySnapshot) sharing the large image string.
  return {
    contextTokens: 100 + tick,
    snapshot: {
      configuration: { model: { provider: "test", modelId: "one" }, thinkingLevel: "off" },
      transcript: [
        {
          id: "1:0",
          type: "message",
          message: {
            role: "user",
            content: [{ type: "image", data, mimeType: "image/png" }],
            timestamp: 1,
          },
        },
      ],
      operation: {
        id: "run",
        kind: "run",
        startedAt: 2,
        status: "running",
        fromTipId: null,
        runningTools: [],
        streamingMessage: {
          role: "assistant",
          content: [{ type: "text", text: `Token ${tick}` }],
          api: "openai-responses",
          provider: "test",
          model: "one",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 2,
        },
      },
      lastResult: null,
      faulted: false,
    },
  };
}

const encoder = new SnapshotDeltaEncoder();
const first = encoder.encode(makeSnapshot(0));
assert.equal(first.event, "snapshot");
assert.ok(first.data.length > 20 * 1024 * 1024);

// Release the initial serialized frame, then stream 40 ticks under a tight heap budget.
let deltaBytes = 0;
for (let tick = 1; tick <= 40; tick++) {
  const frame = encoder.encode(makeSnapshot(tick));
  assert.equal(frame.event, "snapshot-delta");
  assert.ok(frame.data.length < 2048);
  deltaBytes += frame.data.length;
}
assert.ok(deltaBytes < 40 * 2048);
console.log(
  "snapshot delta encoder stayed within heap budget without serializing unchanged images",
);
