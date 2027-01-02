import { spawn } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { NdjsonLineSplitter } from "./ndjson.ts";

export interface ExecCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface StreamingRunResult {
  readonly exitCode: number;
  readonly stderr: string;
}

function isExecutable(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Positive when `a` is newer. Ignores a leading `v` and any prerelease/build tag. */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string) =>
    value
      .trim()
      .replace(/^v/i, "")
      .replace(/[-+].*$/, "")
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function compareSemverDesc(a: string, b: string): number {
  const cmp = compareVersions(b, a);
  if (cmp !== 0) return cmp;
  const aPre = a.includes("-");
  const bPre = b.includes("-");
  if (aPre !== bPre) return aPre ? 1 : -1;
  return b.localeCompare(a);
}

function collectVersionedBins(parentDir: string, suffix: readonly string[]): string[] {
  try {
    const entries = readdirSync(parentDir).sort(compareSemverDesc);
    return entries.map((entry) => join(parentDir, entry, ...suffix));
  } catch {
    return [];
  }
}

/**
 * Locate a CLI binary across PATH and standard user/package-manager install directories
 * (including nvm/fnm/volta/Homebrew/local bin so packaged Electron apps find user CLIs).
 */
export function findLocalBinary(
  name: string,
  options: { envPath?: string; home?: string; extraDirs?: readonly string[] } = {},
): string | undefined {
  const home = options.home ?? homedir();
  const envPath = options.envPath ?? process.env.PATH ?? "";
  const names = process.platform === "win32" ? [`${name}.exe`, `${name}.cmd`, name] : [name];

  const searchDirs = [
    ...envPath.split(delimiter).filter(Boolean),
    ...(options.extraDirs ?? []),
    join(home, ".local", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".pnpm"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...collectVersionedBins(join(home, ".nvm", "versions", "node"), ["bin"]),
    ...collectVersionedBins(join(home, ".fnm", "node-versions"), ["installation", "bin"]),
  ];

  const seen = new Set<string>();
  for (const dir of searchDirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    for (const candidateName of names) {
      const candidate = join(dir, candidateName);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

const MAX_COMMAND_STDOUT_CHARS = 2 * 1024 * 1024;
const MAX_COMMAND_STDERR_CHARS = 256 * 1024;
const MAX_STREAM_STDERR_CHARS = 64 * 1024;
const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const MAX_TIMER_MS = 2_147_483_647;

function normalizeTimeoutMs(timeoutMs: number | undefined): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_COMMAND_TIMEOUT_MS;
  }
  return Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(timeoutMs)));
}

function appendBounded(current: string, chunk: string, maxChars: number): string {
  if (current.length >= maxChars) return current;
  const remaining = maxChars - current.length;
  return chunk.length <= remaining ? current + chunk : current + chunk.slice(0, remaining);
}

function tryKill(child: ReturnType<typeof spawn>, signal: NodeJS.Signals): void {
  try {
    child.kill(signal);
  } catch {
    // Child already exited or cannot be signaled.
  }
}

export function buildChildEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    NO_COLOR: "1",
    TERM: "dumb",
  };
}

export function runCommand(
  binary: string,
  args: readonly string[],
  options: {
    cwd?: string;
    stdin?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<ExecCommandResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error(`Command aborted: ${binary}`));
      return;
    }

    const timeoutMs = normalizeTimeoutMs(options.timeoutMs);
    const child = spawn(binary, [...args], {
      cwd: options.cwd,
      env: buildChildEnv(options.env),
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

    const terminate = (reason: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (child.exitCode === null && child.signalCode === null && !child.killed) {
        tryKill(child, "SIGTERM");
        forceKillTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            tryKill(child, "SIGKILL");
          }
        }, 2000);
        forceKillTimer.unref?.();
      }
      reject(reason);
    };

    const onAbort = () => terminate(new Error(`Command aborted: ${binary}`));
    const timer = setTimeout(
      () => terminate(new Error(`Command timed out after ${timeoutMs}ms: ${binary}`)),
      timeoutMs,
    );
    timer.unref?.();

    child.on("exit", clearForceKill);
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
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin, "utf8");
    }

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = appendBounded(stdout, chunk, MAX_COMMAND_STDOUT_CHARS);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk, MAX_COMMAND_STDERR_CHARS);
    });
  });
}

export function spawnStreamingCommand(
  binary: string,
  args: readonly string[],
  options: {
    cwd: string;
    stdin?: string;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    onLine: (line: string) => void;
    onOversizedLine?: (byteLength: number) => void;
  },
): Promise<StreamingRunResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      resolve({ exitCode: 1, stderr: "" });
      return;
    }

    const child = spawn(binary, [...args], {
      cwd: options.cwd,
      env: buildChildEnv(options.env),
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });

    const splitter = new NdjsonLineSplitter({
      onLine: options.onLine,
      onOversizedLine: options.onOversizedLine,
    });

    let stderr = "";
    let settled = false;
    let terminating = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const clearKillTimer = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const detachSignal = () => {
      options.signal?.removeEventListener("abort", onAbort);
    };

    const terminateChild = () => {
      if (terminating || child.exitCode !== null || child.signalCode !== null) return;
      terminating = true;
      tryKill(child, "SIGTERM");
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          tryKill(child, "SIGKILL");
        }
      }, 2500);
      killTimer.unref?.();
    };

    const failCallbackError = (error: unknown) => {
      if (settled) return;
      settled = true;
      detachSignal();
      terminateChild();
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    const onAbort = () => {
      if (settled || child.exitCode !== null || child.signalCode !== null) return;
      terminateChild();
    };

    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin, "utf8");
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      try {
        splitter.push(chunk);
      } catch (error) {
        failCallbackError(error);
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk, MAX_STREAM_STDERR_CHARS);
    });

    child.on("exit", clearKillTimer);
    child.on("error", (error) => {
      clearKillTimer();
      if (settled) return;
      settled = true;
      detachSignal();
      reject(error);
    });

    child.on("close", (code) => {
      clearKillTimer();
      if (settled) return;
      settled = true;
      detachSignal();
      try {
        splitter.flush();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      resolve({ exitCode: code ?? 1, stderr: stderr.trim() });
    });
  });
}
