import { type ChildProcess, spawn } from "node:child_process";
import { posix } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  ExecutionError,
  err,
  type FileChange,
  FileError,
  type FileErrorCode,
  type FileInfo,
  type FileKind,
  type FileWatcher,
  type LineScan,
  LineScanner,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type ShellOutputInfo,
  StreamDecoder,
  type TextLine,
  type TextLineReader,
  toError,
  type WatchTarget,
} from "@eta/agent/env";
import {
  buildSshBaseArgs,
  computeControlPath,
  shellQuotePosix,
  validateSshBinding,
} from "./ssh-args.ts";
import { closeSshControlMaster } from "./transport.ts";
import type { SshBinding } from "./types.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;
const BINARY_READ_CHUNK = 1024 * 1024;
const WATCH_POLL_INTERVAL_MS = 5_000;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Standardized remote helper exit codes for accurate `FileErrorCode` mapping.
const EXIT_NOT_FOUND = 44;
const EXIT_PERMISSION_DENIED = 43;
const EXIT_IS_DIRECTORY = 45;
const EXIT_NOT_DIRECTORY = 46;
const EXIT_INVALID = 47;

export interface SshExecutionEnvOptions {
  readonly binding: SshBinding;
  readonly cwd?: string;
  readonly remoteHome?: string;
  readonly sshBinary?: string;
  readonly multiplex?: boolean;
  readonly controlPersistSeconds?: number;
  readonly connectTimeoutSeconds?: number;
  readonly tempDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}

interface RemoteCommandOutput {
  readonly exitCode: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

function abortFileResult<TValue>(
  signal: AbortSignal | undefined,
  path?: string,
): Result<TValue, FileError> | undefined {
  return signal?.aborted ? err(new FileError("aborted", "aborted", path)) : undefined;
}

function killProcessTree(pid: number): void {
  if (process.platform === "win32") {
    try {
      const child = spawn(
        `${process.env.SystemRoot || "C:\\Windows"}\\System32\\taskkill.exe`,
        ["/F", "/T", "/PID", String(pid)],
        { stdio: "ignore", detached: true, windowsHide: true },
      );
      child.once("error", () => {});
    } catch {
      // Ignore cleanup errors.
    }
    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already dead.
    }
  }
}

function resolveTimeoutMs(timeout: number | undefined): Result<number | undefined, ExecutionError> {
  if (timeout === undefined) return ok(undefined);
  if (!Number.isFinite(timeout) || timeout <= 0) {
    return err(
      new ExecutionError("timeout", "Invalid timeout: must be a finite number of seconds"),
    );
  }
  const timeoutMs = timeout * 1000;
  if (timeoutMs > MAX_TIMEOUT_MS) {
    return err(
      new ExecutionError("timeout", `Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`),
    );
  }
  return ok(timeoutMs);
}

function mapRemoteFileError(exitCode: number, stderr: string, path?: string): FileError {
  const message = stderr.trim() || `Remote file operation failed (exit ${exitCode})`;
  if (exitCode === EXIT_NOT_FOUND) return new FileError("not_found", message, path);
  if (exitCode === EXIT_PERMISSION_DENIED) return new FileError("permission_denied", message, path);
  if (exitCode === EXIT_IS_DIRECTORY) return new FileError("is_directory", message, path);
  if (exitCode === EXIT_NOT_DIRECTORY) return new FileError("not_directory", message, path);
  if (exitCode === EXIT_INVALID) return new FileError("invalid", message, path);

  const lower = message.toLowerCase();
  let code: FileErrorCode = "unknown";
  if (lower.includes("no such file") || lower.includes("not found")) code = "not_found";
  else if (lower.includes("permission denied") || lower.includes("operation not permitted"))
    code = "permission_denied";
  else if (lower.includes("is a directory")) code = "is_directory";
  else if (lower.includes("not a directory")) code = "not_directory";
  else if (lower.includes("invalid argument")) code = "invalid";
  return new FileError(code, message, path);
}

function parseFileKind(raw: string): FileKind | undefined {
  if (raw === "file" || raw === "f") return "file";
  if (raw === "directory" || raw === "dir" || raw === "d") return "directory";
  if (raw === "symlink" || raw === "link" || raw === "l") return "symlink";
  return undefined;
}

class SshTextLineReader implements TextLineReader {
  private readonly lines: TextLine[];
  private index = 0;
  private closed = false;
  private readonly path: string;

  constructor(content: Uint8Array, path: string) {
    this.path = path;
    const text = new TextDecoder("utf-8").decode(content);
    this.lines = [];
    let start = 0;
    while (start < text.length) {
      const nl = text.indexOf("\n", start);
      if (nl === -1) {
        this.lines.push({ text: text.slice(start), terminated: false });
        break;
      }
      this.lines.push({ text: text.slice(start, nl), terminated: true });
      start = nl + 1;
    }
  }

