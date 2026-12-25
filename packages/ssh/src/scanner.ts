import { access, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { expandTilde, parseSshConfigFile } from "./config-parser.ts";
import type { SshDiscoverySnapshot, SshTarget } from "./types.ts";

async function findSshBinary(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const pathEnv = env.PATH ?? env.Path ?? "";
  const candidates = process.platform === "win32" ? ["ssh.exe", "ssh"] : ["ssh"];
  for (const dir of pathEnv.split(delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    for (const name of candidates) {
      const candidate = join(trimmed, name);
      try {
        await access(candidate, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
        return candidate;
      } catch {
        // Continue searching PATH.
      }
    }
  }
  return undefined;
}

export interface ScanSshConfigOptions {
  readonly configPath?: string;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly detectSsh?: () => Promise<string | undefined>;
}

export function defaultSshConfigPath(homeDir = homedir()): string {
  return join(homeDir, ".ssh", "config");
}

/**
 * Scans a single OpenSSH config file (default `~/.ssh/config`) including any `Include`
 * directives, returning concrete host entries in declaration order.
 */
export async function scanSshConfigHosts(
  options?: ScanSshConfigOptions,
): Promise<SshDiscoverySnapshot> {
  const homeDir = options?.homeDir ?? homedir();
  const defaultPath = defaultSshConfigPath(homeDir);
  const requested = options?.configPath?.trim();
  const resolvedConfigPath = requested ? resolve(expandTilde(requested, homeDir)) : defaultPath;
  const isDefaultConfig = resolve(resolvedConfigPath) === resolve(defaultPath);

  const [sshBinary, fileCheck] = await Promise.all([
    (options?.detectSsh ?? (() => findSshBinary(options?.env)))().catch(() => undefined),
    stat(resolvedConfigPath)
      .then((info) => ({ exists: true as const, isFile: info.isFile() }))
      .catch((error: NodeJS.ErrnoException) => ({
        exists: false as const,
        code: error.code,
        message: error.message,
      })),
  ]);

  let error: string | undefined;
  let targets: SshTarget[] = [];

  if (!fileCheck.exists) {
    if (!isDefaultConfig) {
      error =
        fileCheck.code === "ENOENT"
          ? `SSH config file not found: ${resolvedConfigPath}`
          : fileCheck.message;
    }
  } else if (!fileCheck.isFile) {
    error = `SSH config path is not a file: ${resolvedConfigPath}`;
  } else {
    try {
      const parsed = await parseSshConfigFile(resolvedConfigPath, { homeDir });
      targets = parsed.map((entry) => ({
        id: `ssh-config:${entry.alias}`,
        label: entry.alias,
        target: entry.alias,
        alias: entry.alias,
        host: entry.hostName ?? entry.alias,
        ...(entry.user ? { user: entry.user } : {}),
        ...(entry.port !== undefined ? { port: entry.port } : {}),
        identityFiles: entry.identityFiles,
        ...(entry.proxyJump ? { proxyJump: entry.proxyJump } : {}),
        ...(isDefaultConfig ? {} : { configFile: resolvedConfigPath }),
        sourceFile: entry.sourceFile,
      }));
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  return {
    configPath: resolvedConfigPath,
    defaultConfigPath: defaultPath,
    isDefaultConfig,
    targets,
    sshAvailable: Boolean(sshBinary),
    scannedAt: Date.now(),
    ...(error ? { error } : {}),
  };
}

/** Backwards-compatible alias for `scanSshConfigHosts`. */
export const scanLocalSshEnvironments = scanSshConfigHosts;
