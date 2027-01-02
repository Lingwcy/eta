import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PageFiles, Recorder } from "../src/recording.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), "eta-browser-rec-"));
  tempDirs.push(dir);
  return dir;
}

describe("PageFiles and Recorder hardening", () => {
  it("truncates long download filenames before stripping leading dots", async () => {
    const dir = await makeDir();
    const files = new PageFiles(() => dir);

    const hiddenAfterSlice = files.add("download", `${"a".repeat(20)}.${"b".repeat(119)}`);
    expect(hiddenAfterSlice?.name.startsWith(".")).toBe(false);
    expect(hiddenAfterSlice?.name).toBe(`_${"b".repeat(119)}`);

    const allDotsAfterSlice = files.add("download", `${"a".repeat(20)}${".".repeat(120)}`);
    expect(allDotsAfterSlice?.name).toBe("_");
  });

  it("rejects incomplete before heap snapshots and malformed trace JSON with BrowserError", async () => {
    const dir = await makeDir();
    const files = new PageFiles(() => dir);

    const pendingHeap = files.add("heap", "memory.heapsnapshot")!;
    const readyHeap = await files.write("heap", "{}");
    await expect(files.analyze(readyHeap.id, { before: pendingHeap.id })).rejects.toMatchObject({
      code: "invalid_input",
    });

    const brokenTrace = await files.write("trace", "{not-json");
    await expect(files.analyze(brokenTrace.id, {})).rejects.toMatchObject({
      code: "invalid_input",
    });

    const missingEvents = await files.write("trace", JSON.stringify({ other: true }));
    await expect(files.analyze(missingEvents.id, {})).rejects.toMatchObject({
      code: "invalid_input",
    });

    // Sanity check: corrupting a file after write still reports BrowserError rather than SyntaxError.
    await writeFile(missingEvents.path, "truncated");
    await expect(files.analyze(missingEvents.id, {})).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("clears the auto-stop timer on dispose and frees running state when auto-stop fires", async () => {
    vi.useFakeTimers();
    const dir = await makeDir();
    const files = new PageFiles(() => dir);
    const commands: string[] = [];
    const send = async (method: string) => {
      commands.push(method);
      if (method === "Profiler.stop") {
        return { profile: { nodes: [], startTime: 0, endTime: 1000 } };
      }
      return {};
    };

    // 1. Disposing during an active CPU recording cancels the 30s auto-stop timer.
    const rec1 = new Recorder(send as never, files, () => 1);
    await rec1.start("cpu");
    rec1.dispose();
    commands.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commands).toEqual([]);

    // 2. Auto-stop clears `running` so a subsequent recording can start cleanly.
    const rec2 = new Recorder(send as never, files, () => 1);
    await rec2.start("cpu");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(commands).toContain("Profiler.stop");

    commands.length = 0;
    await rec2.start("cpu");
    expect(commands).toEqual(["Profiler.enable", "Profiler.start"]);
    rec2.dispose();
  });

  it("rejects overlapping start() calls and cleans up when disposed mid-start", async () => {
    const dir = await makeDir();
    const files = new PageFiles(() => dir);
    const gate = Promise.withResolvers<void>();
    const commands: string[] = [];
    const send = async (method: string) => {
      commands.push(method);
      if (method === "Tracing.start") await gate.promise;
      return {};
    };

    const recorder = new Recorder(send as never, files, () => 1);
    const first = recorder.start("trace");
    await expect(recorder.start("cpu")).rejects.toMatchObject({ code: "busy" });

    recorder.dispose();
    gate.resolve();
    await expect(first).rejects.toMatchObject({ code: "target_closed" });
    expect(commands).toEqual(["Tracing.start", "Tracing.end"]);
  });
});
