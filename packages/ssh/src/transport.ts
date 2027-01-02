import { spawn } from "node:child_process";
import { posix } from "node:path";
import {
  buildSshBaseArgs,
  computeControlPath,
  remotePathShellExpr,
  shellQuotePosix,
  SshValidationError,
  validateSshBinding,
} from "./ssh-args.ts";
import type {
  SshBinding,
  SshProbeErrorCode,
  SshProbeResult,
  SshRemoteDirEntry,
  SshRemoteDirListing,
} from "./types.ts";

const MAX_TIMER_MS = 2_147_483_647;

function normalizeTimeoutMs(value: number | undefined, fallback: number, min = 1000): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_TIMER_MS, Math.max(min, Math.floor(value)));
}

function appendBounded(current: string, chunk: string, maxChars: number): string {
  const remaining = maxChars - current.length;
  if (remaining <= 0) return current;
  return chunk.length <= remaining ? current + chunk : current + chunk.slice(0, remaining);
}

export interface ProbeSshOptions {
  readonly sshBinary?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
  readonly multiplex?: boolean;
  readonly controlPersistSeconds?: number;
  readonly tempDir?: string;
}

export function classifySshStderr(stderr: string): { code: SshProbeErrorCode; message: string } {
  const cleaned = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("Warning: Permanently added"))
    .join(" ");
  const lower = cleaned.toLowerCase();

  if (
    lower.includes("permission denied") ||
    lower.includes("authentication failed") ||
    lower.includes("too many authentication failures") ||
    lower.includes("publickey")
  ) {
    return {
      code: "auth_failed",
      message:
        cleaned ||
        "SSH authentication failed. Ensure your SSH key is loaded in ssh-agent or configured in ~/.ssh/config.",
    };
  }
  if (
    lower.includes("host key verification failed") ||
    lower.includes("remote host identification has changed")
  ) {
    return {
      code: "host_key",
      message: cleaned || "SSH host key verification failed.",
    };
  }
  if (lower.includes("operation timed out") || lower.includes("connection timed out")) {
    return {
      code: "timeout",
      message: cleaned || "SSH connection timed out.",
    };
  }
  if (
    lower.includes("could not resolve hostname") ||
    lower.includes("connection refused") ||
    lower.includes("no route to host") ||
    lower.includes("network is unreachable") ||
    lower.includes("connection closed") ||
    lower.includes("connection reset")
  ) {
    return {
      code: "unreachable",
      message: cleaned || "SSH host is unreachable.",
    };
  }

  return {
    code: "unknown",
    message: cleaned || "SSH connection failed.",
  };
}

export function buildSshProbeCommand(remoteCwd?: string): string {
  const cdPrefix = remoteCwd ? `cd -- ${remotePathShellExpr(remoteCwd)} && ` : "";
  const probeScript =
    `${cdPrefix}printf '__ETA_HOME__=%s\\n__ETA_HOST__=%s\\n__ETA_OS__=%s\\n__ETA_PWD__=%s\\n' ` +
    '"$HOME" "$(hostname 2>/dev/null || uname -n 2>/dev/null || printf unknown)" ' +
    '"$(uname -s 2>/dev/null || printf unknown)" "$(pwd)"';
  return `sh -c ${shellQuotePosix(probeScript)}`;
}

export function parseSshProbeOutput(
  target: string,
  stdout: string,
  latencyMs: number,
): SshProbeResult {
  let homeDir: string | undefined;
  let hostname: string | undefined;
  let platform: string | undefined;
  let cwd: string | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith("__ETA_HOME__=")) homeDir = line.slice("__ETA_HOME__=".length);
    else if (line.startsWith("__ETA_HOST__=")) hostname = line.slice("__ETA_HOST__=".length);
    else if (line.startsWith("__ETA_OS__=")) platform = line.slice("__ETA_OS__=".length);
    else if (line.startsWith("__ETA_PWD__=")) cwd = line.slice("__ETA_PWD__=".length);
  }
  if (!homeDir && !cwd) {
    return {
      ok: false,
      target,
      latencyMs,
      errorCode: "unknown",
      error: "SSH target did not return expected probe output.",
    };
  }
  return {
    ok: true,
    target,
    latencyMs,
    ...(homeDir ? { homeDir } : {}),
    ...(hostname ? { hostname } : {}),
    ...(platform ? { platform } : {}),
    ...(cwd ? { cwd } : {}),
  };
}

/**
 * Probes an SSH target non-interactively (delegating auth to OpenSSH) and resolves
 * remote `$HOME`, hostname, OS, working directory, and round-trip latency.
 */
