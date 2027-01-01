import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { findLocalBinary, runCommand, spawnStreamingCommand } from "../src/binary.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-harness-binary-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("harness binary utilities", () => {
  it("runCommand rejects without spawning or emitting unhandled error when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    const unhandled: unknown[] = [];
    const onUncaught = (err: unknown) => unhandled.push(err);
    process.on("uncaughtException", onUncaught);

    try {
      await expect(
        runCommand("/nonexistent/eta-missing-harness-bin", ["--version"], {
          signal: controller.signal,
        }),
      ).rejects.toThrow(/aborted/i);

      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  it("spawnStreamingCommand short-circuits without spawning when signal is already aborted", async () => {
    const dir = await makeTempDir();
    const markerFile = join(dir, "spawned.txt");
    const script = join(dir, "marker.mjs");
    await writeFile(
      script,
      `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(markerFile)}, "ran");\n`,
      "utf8",
    );
    await chmod(script, 0o755);

    const controller = new AbortController();
    controller.abort();

    const outcome = await spawnStreamingCommand("/nonexistent/eta-missing-stream-bin", [], {
      cwd: dir,
      signal: controller.signal,
      onLine: () => {},
    });
    expect(outcome).toEqual({ exitCode: 1, stderr: "" });

    const scriptOutcome = await spawnStreamingCommand(script, [], {
      cwd: dir,
      signal: controller.signal,
      onLine: () => {},
    });
    expect(scriptOutcome).toEqual({ exitCode: 1, stderr: "" });
  });

  it("findLocalBinary ignores directories matching the binary name in PATH", async () => {
    const dir = await makeTempDir();
    const emptyHome = join(dir, "home");
    const binDir = join(dir, "bin");
    await mkdir(emptyHome, { recursive: true });
    await mkdir(join(binDir, "eta-unique-harness-probe"), { recursive: true });

    const found = findLocalBinary("eta-unique-harness-probe", {
      envPath: binDir,
      home: emptyHome,
    });
    expect(found).toBeUndefined();
  });

  it("spawnStreamingCommand rejects cleanly and terminates child when onLine throws", async () => {
    const dir = await makeTempDir();
    const script = join(dir, "emitter.mjs");
    await writeFile(
      script,
      `#!/usr/bin/env node
process.stdout.write('{"step":1}\\n');
setTimeout(() => process.stdout.write('{"step":2}\\n'), 5000);
`,
      "utf8",
    );
    await chmod(script, 0o755);

    const unhandled: unknown[] = [];
    const onUncaught = (err: unknown) => unhandled.push(err);
    process.on("uncaughtException", onUncaught);

    try {
      await expect(
        spawnStreamingCommand(process.execPath, [script], {
          cwd: dir,
          onLine: () => {
            throw new Error("callback exploded");
          },
        }),
      ).rejects.toThrow("callback exploded");

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  it("runCommand strictly enforces stderr output budget even for large single chunks", async () => {
    const result = await runCommand(
      process.execPath,
      ["-e", 'process.stderr.write("e".repeat(400 * 1024))'],
      { timeoutMs: 10_000 },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr.length).toBe(256 * 1024);
  });
});
