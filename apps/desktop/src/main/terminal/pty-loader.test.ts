import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vite-plus/test";

const desktopRoot = fileURLToPath(new URL("../../..", import.meta.url));
const buildPtyScript = join(desktopRoot, "scripts", "build-pty.mjs");

interface PatchedWindowsPtyAgent {
  _useConptyDll: boolean;
  _pty: number;
  _exitCode?: number;
  _inSocket: { destroy: () => void };
  _outSocket: EventEmitter;
  _conoutSocketWorker: { dispose: () => void };
  _ptyNative: { kill: (pty: number, useConptyDll: boolean) => void };
  _clearConnectionTimeout: () => void;
  _pendingPtyInfo: unknown;
  _$onProcessExit: (exitCode: number) => void;
  kill: () => void;
}

describe("build-pty staged Windows ConPTY cleanup", () => {
  test("disposes the conout worker on process exit and kill when useConptyDll is enabled", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "eta-build-pty-test-"));
    try {
      const outDir = join(tempDir, "out");
      execFileSync(process.execPath, [buildPtyScript, outDir, "--dev"], {
        cwd: desktopRoot,
        stdio: "pipe",
      });

      const stagedRequire = createRequire(import.meta.url);
      const { WindowsPtyAgent } = stagedRequire(
        join(outDir, "pty", "lib", "windowsPtyAgent.js"),
      ) as { WindowsPtyAgent: { prototype: PatchedWindowsPtyAgent } };

      // 1. Natural process exit with useConptyDll=true disposes the worker even with no further output.
      const exitDispose = vi.fn();
      const exitDestroy = vi.fn();
      const exitOutSocket = new EventEmitter();
      const exitedAgent: PatchedWindowsPtyAgent = Object.assign(
        Object.create(WindowsPtyAgent.prototype) as PatchedWindowsPtyAgent,
        {
          _useConptyDll: true,
          _pty: 1,
          _inSocket: { destroy: exitDestroy },
          _outSocket: exitOutSocket,
          _conoutSocketWorker: { dispose: exitDispose },
          _ptyNative: { kill: vi.fn() },
        },
      );

      exitedAgent._$onProcessExit(0);
      expect(exitedAgent._exitCode).toBe(0);
      expect(exitDestroy).toHaveBeenCalledTimes(1);
      expect(exitDispose).toHaveBeenCalledTimes(1);
      // Trailing output resets the drain timer without throwing.
      exitOutSocket.emit("data", "trailing");
      expect(exitDispose).toHaveBeenCalledTimes(2);

      // 2. Explicit kill() with useConptyDll=true disposes the worker even if native kill throws
      //    and no subsequent data events arrive.
      const killDispose = vi.fn();
      const killDestroy = vi.fn();
      const killOutSocket = new EventEmitter();
      const nativeKill = vi.fn(() => {
        throw new Error("already exited");
      });
      const killedAgent: PatchedWindowsPtyAgent = Object.assign(
        Object.create(WindowsPtyAgent.prototype) as PatchedWindowsPtyAgent,
        {
          _useConptyDll: true,
          _pty: 2,
          _pendingPtyInfo: { pty: 2 },
          _inSocket: { destroy: killDestroy },
          _outSocket: killOutSocket,
          _conoutSocketWorker: { dispose: killDispose },
          _ptyNative: { kill: nativeKill },
        },
      );

      expect(() => killedAgent.kill()).toThrow("already exited");
      expect(killDestroy).toHaveBeenCalledTimes(1);
      expect(killDispose).toHaveBeenCalledTimes(1);
      expect(nativeKill).toHaveBeenCalledWith(2, true);
      killOutSocket.emit("data", "final");
      expect(killDispose).toHaveBeenCalledTimes(2);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