export async function probeSshTarget(
  binding: SshBinding,
  options?: ProbeSshOptions,
): Promise<SshProbeResult> {
  const startedAt = Date.now();
  let valid: SshBinding;
  try {
    valid = validateSshBinding(binding);
  } catch (error) {
    return {
      ok: false,
      target: binding.target,
      latencyMs: Date.now() - startedAt,
      errorCode: "invalid_target",
      error: error instanceof SshValidationError ? error.message : String(error),
    };
  }

  if (options?.signal?.aborted) {
    return {
      ok: false,
      target: valid.target,
      latencyMs: Date.now() - startedAt,
      errorCode: "timeout",
      error: "SSH probe cancelled.",
    };
  }

  const timeoutMs = normalizeTimeoutMs(options?.timeoutMs, 12_000);
  const sshBinary = options?.sshBinary ?? "ssh";
  const args = [
    ...buildSshBaseArgs(valid, {
      connectTimeoutSeconds: Math.max(2, Math.ceil(timeoutMs / 1000) - 1),
      multiplex: options?.multiplex ?? true,
      ...(options?.controlPersistSeconds !== undefined
        ? { controlPersistSeconds: options.controlPersistSeconds }
        : {}),
      tempDir: options?.tempDir,
    }),
    buildSshProbeCommand(valid.remoteCwd),
  ];

  return await new Promise<SshProbeResult>((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child: ReturnType<typeof spawn>;

    try {
      child = spawn(sshBinary, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env: options?.env,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isMissing = (error as NodeJS.ErrnoException)?.code === "ENOENT";
      resolve({
        ok: false,
        target: valid.target,
        latencyMs: Date.now() - startedAt,
        errorCode: isMissing ? "ssh_unavailable" : "unknown",
        error: isMissing ? `SSH binary not found: ${sshBinary}` : message,
      });
      return;
    }

    const finish = (result: SshProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const killChild = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    };

    const onAbort = () => {
      killChild();
      finish({
        ok: false,
        target: valid.target,
        latencyMs: Date.now() - startedAt,
        errorCode: "timeout",
        error: "SSH probe cancelled.",
      });
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
      finish({
        ok: false,
        target: valid.target,
        latencyMs: Date.now() - startedAt,
        errorCode: "timeout",
        error: `SSH probe timed out after ${Math.round(timeoutMs / 1000)}s.`,
      });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = appendBounded(stdout, chunk, 32 * 1024);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk, 32 * 1024);
    });

    child.once("error", (error: NodeJS.ErrnoException) => {
      const isMissing = error.code === "ENOENT";
      finish({
        ok: false,
        target: valid.target,
        latencyMs: Date.now() - startedAt,
        errorCode: isMissing ? "ssh_unavailable" : "unknown",
        error: isMissing ? `SSH binary not found: ${sshBinary}` : error.message,
      });
    });

    child.once("close", (code) => {
      if (timedOut) return;
      const latencyMs = Date.now() - startedAt;
      if (code !== 0) {
        const classified = classifySshStderr(stderr);
        finish({
          ok: false,
          target: valid.target,
          latencyMs,
          errorCode: classified.code,
          error: classified.message,
        });
        return;
      }

      finish(parseSshProbeOutput(valid.target, stdout, latencyMs));
    });
  });
}

/**
 * Lists subdirectories inside a remote POSIX directory over SSH, reusing any active
 * `ControlMaster` socket established during connection.
 */
