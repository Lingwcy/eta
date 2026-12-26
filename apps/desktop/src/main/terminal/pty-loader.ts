import { chmodSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface PtyDisposable {
  dispose(): void;
}

export interface PtyExitEvent {
  exitCode: number;
  signal?: number;
}

export interface PtyProcess {
  readonly pid: number;
  readonly cols: number;
  readonly rows: number;
  onData(listener: (data: string) => void): PtyDisposable;
  onExit(listener: (event: PtyExitEvent) => void): PtyDisposable;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  pause(): void;
  resume(): void;
}

export interface PtySpawnOptions {
  name?: string;
  cols?: number;
  rows?: number;
  cwd?: string;
  env?: Record<string, string | undefined>;
  useConptyDll?: boolean;
}

export interface NodePtyModule {
  spawn(file: string, args: string[], options: PtySpawnOptions): PtyProcess;
}

let cachedPtyModule: NodePtyModule | undefined;

/**
 * Resolves the unpacked staged `node-pty` entry point next to the compiled Electron main bundle.
 * Maps `app.asar` paths to `app.asar.unpacked` without duplicating `.unpacked`.
 */
export function resolveStagedPtyPaths(baseDir?: string): {
  unpackedDir: string;
  stagedEntry: string;
  spawnHelper: string;
} {
  const currentDir =
    baseDir ??
    (typeof __dirname === "string" ? __dirname : dirname(fileURLToPath(import.meta.url)));
  const unpackedDir = currentDir.replace(/app\.asar(?=[/\\]|$)/, "app.asar.unpacked");
  return {
    unpackedDir,
    stagedEntry: join(unpackedDir, "pty", "lib", "index.js"),
    spawnHelper: join(unpackedDir, "pty", "build", "Release", "spawn-helper"),
  };
}

/**
 * Loads `node-pty` from the ASAR-unpacked staged directory when present, falling back to
 * workspace `node-pty` in source/test runs (such as Vitest). Dynamic specifiers prevent
 * Rolldown from attempting to bundle the native addon.
 */
export function loadNodePty(): NodePtyModule {
  if (cachedPtyModule) return cachedPtyModule;
  const requireFromHere = createRequire(
    typeof __filename === "string" ? __filename : import.meta.url,
  );
  const { stagedEntry, spawnHelper } = resolveStagedPtyPaths();
  if (existsSync(stagedEntry)) {
    if (process.platform !== "win32" && existsSync(spawnHelper)) {
      try {
        chmodSync(spawnHelper, 0o755);
      } catch {
        // Ignore read-only bundle directories where mode is already executable.
      }
    }
    cachedPtyModule = requireFromHere(stagedEntry) as NodePtyModule;
    return cachedPtyModule;
  }

  const fallbackPackage = ["node", "pty"].join("-");
  cachedPtyModule = requireFromHere(fallbackPackage) as NodePtyModule;
  return cachedPtyModule;
}