  async readLine(context: Context): Promise<Result<TextLine | undefined, FileError>> {
    const aborted = abortFileResult<TextLine | undefined>(context.abortSignal, this.path);
    if (aborted) return aborted;
    if (this.closed) return err(new FileError("invalid", "Text line reader is closed", this.path));
    if (this.index >= this.lines.length) return ok(undefined);
    const line = this.lines[this.index]!;
    this.index += 1;
    return ok(line);
  }

  async close(_context: Context): Promise<void> {
    this.closed = true;
  }
}

class SshBinaryReader implements BinaryReader {
  private readonly env: SshExecutionEnv;
  private readonly path: string;
  private readonly cachedInfo: FileInfo;
  private closed = false;

  constructor(env: SshExecutionEnv, path: string, info: FileInfo) {
    this.env = env;
    this.path = path;
    this.cachedInfo = info;
  }

  async info(context: Context): Promise<Result<FileInfo, FileError>> {
    const aborted = abortFileResult<FileInfo>(context.abortSignal, this.path);
    if (aborted) return aborted;
    if (this.closed) return err(new FileError("invalid", "Binary reader is closed", this.path));
    return ok(this.cachedInfo);
  }

  async read(
    offset: number,
    length: number,
    context: Context,
  ): Promise<Result<Uint8Array, FileError>> {
    const aborted = abortFileResult<Uint8Array>(context.abortSignal, this.path);
    if (aborted) return aborted;
    if (this.closed) return err(new FileError("invalid", "Binary reader is closed", this.path));
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(length) ||
      length < 0
    ) {
      return err(
        new FileError("invalid", "Offset and length must be non-negative safe integers", this.path),
      );
    }
    if (length === 0 || offset >= this.cachedInfo.size) return ok(new Uint8Array(0));

    const cappedLength = Math.min(length, this.cachedInfo.size - offset, BINARY_READ_CHUNK * 16);
    const quoted = shellQuotePosix(this.path);
    const script =
      `if [ ! -e ${quoted} ]; then exit ${EXIT_NOT_FOUND}; fi; ` +
      `if [ -d ${quoted} ]; then exit ${EXIT_IS_DIRECTORY}; fi; ` +
      `if [ ! -r ${quoted} ]; then exit ${EXIT_PERMISSION_DENIED}; fi; ` +
      `if command -v python3 >/dev/null 2>&1; then ` +
      `python3 -c 'import sys; f=open(sys.argv[1],"rb"); f.seek(int(sys.argv[2])); sys.stdout.buffer.write(f.read(int(sys.argv[3])))' ${quoted} ${offset} ${cappedLength}; ` +
      `else exec 3>&1; rc=$( ( (tail -c +${offset + 1} -- ${quoted}; printf '%s' $? >&4) | head -c ${cappedLength} >&3 ) 4>&1 ); hrc=$?; if [ "$hrc" -ne 0 ]; then exit "$hrc"; fi; if [ "$rc" -ne 0 ] && [ "$rc" -ne 141 ]; then exit "$rc"; fi; fi`;

    const res = await this.env.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, this.path));
    }
    return ok(
      new Uint8Array(
        res.value.stdout.buffer,
        res.value.stdout.byteOffset,
        res.value.stdout.byteLength,
      ),
    );
  }

  async scanLines(
    options: { startLine: number; endLine?: number },
    context: Context,
  ): Promise<Result<LineScan, FileError>> {
    const aborted = abortFileResult<LineScan>(context.abortSignal, this.path);
    if (aborted) return aborted;
    if (this.closed) return err(new FileError("invalid", "Binary reader is closed", this.path));
    let scanner: LineScanner;
    try {
      scanner = new LineScanner(options.startLine, options.endLine);
    } catch {
      return err(new FileError("invalid", "Invalid line range", this.path));
    }
    const bytes = await this.env.readBinaryFile(this.path, context);
    if (!bytes.ok) return bytes;
    scanner.push(bytes.value);
    return ok(scanner.finish());
  }

  async close(_context: Context): Promise<void> {
    this.closed = true;
  }
}

class SshDirReader implements DirReader {
  private readonly entries: FileInfo[];
  private index = 0;
  private closed = false;
  private readonly path: string;

  constructor(entries: FileInfo[], path: string) {
    this.entries = entries;
    this.path = path;
  }

  async next(
    maxEntries: number,
    context: Context,
  ): Promise<Result<{ entries: FileInfo[]; done: boolean }, FileError>> {
    const aborted = abortFileResult<{ entries: FileInfo[]; done: boolean }>(
      context.abortSignal,
      this.path,
    );
    if (aborted) return aborted;
    if (this.closed) return err(new FileError("invalid", "Directory reader is closed", this.path));
    if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
      return err(new FileError("invalid", "maxEntries must be a positive safe integer", this.path));
    }
    const slice = this.entries.slice(this.index, this.index + maxEntries);
    this.index += slice.length;
    return ok({ entries: slice, done: this.index >= this.entries.length });
  }

  async close(_context: Context): Promise<void> {
    this.closed = true;
  }
}