export async function listSshRemoteDirectories(
  binding: SshBinding,
  dirPath?: string,
  options?: ProbeSshOptions,
): Promise<SshRemoteDirListing> {
  const valid = validateSshBinding(binding);
  const requested = dirPath?.trim() || valid.remoteCwd || "~";
  if (/[\0\r\n]/.test(requested)) {
    throw new SshValidationError("Invalid remote directory path.");
  }
  if (options?.signal?.aborted) {
    throw new Error("Listing remote directories was cancelled.");
  }

  const timeoutMs = normalizeTimeoutMs(options?.timeoutMs, 10_000);
  const sshBinary = options?.sshBinary ?? "ssh";
  const listScript = [
    `cd -- ${remotePathShellExpr(requested)} 2>/dev/null || exit 44`,
    'abs="$(pwd -P 2>/dev/null || pwd)"',
    "printf '\\0__ETA_DIR__=%s\\0' \"$abs\"",
    "dcount=0",
    "for entry in * .[!.]* ..?*; do",
    '  [ -d "$entry" ] || continue',
    "  printf 'd:%s\\0' \"$entry\"",
    "  dcount=$((dcount + 1))",
    '  [ "$dcount" -ge 250 ] && break',
    "done",
    "fcount=0",
    "for entry in * .[!.]* ..?*; do",
    '  ([ -e "$entry" ] || [ -L "$entry" ]) || continue',
    '  [ -d "$entry" ] && continue',
    "  printf 'f:%s\\0' \"$entry\"",
    "  fcount=$((fcount + 1))",
    '  [ "$fcount" -ge 150 ] && break',
    "done",
  ].join("\n");

  const args = [
    ...buildSshBaseArgs(valid, {
      connectTimeoutSeconds: Math.max(2, Math.ceil(timeoutMs / 1000) - 1),
      multiplex: options?.multiplex ?? true,
      ...(options?.controlPersistSeconds !== undefined
        ? { controlPersistSeconds: options.controlPersistSeconds }
        : {}),
      tempDir: options?.tempDir,
    }),
    `sh -c ${shellQuotePosix(listScript)}`,
  ];

  return await new Promise<SshRemoteDirListing>((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let stderr = "";
    let child: ReturnType<typeof spawn>;

    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", onAbort);
      fn();
    };

    try {
      child = spawn(sshBinary, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env: options?.env,
      });
    } catch (error) {
      reject(error);
      return;
    }

    const killChild = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    };

    const onAbort = () => {
      killChild();
      done(() => reject(new Error("Listing remote directories was cancelled.")));
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      killChild();
      done(() => reject(new Error("Timed out reading remote directory.")));
    }, timeoutMs);
    timer.unref?.();

    const maxOutputBytes = 512 * 1024;
    child.stdout?.on("data", (chunk: Buffer) => {
      const remaining = maxOutputBytes - totalBytes;
      if (remaining > 0) {
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        chunks.push(slice);
        totalBytes += slice.length;
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk, 16 * 1024);
    });

    child.once("error", (error) => done(() => reject(error)));
    child.once("close", (code) => {
      done(() => {
        if (code === 44) {
          reject(new Error(`Remote directory not found: ${requested}`));
          return;
        }
        if (code !== 0) {
          const classified = classifySshStderr(stderr);
          reject(new Error(classified.message));
          return;
        }
        const raw = Buffer.concat(chunks).toString("utf8");
        const parts = raw.split("\0").filter((item) => item.length > 0);
        const headerIndex = parts.findIndex((item) => item.startsWith("__ETA_DIR__="));
        if (headerIndex < 0) {
          reject(new Error("Remote host did not return directory listing."));
          return;
        }
        const currentPath = parts[headerIndex]!.slice("__ETA_DIR__=".length) || "/";
        const parent = currentPath === "/" ? undefined : posix.dirname(currentPath);
        const dirs: SshRemoteDirEntry[] = [];
        const files: SshRemoteDirEntry[] = [];
        const seen = new Set<string>();
        for (const item of parts.slice(headerIndex + 1)) {
          let kind: "dir" | "file" = "dir";
          let name = item;
          if (item.startsWith("d:")) {
            kind = "dir";
            name = item.slice(2);
          } else if (item.startsWith("f:")) {
            kind = "file";
            name = item.slice(2);
          }
          if (!name || name === "." || name === ".." || name.includes("/") || seen.has(name)) {
            continue;
          }
          seen.add(name);
          const entry: SshRemoteDirEntry = {
            name,
            path: posix.join(currentPath, name),
            kind,
            hidden: name.startsWith("."),
          };
          if (kind === "dir") dirs.push(entry);
          else files.push(entry);
        }
        dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
        files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
        const entries: SshRemoteDirEntry[] = [...dirs, ...files];
        resolve({
          path: currentPath,
          ...(parent && parent !== currentPath ? { parent } : {}),
          entries,
        });
      });
    });
  });
}

/** Closes a multiplexed OpenSSH ControlMaster socket if one is active for this target. */
export async function closeSshControlMaster(
  binding: SshBinding,
  options?: { sshBinary?: string; controlPath?: string; tempDir?: string; env?: NodeJS.ProcessEnv },
): Promise<void> {
  let valid: SshBinding;
  try {
    valid = validateSshBinding(binding);
  } catch {
    return;
  }

  const controlPath =
    options?.controlPath ?? computeControlPath(valid, { tempDir: options?.tempDir });
  if (!controlPath) return;

  const sshBinary = options?.sshBinary ?? "ssh";
  const args: string[] = [];
  if (valid.configFile) args.push("-F", valid.configFile);
  if (valid.port !== undefined) args.push("-p", String(valid.port));
  if (valid.user && !valid.target.includes("@")) args.push("-l", valid.user);
  args.push("-O", "exit", "-o", `ControlPath=${controlPath}`, "--", valid.target);

  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(sshBinary, args, {
        stdio: "ignore",
        windowsHide: true,
        env: options?.env,
      });
    } catch {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore.
      }
      done();
    }, 3000);
    timer.unref?.();
    child.once("error", done);
    child.once("close", done);
  });
}
