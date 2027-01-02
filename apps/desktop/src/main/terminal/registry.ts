import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { CoreError } from "@eta/core/service/errors";
import { buildInteractiveSshArgs, validateSshBinding, type SshBinding } from "@eta/ssh";
import type { TerminalCommand, TerminalEvent, TerminalSessionInfo } from "../../shared/terminal.ts";
import {
  loadNodePty,
  type NodePtyModule,
  type PtyDisposable,
  type PtyProcess,
} from "./pty-loader.ts";

export const DEFAULT_TERMINAL_COLS = 80;
export const DEFAULT_TERMINAL_ROWS = 24;
export const TERMINAL_FLUSH_INTERVAL_MS = 10;
export const TERMINAL_FLUSH_CHAR_THRESHOLD = 65_536;
export const TERMINAL_FLOW_HIGH_WATERMARK = 100_000;
export const TERMINAL_FLOW_LOW_WATERMARK = 5_000;
export const TERMINAL_KILL_ESCALATION_MS = 1_200;

export type ResolvedTerminalContext =
  | { readonly kind: "local"; readonly cwd: string }
  | { readonly kind: "ssh"; readonly binding: SshBinding }
  | { readonly kind: "cloud" };

export interface TerminalSender {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, event: TerminalEvent): void;
}

export interface TerminalRegistryOptions {
  readonly resolveContext: (input: {
    threadId?: string;
    workspaceId?: string;
  }) => Promise<ResolvedTerminalContext>;
  readonly loadPty?: () => NodePtyModule;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly flushIntervalMs?: number;
  readonly flushCharThreshold?: number;
  readonly highWatermark?: number;
  readonly lowWatermark?: number;
  readonly killEscalationMs?: number;
  readonly shellOverride?: { readonly file: string; readonly args: string[] };
}

interface ManagedTerminal {
  readonly entryToken: symbol;
  readonly terminalId: string;
  readonly tabId: string;
  readonly contents: TerminalSender;
  cancelled: boolean;
  exited: boolean;
  paused: boolean;
  pty?: PtyProcess;
  onDataDisposable?: PtyDisposable;
  onExitDisposable?: PtyDisposable;
  readonly buffer: string[];
  bufferedChars: number;
  unacknowledgedChars: number;
  flushTimer?: ReturnType<typeof setTimeout>;
  killTimer?: ReturnType<typeof setTimeout>;
  terminatePromise?: Promise<void>;
  readonly exitPromise: Promise<void>;
  readonly resolveExit: () => void;
}

interface WindowTerminals {
  readonly token: symbol;
  readonly entries: Map<string, ManagedTerminal>;
}

export function clampTerminalCols(value: unknown, fallback = DEFAULT_TERMINAL_COLS): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(2, Math.min(500, Math.trunc(value)));
}

export function clampTerminalRows(value: unknown, fallback = DEFAULT_TERMINAL_ROWS): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(300, Math.trunc(value)));
}

function buildTerminalEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) env[key] = value;
  }
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.COLUMNS;
  delete env.LINES;
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}

