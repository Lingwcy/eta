import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunOptions {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  signal?: AbortSignal;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: CommandRunOptions,
) => Promise<CommandResult>;

export interface SpawnedTunnelProcess {
  kill(): void;
  onStdout(listener: (chunk: string) => void): void;
  onStderr(listener: (chunk: string) => void): void;
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  onError(listener: (error: Error) => void): void;
}

export type TunnelSpawner = (command: string, args: readonly string[]) => SpawnedTunnelProcess;

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMER_MS = 2_147_483_647;
export const MAX_COMMAND_STDOUT_BYTES = 4 * 1024 * 1024;
export const MAX_COMMAND_STDERR_BYTES = 512 * 1024;

function normalizeTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(value)));
}

function sliceUtf16Safe(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let end = maxUnits;
  if (
    end > 0 &&
    end < value.length &&
    value.charCodeAt(end - 1) >= 0xd800 &&
    value.charCodeAt(end - 1) <= 0xdbff &&
    value.charCodeAt(end) >= 0xdc00 &&
    value.charCodeAt(end) <= 0xdfff
  ) {
    end -= 1;
  }
  return value.slice(0, end);
}

function appendBounded(current: string, chunk: string, maxChars: number): string {
  if (current.length >= maxChars) return current;
  const remaining = maxChars - current.length;
  return chunk.length <= remaining ? current + chunk : current + sliceUtf16Safe(chunk, remaining);
}

export function resolveColabBinary(explicitPath?: string, candidates?: readonly string[]): string {
  if (explicitPath) return explicitPath;
  const searchPaths = candidates ?? [
    join(homedir(), ".local", "bin", "colab"),
    "/opt/homebrew/bin/colab",
    "/usr/local/bin/colab",
  ];
  for (const candidate of searchPaths) {
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, process.platform === "win32" ? constants.F_OK : constants.X_OK);
      return candidate;
    } catch {
      // Keep searching.
    }
  }
  return "colab";
}

export const nodeCommandRunner: CommandRunner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error(`Command aborted: ${command}`));
      return;
    }

    const timeoutMs = normalizeTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS);
    const child = spawn(command, [...args], {
      env: { ...process.env, ...options.env, NO_COLOR: "1", TERM: "dumb" },
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const clearForceKill = () => {
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = undefined;
      }
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (child.exitCode === null && !child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {
          // Child may have already exited.
        }
        forceKillTimer = setTimeout(() => {
          if (child.exitCode === null) {
            try {
              child.kill("SIGKILL");
            } catch {
              // Child already exited.
            }
          }
        }, 2000);
        forceKillTimer.unref?.();
      }
      reject(error);
    };

    const onAbort = () => {
      fail(new Error(`Command aborted: ${command}`));
    };

    const timer = setTimeout(() => {
      fail(new Error(`Command timed out after ${timeoutMs}ms: ${command}`));
    }, timeoutMs);
    timer.unref?.();

    child.on("error", (error) => {
      clearForceKill();
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      clearForceKill();
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });

    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE when child closes early.
      });
      child.stdin.end(options.stdin, "utf8");
    }

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = appendBounded(stdout, chunk, MAX_COMMAND_STDOUT_BYTES);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk, MAX_COMMAND_STDERR_BYTES);
    });
  });

export const nodeTunnelSpawner: TunnelSpawner = (command, args) => {
  const child: ChildProcess = spawn(command, [...args], {
    env: { ...process.env, NO_COLOR: "1", TERM: "dumb" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
  const clearForceKill = () => {
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
      forceKillTimer = undefined;
    }
  };
  child.once("close", clearForceKill);
  child.once("error", clearForceKill);
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  return {
    kill: () => {
      if (child.exitCode !== null || child.killed) return;
      try {
        child.kill("SIGTERM");
      } catch {
        // Child may have already exited.
      }
      if (!forceKillTimer) {
        forceKillTimer = setTimeout(() => {
          if (child.exitCode === null) {
            try {
              child.kill("SIGKILL");
            } catch {
              // Child already exited.
            }
          }
        }, 2000);
        forceKillTimer.unref?.();
      }
    },
    onStdout: (listener) => {
      child.stdout?.on("data", (chunk: string) => listener(chunk));
    },
    onStderr: (listener) => {
      child.stderr?.on("data", (chunk: string) => listener(chunk));
    },
    onExit: (listener) => {
      child.on("close", (code, signal) => listener(code, signal));
    },
    onError: (listener) => {
      child.on("error", listener);
    },
  };
};
