import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Timeline, type Evidence, type TimelineEvent } from "./timeline.ts";
import { createAntigravityChildSessionObserver } from "../../src/acp/antigravity/child-session-observer.ts";
import * as transcriptCodec from "../../src/acp/antigravity/child-transcript-codec.ts";

const tempDirs: string[] = [];

function makeTempBrain(prefix = "eta-agy-bp-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("antigravity child observer backpressure, roster, label, and timer invariants", () => {
  it("keeps a replied subagent working after a failed post-reply read until final bytes drain", async () => {
    const brainDir = makeTempBrain();
    const rootId = "11111111-ffff-4aaa-8bbb-000000000006";
    const childId = "22222222-ffff-4aaa-8bbb-000000000006";
    const parentLog = join(brainDir, rootId, ".system_generated", "logs", "transcript.jsonl");
    const childLog = join(brainDir, childId, ".system_generated", "logs", "transcript.jsonl");
    mkdirSync(join(brainDir, rootId, ".system_generated", "logs"), { recursive: true });
    mkdirSync(join(brainDir, childId, ".system_generated", "logs"), { recursive: true });
    writeFileSync(parentLog, "");

    const translator = new Timeline();
    const events: TimelineEvent[] = [];
    const evidence: Evidence[] = [];
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ["acp"], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          events.push(...translator.notification(method, params));
          evidence.push(...translator.subagents.drainEvidence());
        },
        now: () => 2_000,
      },
      { brainDir },
    );

    try {
      await observer!.flushForTest!();

      // Tick 1: child finishes an earlier step (turnEnded=true) before replying.
      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 1,
          type: "GENERIC",
          content: `Created the following subagent:\n{"conversationId": "${childId}"}`,
        })}\n`,
      );
      writeFileSync(
        childLog,
        `${JSON.stringify({
          step_index: 0,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "Initial response.",
        })}\n`,
      );
      await observer!.flushForTest!();
      expect(evidence.some((ev) => ev.type === "ended" && ev.handle.id === childId)).toBe(false);

      // Tick 2: child appends final bytes and replies, while transcript reads transiently fail.
      appendFileSync(
        childLog,
        `${JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "Final reply bytes after transient read error.",
        })}\n`,
      );
      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 2,
          type: "SYSTEM_MESSAGE",
          content: `<SYSTEM_MESSAGE>\n[Message] sender=${childId} content=Done\n</SYSTEM_MESSAGE>`,
        })}\n`,
      );
      const drainSpy = vi
        .spyOn(transcriptCodec, "drainChildTranscript")
        .mockRejectedValueOnce(new Error("EACCES"))
        .mockRejectedValueOnce(new Error("EACCES"));
      await observer!.flushForTest!();
      // Child must stay working because the post-reply transcript read failed.
      expect(evidence.some((ev) => ev.type === "ended" && ev.handle.id === childId)).toBe(false);

      // Tick 3: flushAllPending runs BEFORE child poll; read is still failing -> must NOT complete early.
      drainSpy.mockRejectedValueOnce(new Error("EACCES"));
      await observer!.flushForTest!();
      expect(evidence.some((ev) => ev.type === "ended" && ev.handle.id === childId)).toBe(false);

      // Tick 4: stat() fails (swallowed by readAppendedLinesResult as observed=false) -> must NOT complete early.
      const hiddenChildLog = `${childLog}.hidden`;
      renameSync(childLog, hiddenChildLog);
      await observer!.flushForTest!();
      expect(evidence.some((ev) => ev.type === "ended" && ev.handle.id === childId)).toBe(false);

      // Tick 5: transcript becomes observable & readable -> final bytes drain and then child completes.
      renameSync(hiddenChildLog, childLog);
      await observer!.flushForTest!();
      expect(
        events.some(
          (ev) =>
            ev.type === "text.delta" &&
            ev.producer?.agentId === childId &&
            ev.text.includes("Final reply bytes after transient read error."),
        ),
      ).toBe(true);
      expect(
        evidence.some(
          (ev) => ev.type === "ended" && ev.handle.id === childId && ev.outcome === "succeeded",
        ),
      ).toBe(true);
    } finally {
      observer!.dispose();
    }
  });
});
