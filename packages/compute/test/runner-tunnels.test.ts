import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  MAX_COMMAND_STDOUT_BYTES,
  nodeCommandRunner,
  resolveColabBinary,
  type SpawnedTunnelProcess,
} from "../src/colab/runner.ts";
import { TunnelManager } from "../src/tunnels.ts";
import {
  COMPUTE_PROVIDER_CAPABILITIES,
  DEFAULT_COST_GUARD_POLICY,
  type ComputeProviderAdapter,
  type StoredComputeAccount,
} from "../src/types.ts";

describe("nodeCommandRunner and resolveColabBinary", () => {
  it("rejects immediately without spawning or emitting unhandled error when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    const unhandled: unknown[] = [];
    const onUncaught = (err: unknown) => unhandled.push(err);
    process.on("uncaughtException", onUncaught);

    try {
      await expect(
        nodeCommandRunner("/nonexistent/eta-missing-colab-binary", ["version"], {
          signal: controller.signal,
        }),
      ).rejects.toThrow(/aborted/i);

      // Give libuv a tick to deliver any leaked spawn ENOENT error event.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  it("caps stdout accumulation to prevent unbounded memory growth", async () => {
    const result = await nodeCommandRunner(
      process.execPath,
      ["-e", `process.stdout.write("A".repeat(${MAX_COMMAND_STDOUT_BYTES - 1}) + "😀tail")`],
      { timeoutMs: 10_000 },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.length).toBeLessThanOrEqual(MAX_COMMAND_STDOUT_BYTES);
    expect(result.stdout.isWellFormed()).toBe(true);
  });

  it("normalizes non-finite and overflow timeoutMs without immediately firing a 1ms timeout", async () => {
    const result = await nodeCommandRunner(
      process.execPath,
      ["-e", "setTimeout(() => process.stdout.write('ok'), 40)"],
      { timeoutMs: Number.NaN },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("ok");

    const overflow = await nodeCommandRunner(
      process.execPath,
      ["-e", "setTimeout(() => process.stdout.write('ok'), 40)"],
      { timeoutMs: 1e12 },
    );
    expect(overflow.exitCode).toBe(0);
    expect(overflow.stdout).toBe("ok");
  });

  it("ignores directories when resolving the colab binary", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eta-colab-bin-dir-"));
    try {
      const fakeBinDir = join(dir, "colab");
      await mkdir(fakeBinDir);
      expect(resolveColabBinary(undefined, [fakeBinDir])).toBe("colab");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("TunnelManager teardown callback isolation", () => {
  const account: StoredComputeAccount = {
    id: "acc-1",
    provider: "colab",
    label: "Test",
    authStrategy: "oauth2",
    configPath: "/tmp/sessions.json",
    connected: true,
    costGuard: DEFAULT_COST_GUARD_POLICY,
  };

  const adapter: ComputeProviderAdapter = {
    provider: "colab",
    capabilities: COMPUTE_PROVIDER_CAPABILITIES.colab,
    binaryPath: "colab",
    probe: async () => ({ available: true }),
    getUsage: async () => ({
      balance: null,
      burnRatePerHour: null,
      estimatedHoursRemaining: null,
      baselineBalance: null,
      spentSinceBaseline: null,
      currencyLabel: "CU",
      checkedAt: Date.now(),
    }),
    listSessions: async () => [],
    createSession: async () => {
      throw new Error("unused");
    },
    stopSession: async () => {},
    restartKernel: async () => {},
    getSessionUrl: async () => "",
    execCode: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 0 }),
    uploadFile: async () => {},
    downloadFile: async () => {},
    inspectHardware: async () => ({ inspectedAt: Date.now() }),
    buildSshProxyCommand: () => "colab ssh --proxy-mode -s demo",
  };

  it("ignores late stdout, stderr, error, and exit callbacks after stop() or dispose()", () => {
    const onChange = vi.fn();
    let emitStdout: ((chunk: string) => void) | undefined;
    let emitStderr: ((chunk: string) => void) | undefined;
    let emitError: ((error: Error) => void) | undefined;
    let emitExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;

    const spawner = (): SpawnedTunnelProcess => ({
      kill: () => {},
      onStdout: (fn) => {
        emitStdout = fn;
      },
      onStderr: (fn) => {
        emitStderr = fn;
      },
      onError: (fn) => {
        emitError = fn;
      },
      onExit: (fn) => {
        emitExit = fn;
      },
    });

    const manager = new TunnelManager({ spawner, onChange });
    const started = manager.start({
      account,
      adapter,
      sessionName: "demo",
      localPort: 19001,
      remotePort: 8080,
    });

    manager.stop(started.id);
    onChange.mockClear();

    emitStdout?.("late stdout line\n");
    emitStderr?.("late stderr line\n");
    emitError?.(new Error("spawn ssh ENOENT"));
    emitExit?.(1, null);

    expect(onChange).not.toHaveBeenCalled();
    expect(manager.list()).toEqual([]);

    // Same guarantee after dispose().
    manager.start({
      account,
      adapter,
      sessionName: "demo",
      localPort: 19002,
      remotePort: 8080,
    });
    manager.dispose();
    onChange.mockClear();

    emitStdout?.("post-dispose stdout\n");
    emitStderr?.("post-dispose stderr\n");
    emitError?.(new Error("late error"));
    emitExit?.(255, null);

    expect(onChange).not.toHaveBeenCalled();
    expect(manager.list()).toEqual([]);
  });

  it("does not allow a subsequent exit event to overwrite an error state or emit duplicate onChange", () => {
    const onChange = vi.fn();
    let emitError: ((error: Error) => void) | undefined;
    let emitExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;

    const spawner = (): SpawnedTunnelProcess => ({
      kill: () => {},
      onStdout: () => {},
      onStderr: () => {},
      onError: (fn) => {
        emitError = fn;
      },
      onExit: (fn) => {
        emitExit = fn;
      },
    });

    const manager = new TunnelManager({ spawner, onChange });
    manager.start({
      account,
      adapter,
      sessionName: "demo",
      localPort: 19003,
      remotePort: 8080,
    });
    onChange.mockClear();

    emitError?.(new Error("spawn ssh ENOENT"));
    expect(onChange).toHaveBeenCalledTimes(1);

    emitExit?.(0, null);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(manager.list()[0]).toMatchObject({
      status: "error",
      lastError: "spawn ssh ENOENT",
    });
  });
});
