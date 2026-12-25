import { spawn } from "node:child_process";
import {
  buildSshBaseArgs,
  computeControlPath,
  shellQuotePosix,
  SshValidationError,
  validateSshBinding,
} from "./ssh-args.ts";
import type { SshBinding, SshProbeErrorCode, SshProbeResult } from "./types.ts";

export interface ProbeSshOptions {
  readonly sshBinary?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
  readonly multiplex?: boolean;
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

function remotePathShellExpr(remotePath: string): string {
  if (remotePath === "~") return '"$HOME"';
  if (remotePath.startsWith("~/")) return `"$HOME"/${shellQuotePosix(remotePath.slice(2))}`;
  return shellQuotePosix(remotePath);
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

  const timeoutMs = Math.max(1000, options?.timeoutMs ?? 12_000);
  const sshBinary = options?.sshBinary ?? "ssh";
  const cdPrefix = valid.remoteCwd ? `cd -- ${remotePathShellExpr(valid.remoteCwd)} && ` : "";
  const probeScript =
    `${cdPrefix}printf '__ETA_HOME__=%s\\n__ETA_HOST__=%s\\n__ETA_OS__=%s\\n__ETA_PWD__=%s\\n' ` +
    '"$HOME" "$(hostname 2>/dev/null || uname -n 2>/dev/null || printf unknown)" ' +
    '"$(uname -s 2>/dev/null || printf unknown)" "$(pwd)"';

  const args = [
    ...buildSshBaseArgs(valid, {
      connectTimeoutSeconds: Math.max(2, Math.ceil(timeoutMs / 1000) - 1),
      multiplex: options?.multiplex ?? true,
      tempDir: options?.tempDir,
    }),
    `sh -c ${shellQuotePosix(probeScript)}`,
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
      if (stdout.length < 32 * 1024) stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 32 * 1024) stderr += chunk;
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
        finish({
          ok: false,
          target: valid.target,
          latencyMs,
          errorCode: "unknown",
          error: "SSH target did not return expected probe output.",
        });
        return;
      }

      finish({
        ok: true,
        target: valid.target,
        latencyMs,
        ...(homeDir ? { homeDir } : {}),
        ...(hostname ? { hostname } : {}),
        ...(platform ? { platform } : {}),
        ...(cwd ? { cwd } : {}),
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
