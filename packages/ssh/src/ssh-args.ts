import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSshBinding } from "./parse.ts";
import type { SshBinding } from "./types.ts";

export {
  bindingFromSshTarget,
  isValidSshToken,
  parseSshTargetInput,
  SshValidationError,
  validateSshBinding,
  validateSshPath,
  validateSshPort,
  validateSshToken,
} from "./parse.ts";

const MAX_UNIX_SOCKET_PATH_BYTES = 96;

function clampPositiveInt(value: number | undefined, fallback: number, min: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

export function computeControlPath(
  binding: SshBinding,
  options?: { platform?: NodeJS.Platform; tempDir?: string },
): string | undefined {
  const platform = options?.platform ?? process.platform;
  if (platform === "win32") return undefined;

  const key = JSON.stringify([
    binding.target,
    binding.host ?? "",
    binding.user ?? "",
    binding.port ?? 22,
    binding.identityFile ?? "",
    binding.proxyJump ?? "",
    binding.configFile ?? "",
  ]);
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 16);
  const fileName = `eta-ssh-${digest}.sock`;
  const preferredDir = options?.tempDir ?? tmpdir();
  const preferred = join(preferredDir, fileName);
  if (Buffer.byteLength(preferred, "utf8") <= MAX_UNIX_SOCKET_PATH_BYTES) {
    return preferred;
  }
  return join("/tmp", fileName);
}

export interface BuildSshArgsOptions {
  readonly connectTimeoutSeconds?: number;
  readonly batchMode?: boolean;
  readonly addKeysToAgent?: boolean;
  readonly numberOfPasswordPrompts?: number;
  readonly multiplex?: boolean;
  readonly controlPersistSeconds?: number;
  readonly controlPath?: string;
  readonly allocateTty?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly tempDir?: string;
}

/**
 * Builds hardened OpenSSH argv arguments for non-interactive command execution.
 * Delegates authentication to OpenSSH (`ssh-agent`, `IdentityFile`, `~/.ssh/config`, `ProxyJump`).
 */
export function buildSshBaseArgs(binding: SshBinding, options?: BuildSshArgsOptions): string[] {
  const valid = validateSshBinding(binding);
  const args: string[] = [];

  if (options?.allocateTty !== true) {
    args.push("-T");
  }
  if (valid.configFile) {
    args.push("-F", valid.configFile);
  }
  if (valid.port !== undefined) {
    args.push("-p", String(valid.port));
  }
  if (valid.identityFile) {
    args.push("-i", valid.identityFile);
  }
  if (valid.proxyJump) {
    args.push("-J", valid.proxyJump);
  }
  if (valid.user && !valid.target.includes("@")) {
    args.push("-l", valid.user);
  }

  const connectTimeout = clampPositiveInt(options?.connectTimeoutSeconds, 10, 1);
  const batchMode = options?.batchMode ?? true;
  args.push(
    "-o",
    `BatchMode=${batchMode ? "yes" : "no"}`,
    "-o",
    `ConnectTimeout=${connectTimeout}`,
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "StrictHostKeyChecking=accept-new",
  );
  if (!batchMode) {
    if (options?.addKeysToAgent) {
      args.push("-o", "AddKeysToAgent=yes");
    }
    if (options?.numberOfPasswordPrompts !== undefined) {
      const prompts = clampPositiveInt(options.numberOfPasswordPrompts, 3, 1);
      args.push("-o", `NumberOfPasswordPrompts=${prompts}`);
    }
  }

  const shouldMultiplex = options?.multiplex ?? true;
  if (shouldMultiplex) {
    const controlPath =
      options?.controlPath ??
      computeControlPath(valid, { platform: options?.platform, tempDir: options?.tempDir });
    if (controlPath) {
      const persistSeconds = clampPositiveInt(options?.controlPersistSeconds, 60, 5);
      args.push(
        "-o",
        "ControlMaster=auto",
        "-o",
        `ControlPath=${controlPath}`,
        "-o",
        `ControlPersist=${persistSeconds}s`,
      );
    }
  }

  args.push("--", valid.target);
  return args;
}

export function shellQuotePosix(value: string): string {
  if (value.length === 0) return "''";
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

export function remotePathShellExpr(remotePath: string): string {
  if (remotePath === "~" || remotePath === "~/") return '"$HOME"';
  if (remotePath.startsWith("~/")) return `"$HOME"/${shellQuotePosix(remotePath.slice(2))}`;
  return shellQuotePosix(remotePath);
}

export interface BuildInteractiveSshArgsOptions {
  readonly controlMaster?: boolean;
  readonly controlPersistSeconds?: number;
  readonly controlPath?: string;
  readonly connectTimeoutSeconds?: number;
  readonly platform?: NodeJS.Platform;
  readonly tempDir?: string;
}

/**
 * Builds hardened OpenSSH argv arguments for an interactive PTY shell session.
 * Never passes `-T` or `BatchMode=yes`, and reuses ControlMaster sockets established by
 * `askpass.ts` (`ControlPersist=1800s`) when multiplexing is enabled.
 */
export function buildInteractiveSshArgs(
  binding: SshBinding,
  options?: BuildInteractiveSshArgsOptions,
): string[] {
  const valid = validateSshBinding(binding);
  const args: string[] = [valid.remoteCwd ? "-tt" : "-t"];

  if (valid.configFile) {
    args.push("-F", valid.configFile);
  }
  if (valid.port !== undefined) {
    args.push("-p", String(valid.port));
  }
  if (valid.identityFile) {
    args.push("-i", valid.identityFile);
  }
  if (valid.proxyJump) {
    args.push("-J", valid.proxyJump);
  }
  if (valid.user && !valid.target.includes("@")) {
    args.push("-l", valid.user);
  }

  const connectTimeout = clampPositiveInt(options?.connectTimeoutSeconds, 15, 1);
  args.push(
    "-o",
    "BatchMode=no",
    "-o",
    "AddKeysToAgent=yes",
    "-o",
    `ConnectTimeout=${connectTimeout}`,
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "StrictHostKeyChecking=accept-new",
  );

  if (options?.controlMaster !== false) {
    const controlPath =
      options?.controlPath ??
      computeControlPath(valid, { platform: options?.platform, tempDir: options?.tempDir });
    if (controlPath) {
      const persistSeconds = clampPositiveInt(options?.controlPersistSeconds, 1800, 5);
      args.push(
        "-o",
        "ControlMaster=auto",
        "-o",
        `ControlPath=${controlPath}`,
        "-o",
        `ControlPersist=${persistSeconds}s`,
      );
    }
  }

  args.push("--", valid.target);
  if (valid.remoteCwd) {
    const remoteScript = `cd -- ${remotePathShellExpr(valid.remoteCwd)} 2>/dev/null; exec "\${SHELL:-/bin/sh}" -l`;
    args.push(`sh -lc ${shellQuotePosix(remoteScript)}`);
  }
  return args;
}