function readEnvCaseInsensitive(env: Record<string, string>, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findExecutableOnWindowsPath(
  name: string,
  env: Record<string, string>,
): string | undefined {
  const pathValue = readEnvCaseInsensitive(env, "PATH") ?? "";
  for (const dir of pathValue.split(";")) {
    const trimmed = dir.trim().replace(/^"+|"+$/g, "");
    if (!trimmed) continue;
    const candidate = join(trimmed, name);
    if (isExistingFile(candidate)) return candidate;
  }
  return undefined;
}

function resolveDefaultShell(
  platform: NodeJS.Platform,
  env: Record<string, string>,
): { file: string; args: string[] } {
  if (platform === "win32") {
    const pwsh = findExecutableOnWindowsPath("pwsh.exe", env);
    if (pwsh) return { file: pwsh, args: [] };
    const powershellOnPath = findExecutableOnWindowsPath("powershell.exe", env);
    if (powershellOnPath) return { file: powershellOnPath, args: [] };
    const systemRoot = readEnvCaseInsensitive(env, "SystemRoot") ?? "C:\\Windows";
    const systemPowerShell = join(
      systemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    if (isExistingFile(systemPowerShell)) return { file: systemPowerShell, args: [] };
    return { file: readEnvCaseInsensitive(env, "ComSpec") || "cmd.exe", args: [] };
  }

  let passwdShell: string | undefined;
  try {
    passwdShell = userInfo().shell ?? undefined;
  } catch {
    // Container or restricted environments may not have a passwd entry.
  }

  const platformFallback = platform === "darwin" ? "/bin/zsh" : "/bin/bash";
  const candidates = [env.SHELL?.trim(), passwdShell?.trim(), platformFallback, "/bin/sh"].filter(
    (value): value is string => Boolean(value),
  );

  for (const candidate of candidates) {
    if (isExistingFile(candidate)) {
      return { file: candidate, args: ["-l"] };
    }
  }
  return { file: candidates[0] ?? "/bin/sh", args: ["-l"] };
}

/**
 * Manages per-window interactive PTY sessions with two-stage output flow control,
 * strict ownership guards across async context resolution, and reliable process-group teardown.
 */
export class TerminalRegistry {
  private readonly windows = new Map<number, WindowTerminals>();
  private readonly pendingTerminations = new Set<Promise<void>>();
  private disposed = false;

  private readonly resolveContext: TerminalRegistryOptions["resolveContext"];
  private readonly loadPty: () => NodePtyModule;
  private readonly platform: NodeJS.Platform;
  private readonly baseEnv?: NodeJS.ProcessEnv;
  private readonly flushIntervalMs: number;
  private readonly flushCharThreshold: number;
  private readonly highWatermark: number;
  private readonly lowWatermark: number;
  private readonly killEscalationMs: number;
  private readonly shellOverride?: { readonly file: string; readonly args: string[] };

  constructor(options: TerminalRegistryOptions) {
    this.resolveContext = options.resolveContext;
    this.loadPty = options.loadPty ?? loadNodePty;
    this.platform = options.platform ?? process.platform;
    this.baseEnv = options.env;
    this.flushIntervalMs = options.flushIntervalMs ?? TERMINAL_FLUSH_INTERVAL_MS;
    this.flushCharThreshold = options.flushCharThreshold ?? TERMINAL_FLUSH_CHAR_THRESHOLD;
    this.highWatermark = options.highWatermark ?? TERMINAL_FLOW_HIGH_WATERMARK;
    this.lowWatermark = options.lowWatermark ?? TERMINAL_FLOW_LOW_WATERMARK;
    this.killEscalationMs = options.killEscalationMs ?? TERMINAL_KILL_ESCALATION_MS;
    this.shellOverride = options.shellOverride;
  }

  activeCount(contentsId?: number): number {
    if (contentsId !== undefined) {
      return this.windows.get(contentsId)?.entries.size ?? 0;
    }
    let total = 0;
    for (const windowRecord of this.windows.values()) {
      total += windowRecord.entries.size;
    }
    return total;
  }

  async command(
    contents: TerminalSender,
    command: TerminalCommand,
  ): Promise<TerminalSessionInfo | null> {
    switch (command.type) {
      case "create":
        return this.create(contents, command);
      case "kill":
        await this.kill(contents.id, command.terminalId);
        return null;
      case "kill-tab":
        await this.killTab(contents.id, command.tabId);
        return null;
    }
  }

  async create(
    contents: TerminalSender,
    command: Extract<TerminalCommand, { type: "create" }>,
  ): Promise<TerminalSessionInfo> {
    if (this.disposed || contents.isDestroyed()) {
      throw new CoreError({ code: "RuntimeClosing", message: "Terminal registry is closed." });
    }

    let windowRecord = this.windows.get(contents.id);
    if (!windowRecord) {
      windowRecord = { token: Symbol(), entries: new Map() };
      this.windows.set(contents.id, windowRecord);
    }

    const existing = windowRecord.entries.get(command.terminalId);
    if (existing) {
      windowRecord.entries.delete(command.terminalId);
      void this.trackTermination(this.terminateEntry(existing));
    }

    const exitDeferred = Promise.withResolvers<void>();
    const entry: ManagedTerminal = {
      entryToken: Symbol(),
      terminalId: command.terminalId,
      tabId: command.tabId,
      contents,
      cancelled: false,
      exited: false,
      paused: false,
      buffer: [],
      bufferedChars: 0,
      unacknowledgedChars: 0,
      exitPromise: exitDeferred.promise,
      resolveExit: exitDeferred.resolve,
    };
    windowRecord.entries.set(command.terminalId, entry);

    const cols = clampTerminalCols(command.cols);
    const rows = clampTerminalRows(command.rows);

    try {
      const target = command.target;
      let spawnSpec:
        | {
            readonly targetKind: "local";
            readonly file: string;
            readonly args: string[];
            readonly cwd: string;
            readonly fallbackHome: boolean;
          }
        | {
            readonly targetKind: "ssh";
            readonly file: string;
            readonly args: string[];
            readonly cwd: string;
            readonly binding: SshBinding;
          };

      const env = buildTerminalEnv(this.baseEnv ?? process.env);

      if (target.kind === "local-home") {
        const shell = this.shellOverride ?? resolveDefaultShell(this.platform, env);
        spawnSpec = {
          targetKind: "local",
          file: shell.file,
          args: [...shell.args],
          cwd: homedir(),
          fallbackHome: false,
        };
      } else if (target.kind === "ssh") {
        let binding: SshBinding | undefined;
        if (target.threadId) {
          const resolved = await this.resolveContext({ threadId: target.threadId });
          this.assertOwned(windowRecord, entry);
          if (resolved.kind === "cloud") {
            throw new CoreError({
              code: "WorkspaceUnavailable",
              message: "Cloud workspaces do not support a local terminal.",
            });
          }
          if (resolved.kind === "ssh") {
            binding = resolved.binding;
          }
        }
        if (!binding && target.binding) {
          binding = target.binding;
        }
        if (!binding) {
          throw new CoreError({
            code: "InvalidInput",
            message: "SSH target is not configured.",
          });
        }
        const validBinding = validateSshBinding(binding);
        spawnSpec = {
          targetKind: "ssh",
          file: "ssh",
          args: buildInteractiveSshArgs(validBinding, { platform: this.platform }),
          cwd: homedir(),
          binding: validBinding,
        };
      } else {
        const resolved = await this.resolveContext({
          ...(target.threadId ? { threadId: target.threadId } : {}),
          ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
        });
        this.assertOwned(windowRecord, entry);
        if (resolved.kind === "cloud") {
          throw new CoreError({
            code: "WorkspaceUnavailable",
            message: "Cloud workspaces do not support a local terminal.",
          });
        }
        if (resolved.kind === "ssh") {
          const validBinding = validateSshBinding(resolved.binding);
          spawnSpec = {
            targetKind: "ssh",
            file: "ssh",
            args: buildInteractiveSshArgs(validBinding, { platform: this.platform }),
            cwd: homedir(),
            binding: validBinding,
          };
        } else {
          let effectiveCwd = resolved.cwd;
          let fallbackHome = false;
          try {
            const info = await stat(effectiveCwd);
            if (!info.isDirectory()) {
              effectiveCwd = homedir();
              fallbackHome = true;
            }
          } catch {
            effectiveCwd = homedir();
            fallbackHome = true;
          }
          this.assertOwned(windowRecord, entry);
          const shell = this.shellOverride ?? resolveDefaultShell(this.platform, env);
          spawnSpec = {
            targetKind: "local",
            file: shell.file,
            args: [...shell.args],
            cwd: effectiveCwd,
            fallbackHome,
          };
        }
      }

      this.assertOwned(windowRecord, entry);

      const ptyModule = this.loadPty();
      const pty = ptyModule.spawn(spawnSpec.file, spawnSpec.args, {
        name: "xterm-256color",
        cols,
        rows,
        cwd: spawnSpec.cwd,
        env,
        ...(this.platform === "win32" ? { useConptyDll: true } : {}),
      });
      entry.pty = pty;

      // Re-verify ownership right after spawn so a concurrent kill/dispose immediately reaps the PTY.
      if (!this.isOwned(windowRecord, entry)) {
        entry.onExitDisposable = pty.onExit(() => {
          entry.exited = true;
          entry.onExitDisposable?.dispose();
          entry.onExitDisposable = undefined;
          entry.resolveExit();
        });
        void this.trackTermination(this.terminateEntry(entry));
        throw new CoreError({
          code: "RuntimeClosing",
          message: "Terminal session was cancelled before start.",
        });
      }

      entry.onDataDisposable = pty.onData((chunk) => this.handleData(windowRecord, entry, chunk));
      entry.onExitDisposable = pty.onExit((event) =>
        this.handleExit(windowRecord, entry, event.exitCode, event.signal),
      );

      if (spawnSpec.targetKind === "ssh") {
        return {
          terminalId: command.terminalId,
          tabId: command.tabId,
          targetKind: "ssh",
          shell: spawnSpec.file,
          sshTarget: spawnSpec.binding.target,
          ...(spawnSpec.binding.remoteCwd ? { remoteCwd: spawnSpec.binding.remoteCwd } : {}),
          pid: pty.pid,
          status: "running",
        };
      }

      return {
        terminalId: command.terminalId,
        tabId: command.tabId,
        targetKind: "local",
        shell: spawnSpec.file,
        cwd: spawnSpec.cwd,
        pid: pty.pid,
        status: "running",
        ...(spawnSpec.fallbackHome ? { fallbackHome: true } : {}),
      };
    } catch (error) {
      if (windowRecord.entries.get(command.terminalId)?.entryToken === entry.entryToken) {
        windowRecord.entries.delete(command.terminalId);
        if (windowRecord.entries.size === 0 && this.windows.get(contents.id) === windowRecord) {
          this.windows.delete(contents.id);
        }
      }
      entry.cancelled = true;
      if (entry.pty) {
        if (!entry.onExitDisposable) {
          try {
            entry.onExitDisposable = entry.pty.onExit(() => {
              entry.exited = true;
              entry.onExitDisposable?.dispose();
              entry.onExitDisposable = undefined;
              entry.resolveExit();
            });
          } catch {
            // PTY may reject listener attachment; terminateEntry still kills and settles via timer.
          }
        }
        if (!entry.terminatePromise) {
          void this.trackTermination(this.terminateEntry(entry));
        }
      } else {
        entry.resolveExit();
      }
      throw error;
    }
  }

  write(contentsId: number, terminalId: string, data: string): void {
    const entry = this.windows.get(contentsId)?.entries.get(terminalId);
    if (!entry || entry.cancelled || entry.exited || !entry.pty) return;
    try {
      entry.pty.write(data);
    } catch {
      // PTY may have closed concurrently.
    }
  }

  resize(contentsId: number, terminalId: string, cols: number, rows: number): void {
    const entry = this.windows.get(contentsId)?.entries.get(terminalId);
    if (!entry || entry.cancelled || entry.exited || !entry.pty) return;
    const safeCols = clampTerminalCols(cols);
    const safeRows = clampTerminalRows(rows);
    try {
      entry.pty.resize(safeCols, safeRows);
    } catch {
      // PTY may have closed concurrently.
    }
  }

  ack(contentsId: number, terminalId: string, chars: number): void {
    if (!Number.isFinite(chars) || chars <= 0) return;
    const entry = this.windows.get(contentsId)?.entries.get(terminalId);
    if (!entry || entry.cancelled || entry.exited || !entry.pty) return;
    entry.unacknowledgedChars = Math.max(0, entry.unacknowledgedChars - Math.trunc(chars));
    if (entry.paused && entry.unacknowledgedChars <= this.lowWatermark) {
      entry.paused = false;
      try {
        entry.pty.resume();
      } catch {
        // PTY may have closed concurrently.
      }
    }
  }

  kill(contentsId: number, terminalId: string): Promise<void> {
    const windowRecord = this.windows.get(contentsId);
    const entry = windowRecord?.entries.get(terminalId);
    if (!windowRecord || !entry) return Promise.resolve();
    windowRecord.entries.delete(terminalId);
    if (windowRecord.entries.size === 0 && this.windows.get(contentsId) === windowRecord) {
      this.windows.delete(contentsId);
    }
    return this.trackTermination(this.terminateEntry(entry));
  }

  killTab(contentsId: number, tabId: string): Promise<void> {
    const windowRecord = this.windows.get(contentsId);
    if (!windowRecord) return Promise.resolve();
    const targets: ManagedTerminal[] = [];
    for (const [terminalId, entry] of windowRecord.entries) {
      if (entry.tabId === tabId) {
        windowRecord.entries.delete(terminalId);
        targets.push(entry);
      }
    }
    if (windowRecord.entries.size === 0 && this.windows.get(contentsId) === windowRecord) {
      this.windows.delete(contentsId);
    }
    return Promise.all(
      targets.map((entry) => this.trackTermination(this.terminateEntry(entry))),
    ).then(() => undefined);
  }

  disposeWindow(contentsId: number): Promise<void> {
    const windowRecord = this.windows.get(contentsId);
    if (!windowRecord) return Promise.resolve();
    this.windows.delete(contentsId);
    const entries = [...windowRecord.entries.values()];
    windowRecord.entries.clear();
    return Promise.all(
      entries.map((entry) => this.trackTermination(this.terminateEntry(entry))),
    ).then(() => undefined);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const tasks: Promise<void>[] = [];
    for (const contentsId of Array.from(this.windows.keys())) {
      tasks.push(this.disposeWindow(contentsId));
    }
    for (const pending of this.pendingTerminations) {
      tasks.push(pending);
    }
    await Promise.allSettled(tasks);
  }

  private isOwned(windowRecord: WindowTerminals, entry: ManagedTerminal): boolean {
    return (
      !this.disposed &&
      !entry.cancelled &&
      !entry.contents.isDestroyed() &&
      this.windows.get(entry.contents.id) === windowRecord &&
      windowRecord.entries.get(entry.terminalId)?.entryToken === entry.entryToken
    );
  }

  private assertOwned(windowRecord: WindowTerminals, entry: ManagedTerminal): void {
    if (!this.isOwned(windowRecord, entry)) {
      throw new CoreError({
        code: "RuntimeClosing",
        message: "Terminal session was cancelled before start.",
      });
    }
  }

  private handleData(windowRecord: WindowTerminals, entry: ManagedTerminal, chunk: string): void {
    if (entry.cancelled || entry.exited) return;
    if (entry.contents.isDestroyed()) {
      void this.disposeWindow(entry.contents.id);
      return;
    }
    if (
      this.windows.get(entry.contents.id) !== windowRecord ||
      windowRecord.entries.get(entry.terminalId)?.entryToken !== entry.entryToken
    ) {
      return;
    }
    if (chunk.length === 0) return;

    entry.buffer.push(chunk);
    entry.bufferedChars += chunk.length;

    if (
      entry.bufferedChars >= this.flushCharThreshold ||
      (!entry.paused && entry.unacknowledgedChars + entry.bufferedChars >= this.highWatermark)
    ) {
      this.flush(entry);
      return;
    }

    if (!entry.flushTimer) {
      entry.flushTimer = setTimeout(() => {
        entry.flushTimer = undefined;
        this.flush(entry);
      }, this.flushIntervalMs);
      entry.flushTimer.unref?.();
    }
  }

  private flush(entry: ManagedTerminal): void {
    this.clearFlushTimer(entry);
    if (entry.buffer.length === 0) return;

    if (entry.cancelled || entry.contents.isDestroyed()) {
      entry.buffer.length = 0;
      entry.bufferedChars = 0;
      if (entry.contents.isDestroyed()) {
        void this.disposeWindow(entry.contents.id);
      }
      return;
    }

    const data = entry.buffer.length === 1 ? entry.buffer[0]! : entry.buffer.join("");
    entry.buffer.length = 0;
    entry.bufferedChars = 0;
    entry.unacknowledgedChars += data.length;

    if (!entry.paused && entry.unacknowledgedChars >= this.highWatermark) {
      entry.paused = true;
      try {
        entry.pty?.pause();
      } catch {
        // PTY may have closed concurrently.
      }
    }

    this.safeSend(entry, {
      type: "data",
      terminalId: entry.terminalId,
      data,
    });
  }

  private handleExit(
    windowRecord: WindowTerminals,
    entry: ManagedTerminal,
    exitCode: number | null,
    signal?: number,
  ): void {
    if (!entry.cancelled) {
      this.flush(entry);
    } else {
      this.clearFlushTimer(entry);
      entry.buffer.length = 0;
      entry.bufferedChars = 0;
    }

    entry.exited = true;
    if (entry.killTimer) {
      clearTimeout(entry.killTimer);
      entry.killTimer = undefined;
    }
    entry.onDataDisposable?.dispose();
    entry.onDataDisposable = undefined;
    entry.onExitDisposable?.dispose();
    entry.onExitDisposable = undefined;

    if (windowRecord.entries.get(entry.terminalId)?.entryToken === entry.entryToken) {
      windowRecord.entries.delete(entry.terminalId);
      if (windowRecord.entries.size === 0 && this.windows.get(entry.contents.id) === windowRecord) {
        this.windows.delete(entry.contents.id);
      }
    }

    entry.resolveExit();

    if (!entry.cancelled) {
      this.safeSend(entry, {
        type: "exit",
        terminalId: entry.terminalId,
        exitCode: typeof exitCode === "number" ? exitCode : null,
        ...(signal !== undefined ? { signal } : {}),
      });
    }
  }

  private terminateEntry(entry: ManagedTerminal): Promise<void> {
    if (entry.terminatePromise) return entry.terminatePromise;
    entry.cancelled = true;
    this.clearFlushTimer(entry);
    entry.buffer.length = 0;
    entry.bufferedChars = 0;

    const pty = entry.pty;
    if (!pty || entry.exited) {
      entry.onDataDisposable?.dispose();
      entry.onDataDisposable = undefined;
      entry.onExitDisposable?.dispose();
      entry.onExitDisposable = undefined;
      entry.resolveExit();
      entry.terminatePromise = Promise.resolve();
      return entry.terminatePromise;
    }

    entry.terminatePromise = new Promise<void>((resolve) => {
      let settled = false;
      let finalTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (entry.killTimer) {
          clearTimeout(entry.killTimer);
          entry.killTimer = undefined;
        }
        if (finalTimer) {
          clearTimeout(finalTimer);
          finalTimer = undefined;
        }
        entry.onDataDisposable?.dispose();
        entry.onDataDisposable = undefined;
        entry.onExitDisposable?.dispose();
        entry.onExitDisposable = undefined;
        resolve();
      };

      void entry.exitPromise.then(finish);

      if (this.platform === "win32") {
        try {
          pty.kill();
        } catch {
          // Already exited.
        }
        entry.killTimer = setTimeout(finish, this.killEscalationMs);
        entry.killTimer.unref?.();
        return;
      }

      const pid = pty.pid;
      const signalProcessGroup = (signal: NodeJS.Signals): boolean => {
        // Never pass -0 or -1 to process.kill, which would signal our own group or every process.
        if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 1) {
          return false;
        }
        try {
          process.kill(-pid, signal);
          return true;
        } catch {
          return false;
        }
      };

      const signaledGroup = signalProcessGroup("SIGHUP");
      if (signaledGroup) {
        signalProcessGroup("SIGTERM");
      } else {
        try {
          pty.kill("SIGTERM");
        } catch {
          // Already exited.
        }
      }

      entry.killTimer = setTimeout(() => {
        entry.killTimer = undefined;
        if (!entry.exited) {
          if (!signalProcessGroup("SIGKILL")) {
            try {
              pty.kill("SIGKILL");
            } catch {
              // Already exited.
            }
          }
          finalTimer = setTimeout(finish, 300);
          finalTimer.unref?.();
        } else {
          finish();
        }
      }, this.killEscalationMs);
      entry.killTimer.unref?.();
    });

    return entry.terminatePromise;
  }

  private trackTermination(promise: Promise<void>): Promise<void> {
    this.pendingTerminations.add(promise);
    void promise.finally(() => {
      this.pendingTerminations.delete(promise);
    });
    return promise;
  }

  private clearFlushTimer(entry: ManagedTerminal): void {
    if (entry.flushTimer) {
      clearTimeout(entry.flushTimer);
      entry.flushTimer = undefined;
    }
  }

  private safeSend(entry: ManagedTerminal, event: TerminalEvent): void {
    if (entry.cancelled || entry.contents.isDestroyed()) return;
    try {
      entry.contents.send("terminal:event", event);
    } catch {
      // WebContents may be destroyed concurrently.
    }
  }
}