/**
 * `ExecutionEnv` backed by OpenSSH (`ssh -T`), optionally multiplexed via ControlMaster.
 * Lets Eta's built-in tools (`exec`, `read`, `write`, `edit`, `find`, `grep`, `ls`) operate
 * natively against any remote SSH host without installing a daemon on the remote server.
 */
export class SshExecutionEnv implements ExecutionEnv {
  readonly id: string;
  readonly binding: SshBinding;
  cwd: string;

  private readonly sshBinary: string;
  private readonly multiplex: boolean;
  private readonly controlPersistSeconds: number;
  private readonly connectTimeoutSeconds: number;
  private readonly controlPath: string | undefined;
  private readonly tempDir: string | undefined;
  private readonly spawnEnv: NodeJS.ProcessEnv | undefined;
  private readonly activeChildren = new Set<ChildProcess>();
  private readonly activeWatchers = new Set<FileWatcher>();
  private remoteHome: string | undefined;
  private remoteHomePromise: Promise<string> | undefined;

  constructor(options: SshExecutionEnvOptions) {
    this.binding = validateSshBinding(options.binding);
    this.sshBinary = options.sshBinary ?? "ssh";
    this.multiplex = options.multiplex ?? true;
    this.controlPersistSeconds = options.controlPersistSeconds ?? 60;
    this.connectTimeoutSeconds = options.connectTimeoutSeconds ?? 10;
    this.tempDir = options.tempDir;
    this.spawnEnv = options.env;
    this.remoteHome = options.remoteHome;
    this.cwd = options.cwd ?? this.binding.remoteCwd ?? "~";
    this.controlPath = this.multiplex
      ? computeControlPath(this.binding, { tempDir: this.tempDir })
      : undefined;
    const hostPart = this.binding.host ?? this.binding.target;
    const userPart = this.binding.user ? `${this.binding.user}@` : "";
    this.id = `ssh:${userPart}${hostPart}:${this.binding.port ?? 22}`;
  }

  private buildArgs(remoteCommand: string): string[] {
    return [
      ...buildSshBaseArgs(this.binding, {
        connectTimeoutSeconds: this.connectTimeoutSeconds,
        multiplex: this.multiplex,
        controlPersistSeconds: this.controlPersistSeconds,
        controlPath: this.controlPath,
        tempDir: this.tempDir,
      }),
      remoteCommand,
    ];
  }

  private async ensureRemoteHome(context: Context): Promise<Result<string, FileError>> {
    const aborted = abortFileResult<string>(context.abortSignal, "~");
    if (aborted) return aborted;
    if (this.remoteHome) return ok(this.remoteHome);
    if (!this.remoteHomePromise) {
      // Run the shared lookup with BACKGROUND_CONTEXT so aborting one caller cannot poison concurrent callers.
      const pending = (async () => {
        const res = await this.runRemoteHelper('printf "%s" "$HOME"', BACKGROUND_CONTEXT);
        if (!res.ok) throw res.error;
        if (res.value.exitCode !== 0) {
          throw mapRemoteFileError(res.value.exitCode, res.value.stderr, "~");
        }
        const home = res.value.stdout.toString("utf8").trim();
        return home || "/";
      })();
      void pending.catch(() => {
        if (this.remoteHomePromise === pending) this.remoteHomePromise = undefined;
      });
      this.remoteHomePromise = pending;
    }

    const activePromise = this.remoteHomePromise;
    const signal = context.abortSignal;
    let onAbort: (() => void) | undefined;
    try {
      const home = await (signal
        ? new Promise<string>((resolve, reject) => {
            if (signal.aborted) {
              reject(new FileError("aborted", "aborted", "~"));
              return;
            }
            onAbort = () => reject(new FileError("aborted", "aborted", "~"));
            signal.addEventListener("abort", onAbort, { once: true });
            activePromise.then(resolve, reject);
          })
        : activePromise);
      this.remoteHome = home;
      return ok(home);
    } catch (error) {
      return err(
        error instanceof FileError ? error : new FileError("unknown", toError(error).message, "~"),
      );
    } finally {
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }

  private async resolveRemotePath(
    path: string,
    context: Context,
  ): Promise<Result<string, FileError>> {
    let normalized = path;
    if (normalized === "~" || normalized.startsWith("~/")) {
      const home = await this.ensureRemoteHome(context);
      if (!home.ok) return home;
      normalized = normalized === "~" ? home.value : posix.join(home.value, normalized.slice(2));
    }
    if (posix.isAbsolute(normalized)) {
      return ok(posix.normalize(normalized));
    }

    let base = this.cwd;
    if (base === "~" || base.startsWith("~/")) {
      const home = await this.ensureRemoteHome(context);
      if (!home.ok) return home;
      base = base === "~" ? home.value : posix.join(home.value, base.slice(2));
    }
    return ok(posix.resolve(base, normalized));
  }

  /** @internal */
  async runRemoteHelper(
    script: string,
    context: Context,
    stdinData?: Uint8Array | string,
  ): Promise<Result<RemoteCommandOutput, FileError>> {
    const aborted = abortFileResult<RemoteCommandOutput>(context.abortSignal);
    if (aborted) return aborted;

    const args = this.buildArgs(`sh -c ${shellQuotePosix(script)}`);

    return await new Promise<Result<RemoteCommandOutput, FileError>>((resolve) => {
      let settled = false;
      const stdoutChunks: Buffer[] = [];
      let stderr = "";
      let child: ChildProcess;

      try {
        child = spawn(this.sshBinary, args, {
          stdio: [stdinData !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
          windowsHide: true,
          env: this.spawnEnv,
        });
      } catch (error) {
        const cause = toError(error);
        resolve(err(new FileError("unknown", cause.message, undefined, cause)));
        return;
      }

      this.activeChildren.add(child);

      const finish = (result: Result<RemoteCommandOutput, FileError>) => {
        if (settled) return;
        settled = true;
        this.activeChildren.delete(child);
        context.abortSignal?.removeEventListener("abort", onAbort);
        resolve(result);
      };

      const onAbort = () => {
        if (child.pid) killProcessTree(child.pid);
        finish(err(new FileError("aborted", "aborted")));
      };
      context.abortSignal?.addEventListener("abort", onAbort, { once: true });

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        if (stderr.length < 64 * 1024) stderr += chunk;
      });
      child.once("error", (error) => {
        finish(err(new FileError("unknown", error.message, undefined, error)));
      });
      child.once("close", (code) => {
        finish(
          ok({
            exitCode: code ?? 1,
            stdout: Buffer.concat(stdoutChunks),
            stderr,
          }),
        );
      });

      if (stdinData !== undefined && child.stdin) {
        child.stdin.on("error", () => {
          // Broken pipe is reported via child exit code / stderr.
        });
        child.stdin.end(stdinData);
      }
    });
  }

