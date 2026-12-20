import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants } from "node:fs";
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

export function resolveColabBinary(explicitPath?: string): string {
  if (explicitPath) return explicitPath;
  const candidates = [
    join(homedir(), ".local", "bin", "colab"),
    "/opt/homebrew/bin/colab",
    "/usr/local/bin/colab",
  ];
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Keep searching.
    }
  }
  return "colab";
}

export const nodeCommandRunner: CommandRunner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const child = spawn(command, [...args], {
      env: { ...process.env, ...options.env, NO_COLOR: "1", TERM: "dumb" },
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill("SIGTERM");
      reject(error);
    };

    const onAbort = () => {
      fail(new Error(`Command aborted: ${command}`));
    };

    const timer = setTimeout(() => {
      fail(new Error(`Command timed out after ${timeoutMs}ms: ${command}`));
    }, timeoutMs);

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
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
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });

export const nodeTunnelSpawner: TunnelSpawner = (command, args) => {
  const child: ChildProcess = spawn(command, [...args], {
    env: { ...process.env, NO_COLOR: "1", TERM: "dumb" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  return {
    kill: () => {
      if (!child.killed) child.kill("SIGTERM");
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
