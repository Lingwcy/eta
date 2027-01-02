import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  compareVersions,
  findLocalBinary,
  runCommand,
  spawnStreamingCommand,
} from "../src/binary.ts";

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

  it("compareVersions strips dotted prerelease/build tags and prefers stable nvm installs", async () => {
    expect(compareVersions("v20.10.0-alpha.1", "v20.10.0")).toBe(0);
    expect(compareVersions("20.10.0+build.5", "20.10.0")).toBe(0);
    expect(compareVersions("v20.10.1-rc.2", "v20.10.0")).toBeGreaterThan(0);

    const home = await makeTempDir();
    const stableBinDir = join(home, ".nvm", "versions", "node", "v20.10.0", "bin");
    const preBinDir = join(home, ".nvm", "versions", "node", "v20.10.0-alpha.1", "bin");
    await mkdir(stableBinDir, { recursive: true });
    await mkdir(preBinDir, { recursive: true });
    const stableBin = join(stableBinDir, "eta-semver-probe");
    const preBin = join(preBinDir, "eta-semver-probe");
    await writeFile(stableBin, "#!/bin/sh\n", "utf8");
    await writeFile(preBin, "#!/bin/sh\n", "utf8");
    await chmod(stableBin, 0o755);
    await chmod(preBin, 0o755);

    expect(findLocalBinary("eta-semver-probe", { envPath: "", home })).toBe(stableBin);
  });

  it("runCommand normalizes non-finite and non-positive timeoutMs instead of timing out immediately", async () => {
    for (const timeoutMs of [Number.NaN, Number.POSITIVE_INFINITY, 0, -5, 1e12]) {
      const result = await runCommand(
        process.execPath,
        ["-e", 'setTimeout(() => process.stdout.write("ok"), 30)'],
        { timeoutMs },
      );
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("ok");
    }
  });

  it("spawnStreamingCommand preserves SIGKILL escalation when onLine throws after abort", async () => {
    const dir = await makeTempDir();
    const script = join(dir, "ignore-sigterm.mjs");
    await writeFile(
      script,
      `#!/usr/bin/env node
process.on("SIGTERM", () => {
  process.stdout.write(JSON.stringify({ pid: process.pid, stage: "sigterm" }) + "\\n");
});
process.stdout.write(JSON.stringify({ pid: process.pid, stage: "ready" }) + "\\n");
setInterval(() => {}, 10_000);
`,
      "utf8",
    );
    await chmod(script, 0o755);

    const controller = new AbortController();
    let childPid = 0;

    await expect(
      spawnStreamingCommand(process.execPath, [script], {
        cwd: dir,
        signal: controller.signal,
        onLine: (line) => {
          const msg = JSON.parse(line) as { pid: number; stage: string };
          childPid = msg.pid;
          if (msg.stage === "ready") {
            controller.abort();
          } else if (msg.stage === "sigterm") {
            throw new Error("callback failed after abort");
          }
        },
      }),
    ).rejects.toThrow("callback failed after abort");

    expect(childPid).toBeGreaterThan(0);
    const isAlive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      await expect.poll(() => isAlive(childPid), { timeout: 5_000 }).toBe(false);
    } finally {
      if (isAlive(childPid)) {
        try {
          process.kill(childPid, "SIGKILL");
        } catch {
          // already exited
        }
      }
    }
  }, 10_000);
});