  async absolutePath(path: string, context: Context): Promise<Result<string, FileError>> {
    const aborted = abortFileResult<string>(context.abortSignal, path);
    if (aborted) return aborted;
    return await this.resolveRemotePath(path, context);
  }

  async joinPath(parts: string[], context: Context): Promise<Result<string, FileError>> {
    const aborted = abortFileResult<string>(context.abortSignal);
    if (aborted) return aborted;
    return ok(posix.join(...parts));
  }

  async readBinaryFile(path: string, context: Context): Promise<Result<Uint8Array, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const script =
      `if [ ! -e ${quoted} ]; then exit ${EXIT_NOT_FOUND}; fi; ` +
      `if [ -d ${quoted} ]; then exit ${EXIT_IS_DIRECTORY}; fi; ` +
      `cat -- ${quoted}`;
    const res = await this.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    return ok(
      new Uint8Array(
        res.value.stdout.buffer,
        res.value.stdout.byteOffset,
        res.value.stdout.byteLength,
      ),
    );
  }

  async readTextFile(path: string, context: Context): Promise<Result<string, FileError>> {
    const bytes = await this.readBinaryFile(path, context);
    if (!bytes.ok) return bytes;
    return ok(new TextDecoder("utf-8").decode(bytes.value));
  }

  async openTextLineReader(
    path: string,
    context: Context,
  ): Promise<Result<TextLineReader, FileError>> {
    const bytes = await this.readBinaryFile(path, context);
    if (!bytes.ok) return bytes;
    return ok(new SshTextLineReader(bytes.value, path));
  }

  async readTextLines(
    path: string,
    options: { maxLines?: number } | undefined,
    context: Context,
  ): Promise<Result<string[], FileError>> {
    const reader = await this.openTextLineReader(path, context);
    if (!reader.ok) return reader;
    const maxLines = options?.maxLines ?? Number.POSITIVE_INFINITY;
    const lines: string[] = [];
    try {
      while (lines.length < maxLines) {
        const next = await reader.value.readLine(context);
        if (!next.ok) return next;
        if (next.value === undefined) break;
        lines.push(next.value.text);
      }
      return ok(lines);
    } finally {
      await reader.value.close(context);
    }
  }

  async openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    context: Context,
  ): Promise<Result<BinaryReader, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const info = await this.fileInfo(resolved.value, context);
    if (!info.ok) return info;

    if (options?.noFollow && info.value.kind === "symlink") {
      return err(new FileError("invalid", "Refusing to follow a symbolic link", resolved.value));
    }
    if (info.value.kind === "directory") {
      return err(new FileError("is_directory", "Path is a directory", resolved.value));
    }
    if (info.value.kind === "symlink") {
      // Follow symlink target to verify regular file and retrieve its size.
      const canonical = await this.canonicalPath(resolved.value, context);
      if (!canonical.ok) return canonical;
      const targetInfo = await this.fileInfo(canonical.value, context);
      if (!targetInfo.ok) return targetInfo;
      if (targetInfo.value.kind === "directory") {
        return err(new FileError("is_directory", "Path is a directory", resolved.value));
      }
      if (targetInfo.value.kind !== "file") {
        return err(new FileError("invalid", "Unsupported file type", resolved.value));
      }
      return ok(
        new SshBinaryReader(this, resolved.value, { ...targetInfo.value, path: resolved.value }),
      );
    }

    return ok(new SshBinaryReader(this, resolved.value, info.value));
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const script = `if [ -d ${quoted} ]; then exit ${EXIT_IS_DIRECTORY}; fi; ` + `cat > ${quoted}`;
    const res = await this.runRemoteHelper(script, context, content);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    return ok(undefined);
  }

  async appendFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const script = `if [ -d ${quoted} ]; then exit ${EXIT_IS_DIRECTORY}; fi; ` + `cat >> ${quoted}`;
    const res = await this.runRemoteHelper(script, context, content);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    return ok(undefined);
  }

  async truncateFile(
    path: string,
    size: number,
    context: Context,
  ): Promise<Result<void, FileError>> {
    if (!Number.isSafeInteger(size) || size < 0) {
      return err(new FileError("invalid", "Size must be a non-negative safe integer", path));
    }
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const script =
      `if [ ! -e ${quoted} ]; then exit ${EXIT_NOT_FOUND}; fi; ` +
      `if [ -d ${quoted} ]; then exit ${EXIT_IS_DIRECTORY}; fi; ` +
      `if command -v truncate >/dev/null 2>&1; then truncate -s ${size} -- ${quoted}; ` +
      `elif command -v python3 >/dev/null 2>&1; then python3 -c 'import os,sys; os.truncate(sys.argv[1], int(sys.argv[2]))' ${quoted} ${size}; ` +
      `else exit ${EXIT_INVALID}; fi`;
    const res = await this.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    return ok(undefined);
  }

  async flushFile(path: string, context: Context): Promise<Result<void, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const res = await this.runRemoteHelper(
      `if [ ! -e ${quoted} ]; then exit ${EXIT_NOT_FOUND}; fi`,
      context,
    );
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    return ok(undefined);
  }

  async renameFile(
    sourcePath: string,
    destinationPath: string,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const src = await this.resolveRemotePath(sourcePath, context);
    if (!src.ok) return src;
    const dst = await this.resolveRemotePath(destinationPath, context);
    if (!dst.ok) return dst;
    const quotedSrc = shellQuotePosix(src.value);
    const quotedDst = shellQuotePosix(dst.value);
    const script = `if [ ! -e ${quotedSrc} ] && [ ! -L ${quotedSrc} ]; then exit ${EXIT_NOT_FOUND}; fi; mv -f -- ${quotedSrc} ${quotedDst}`;
    const res = await this.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, src.value));
    }
    return ok(undefined);
  }

  async fileInfo(path: string, context: Context): Promise<Result<FileInfo, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const script =
      `p=${quoted}; ` +
      `if [ ! -e "$p" ] && [ ! -L "$p" ]; then exit ${EXIT_NOT_FOUND}; fi; ` +
      `if [ -L "$p" ]; then kind=symlink; elif [ -d "$p" ]; then kind=directory; elif [ -f "$p" ]; then kind=file; else exit ${EXIT_INVALID}; fi; ` +
      `meta=$(stat -c '%s %Y' "$p" 2>/dev/null || stat -f '%z %m' "$p" 2>/dev/null || echo '0 0'); ` +
      `printf '%s %s\\n' "$kind" "$meta"`;

    const res = await this.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }

    const line = res.value.stdout.toString("utf8").trim();
    const parts = line.split(/\s+/);
    const kind = parseFileKind(parts[0] ?? "");
    if (!kind) {
      return err(new FileError("invalid", "Unsupported file type", resolved.value));
    }
    const size = Number(parts[1] ?? "0");
    const mtimeSec = Number(parts[2] ?? "0");
    return ok({
      name: posix.basename(resolved.value),
      path: resolved.value,
      kind,
      size: Number.isFinite(size) ? size : 0,
      mtimeMs: Number.isFinite(mtimeSec) ? mtimeSec * 1000 : 0,
    });
  }

  async listDir(path: string, context: Context): Promise<Result<FileInfo[], FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const pyScript = [
      "import os, stat, sys",
      "root = sys.argv[1]",
      "if not os.path.exists(root): sys.exit(44)",
      "if not os.path.isdir(root): sys.exit(46)",
      "for entry in os.scandir(root):",
      "  try:",
      "    st = entry.stat(follow_symlinks=False)",
      "  except OSError:",
      "    continue",
      "  m = st.st_mode",
      "  if stat.S_ISLNK(m): k = 'symlink'",
      "  elif stat.S_ISDIR(m): k = 'directory'",
      "  elif stat.S_ISREG(m): k = 'file'",
      "  else: continue",
      "  sys.stdout.buffer.write(f'{k}\\t{st.st_size}\\t{int(st.st_mtime*1000)}\\t{entry.name}\\0'.encode('utf-8','surrogateescape'))",
    ].join("\n");

    const posixFallback =
      `d=${quoted}; ` +
      `if [ ! -e "$d" ]; then exit ${EXIT_NOT_FOUND}; fi; ` +
      `if [ ! -d "$d" ]; then exit ${EXIT_NOT_DIRECTORY}; fi; ` +
      `for p in "$d"/* "$d"/.[!.]* "$d"/..?*; do ` +
      `[ -e "$p" ] || [ -L "$p" ] || continue; ` +
      `n="\${p##*/}"; ` +
      `if [ -L "$p" ]; then k=symlink; elif [ -d "$p" ]; then k=directory; elif [ -f "$p" ]; then k=file; else continue; fi; ` +
      `m=$(stat -c '%s\\t%Y' "$p" 2>/dev/null || stat -f '%z\\t%m' "$p" 2>/dev/null || printf '0\\t0'); ` +
      `sz=$(printf '%s' "$m" | cut -f1); mt=$(printf '%s' "$m" | cut -f2); ` +
      `printf '%s\\t%s\\t%s000\\t%s\\000' "$k" "$sz" "$mt" "$n"; ` +
      `done`;

    const script =
      `if command -v python3 >/dev/null 2>&1; then python3 -c ${shellQuotePosix(pyScript)} ${quoted}; ` +
      `else ${posixFallback}; fi`;

    const res = await this.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }

    const entries: FileInfo[] = [];
    const raw = res.value.stdout.toString("utf8");
    for (const record of raw.split("\0")) {
      if (!record) continue;
      const firstTab = record.indexOf("\t");
      const secondTab = record.indexOf("\t", firstTab + 1);
      const thirdTab = record.indexOf("\t", secondTab + 1);
      if (firstTab === -1 || secondTab === -1 || thirdTab === -1) continue;
      const kind = parseFileKind(record.slice(0, firstTab));
      if (!kind) continue;
      const size = Number(record.slice(firstTab + 1, secondTab));
      const mtimeMs = Number(record.slice(secondTab + 1, thirdTab));
      const name = record.slice(thirdTab + 1);
      if (!name || name === "." || name === "..") continue;
      entries.push({
        name,
        path: posix.join(resolved.value, name),
        kind,
        size: Number.isFinite(size) ? size : 0,
        mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0,
      });
    }

    return ok(entries);
  }

  async openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
    const entries = await this.listDir(path, context);
    if (!entries.ok) return entries;
    return ok(new SshDirReader(entries.value, path));
  }

  async watch(
    targets: readonly WatchTarget[],
    onChange: (change: FileChange) => void,
    context: Context,
  ): Promise<Result<FileWatcher, FileError>> {
    const aborted = abortFileResult<FileWatcher>(context.abortSignal);
    if (aborted) return aborted;

    const resolvedTargets: string[] = [];
    for (const target of targets) {
      const abortedLoop = abortFileResult<FileWatcher>(context.abortSignal);
      if (abortedLoop) return abortedLoop;
      const resolved = await this.resolveRemotePath(target.path, context);
      if (resolved.ok) resolvedTargets.push(resolved.value);
    }

    let stopped = false;
    const snapshot = new Map<string, string>();
    const capture = async (pollContext: Context): Promise<string[]> => {
      const changed: string[] = [];
      for (const path of resolvedTargets) {
        if (stopped || pollContext.abortSignal?.aborted) return changed;
        const info = await this.fileInfo(path, pollContext);
        if (stopped || pollContext.abortSignal?.aborted) return changed;
        const sig = info.ok
          ? `${info.value.kind}:${info.value.size}:${info.value.mtimeMs}`
          : "missing";
        const prev = snapshot.get(path);
        if (prev !== undefined && prev !== sig) {
          changed.push(path);
        }
        snapshot.set(path, sig);
      }
      return changed;
    };

    await capture(context);
    const abortedAfterCapture = abortFileResult<FileWatcher>(context.abortSignal);
    if (abortedAfterCapture) return abortedAfterCapture;

    let polling = false;
    const timer = setInterval(() => {
      if (stopped || polling) return;
      polling = true;
      void capture(BACKGROUND_CONTEXT)
        .then((changed) => {
          if (!stopped && changed.length > 0) {
            onChange({ kind: "paths", paths: changed });
          }
        })
        .catch(() => {})
        .finally(() => {
          polling = false;
        });
    }, WATCH_POLL_INTERVAL_MS);
    timer.unref?.();

    const watcher: FileWatcher = {
      mode: "polling",
      stop: async () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        this.activeWatchers.delete(watcher);
      },
    };

    this.activeWatchers.add(watcher);
    return ok(watcher);
  }

  async canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const script =
      `p=${quoted}; ` +
      `if [ ! -e "$p" ]; then exit ${EXIT_NOT_FOUND}; fi; ` +
      `if command -v realpath >/dev/null 2>&1; then realpath -- "$p"; ` +
      `elif command -v python3 >/dev/null 2>&1; then python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$p"; ` +
      `elif [ -d "$p" ]; then (cd -- "$p" && pwd -P); ` +
      `else d=$(dirname -- "$p"); b=$(basename -- "$p"); printf '%s/%s\\n' "$(cd -- "$d" && pwd -P)" "$b"; fi`;

    const res = await this.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    const output = res.value.stdout.toString("utf8").trim();
    return ok(output || resolved.value);
  }

  async exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const quoted = shellQuotePosix(resolved.value);
    const res = await this.runRemoteHelper(
      `if [ -e ${quoted} ] || [ -L ${quoted} ]; then printf 1; else printf 0; fi`,
      context,
    );
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    return ok(res.value.stdout.toString("utf8").trim() === "1");
  }

  async createDir(
    path: string,
    options: { recursive?: boolean } | undefined,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const flag = options?.recursive ? "-p " : "";
    const res = await this.runRemoteHelper(
      `mkdir ${flag}-- ${shellQuotePosix(resolved.value)}`,
      context,
    );
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    return ok(undefined);
  }

  async remove(
    path: string,
    options: { recursive?: boolean; force?: boolean } | undefined,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const resolved = await this.resolveRemotePath(path, context);
    if (!resolved.ok) return resolved;
    const flags = `${options?.recursive ? "r" : ""}${options?.force ? "f" : ""}`;
    const flagArg = flags ? `-${flags} ` : "";
    const quoted = shellQuotePosix(resolved.value);
    const guard = options?.force
      ? ""
      : `if [ ! -e ${quoted} ] && [ ! -L ${quoted} ]; then exit ${EXIT_NOT_FOUND}; fi; `;
    const res = await this.runRemoteHelper(`${guard}rm ${flagArg}-- ${quoted}`, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr, resolved.value));
    }
    return ok(undefined);
  }

  async createTempDir(
    prefix: string | undefined,
    context: Context,
  ): Promise<Result<string, FileError>> {
    const safePrefix = (prefix ?? "eta-").replace(/[^A-Za-z0-9._-]/g, "_");
    const script = `mktemp -d "\${TMPDIR:-/tmp}/${safePrefix}XXXXXX"`;
    const res = await this.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr));
    }
    return ok(res.value.stdout.toString("utf8").trim());
  }

  async createTempFile(
    options: { prefix?: string; suffix?: string } | undefined,
    context: Context,
  ): Promise<Result<string, FileError>> {
    const safePrefix = (options?.prefix ?? "eta-").replace(/[^A-Za-z0-9._-]/g, "_");
    const safeSuffix = (options?.suffix ?? "").replace(/[^A-Za-z0-9._-]/g, "_");
    const script = safeSuffix
      ? `f=$(mktemp "\${TMPDIR:-/tmp}/${safePrefix}XXXXXX") && mv -- "$f" "$f${safeSuffix}" && printf '%s' "$f${safeSuffix}"`
      : `mktemp "\${TMPDIR:-/tmp}/${safePrefix}XXXXXX"`;
    const res = await this.runRemoteHelper(script, context);
    if (!res.ok) return err(res.error);
    if (res.value.exitCode !== 0) {
      return err(mapRemoteFileError(res.value.exitCode, res.value.stderr));
    }
    return ok(res.value.stdout.toString("utf8").trim());
  }

  async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const signal = context.abortSignal;
    if (signal?.aborted) return err(new ExecutionError("aborted", "aborted"));
    const timeoutMsResult = resolveTimeoutMs(options?.timeout);
    if (!timeoutMsResult.ok) return err(timeoutMsResult.error);
    const timeoutMs = timeoutMsResult.value;

    const targetCwd =
      options?.cwd === undefined
        ? this.cwd
        : options.cwd === "~" || options.cwd.startsWith("~/") || posix.isAbsolute(options.cwd)
          ? options.cwd
          : this.cwd === "~"
            ? `~/${options.cwd}`
            : posix.join(this.cwd, options.cwd);
    const cwdExpr =
      targetCwd === "~"
        ? '"$HOME"'
        : targetCwd.startsWith("~/")
          ? `"$HOME"/${shellQuotePosix(targetCwd.slice(2))}`
          : shellQuotePosix(targetCwd);

    const envAssignments: string[] = [];
    if (options?.env) {
      for (const [key, value] of Object.entries(options.env)) {
        if (!ENV_KEY_PATTERN.test(key)) continue;
        envAssignments.push(`${key}=${shellQuotePosix(value)}`);
      }
    }
    const envPrefix =
      options?.inheritEnv === false
        ? `env -i ${envAssignments.join(" ")} `
        : envAssignments.length > 0
          ? `env ${envAssignments.join(" ")} `
          : "";

    let execSegment: string;
    if (typeof command === "string") {
      execSegment = `${envPrefix}sh -c ${shellQuotePosix(command)}`;
    } else {
      if (command.length === 0) {
        return err(new ExecutionError("spawn_error", "Empty argv: no program to run"));
      }
      execSegment = `${envPrefix}${command.map((arg) => shellQuotePosix(arg)).join(" ")}`;
    }

    const remoteCommand = `cd -- ${cwdExpr} && ${execSegment}`;
    const args = this.buildArgs(remoteCommand);

    return await new Promise<Result<ShellExecResult, ExecutionError>>((resolve) => {
      let settled = false;
      let timedOut = false;
      let callbackError: ExecutionError | undefined;
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let child: ChildProcess;

      const stdoutDecoder = new StreamDecoder();
      const stderrDecoder = new StreamDecoder();

      const spillChunks: string[] = [];
      let seenBytes = 0;
      let seenNewlines = 0;
      let spilled = false;

      const recordSpill = (text: string): void => {
        if (!options?.spill || text.length === 0) return;
        seenBytes += Buffer.byteLength(text, "utf8");
        for (let i = 0; i < text.length; i += 1) {
          if (text.charCodeAt(i) === 10) seenNewlines += 1;
        }
        if (seenBytes > options.spill.afterBytes || seenNewlines > options.spill.afterLines) {
          spilled = true;
        }
        // Cap retained in-memory spill buffer at 8 MiB to keep host heap bounded.
        if (seenBytes <= 8 * 1024 * 1024) {
          spillChunks.push(text);
        }
      };

      const emit = (text: string, stream: ShellOutputInfo["stream"]): void => {
        if (settled || text.length === 0) return;
        recordSpill(text);
        if (!options?.onOutput || callbackError) return;
        try {
          options.onOutput(text, context, { stream });
        } catch (error) {
          const cause = toError(error);
          callbackError = new ExecutionError("callback_error", cause.message, cause);
          if (child.pid) killProcessTree(child.pid);
        }
      };

      const settle = (result: Result<ShellExecResult, ExecutionError>) => {
        if (settled) return;
        settled = true;
        if (timeoutId) clearTimeout(timeoutId);
        signal?.removeEventListener("abort", onAbort);
        this.activeChildren.delete(child);
        resolve(result);
      };

      try {
        child = spawn(this.sshBinary, args, {
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
          windowsHide: true,
          env: this.spawnEnv,
        });
      } catch (error) {
        const cause = toError(error);
        resolve(err(new ExecutionError("spawn_error", cause.message, cause)));
        return;
      }

      this.activeChildren.add(child);

      const onAbort = () => {
        if (child.pid) killProcessTree(child.pid);
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      if (timeoutMs !== undefined) {
        timeoutId = setTimeout(() => {
          timedOut = true;
          if (child.pid) killProcessTree(child.pid);
        }, timeoutMs);
        timeoutId.unref?.();
      }

      child.stdout?.on("data", (chunk: Buffer) => {
        emit(stdoutDecoder.decode(chunk), "stdout");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        emit(stderrDecoder.decode(chunk), "stderr");
      });

      child.once("error", (error: NodeJS.ErrnoException) => {
        settle(err(new ExecutionError("spawn_error", error.message, error)));
      });

      child.once("close", (code) => {
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = undefined;
        }
        signal?.removeEventListener("abort", onAbort);
        this.activeChildren.delete(child);
        const abortedBeforeClose = Boolean(signal?.aborted);

        emit(stdoutDecoder.decode(), "stdout");
        emit(stderrDecoder.decode(), "stderr");

        const finalize = async () => {
          let spillPath: string | undefined;
          if (spilled && spillChunks.length > 0 && !abortedBeforeClose) {
            const tempFile = await this.createTempFile(
              { prefix: "eta-ssh-output-", suffix: ".log" },
              BACKGROUND_CONTEXT,
            );
            if (tempFile.ok) {
              const written = await this.writeFile(
                tempFile.value,
                spillChunks.join(""),
                BACKGROUND_CONTEXT,
              );
              if (written.ok) spillPath = tempFile.value;
            }
          }

          if (callbackError) {
            settle(err(callbackError));
            return;
          }
          if (timedOut) {
            const timeoutErr = new ExecutionError(
              "timeout",
              `Command timed out after ${options?.timeout ?? 0}s`,
            );
            if (spillPath) timeoutErr.spillPath = spillPath;
            settle(err(timeoutErr));
            return;
          }
          if (abortedBeforeClose) {
            const abortErr = new ExecutionError("aborted", "aborted");
            if (spillPath) abortErr.spillPath = spillPath;
            settle(err(abortErr));
            return;
          }
          settle(ok({ exitCode: code ?? 1, ...(spillPath ? { spillPath } : {}) }));
        };

        void finalize();
      });
    });
  }

  async cleanup(context: Context): Promise<void> {
    for (const watcher of this.activeWatchers) {
      await watcher.stop(context).catch(() => undefined);
    }
    this.activeWatchers.clear();

    for (const child of this.activeChildren) {
      if (child.pid) killProcessTree(child.pid);
    }
    this.activeChildren.clear();

    if (this.multiplex && this.controlPath) {
      await closeSshControlMaster(this.binding, {
        sshBinary: this.sshBinary,
        controlPath: this.controlPath,
        tempDir: this.tempDir,
        env: this.spawnEnv,
      });
    }
  }
}
