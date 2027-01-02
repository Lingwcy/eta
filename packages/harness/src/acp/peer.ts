import { spawn, type ChildProcess } from "node:child_process";
import { buildChildEnv } from "../binary.ts";
import { NdjsonLineSplitter } from "../ndjson.ts";

export type Fields = Record<string, unknown>;

export function record(value: unknown): Fields | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

export function objects(values: unknown): Fields[] {
  return Array.isArray(values) ? values.map(record).filter((item) => item !== undefined) : [];
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export const MAX_ACP_BYTES = 32 * 1024 * 1024;
const MAX_INCOMING = 128;
const CLOSE_TERM_MS = 1500;
const CLOSE_KILL_MS = 4000;

/** An error the agent itself answered with, as opposed to a local transport failure. */
export class AcpAgentError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }

  /** The agent's words, wherever it put them. */
  get detail(): string {
    const data = record(this.data);
    const words = [
      typeof this.data === "string" ? this.data : undefined,
      data?.details,
      data?.message,
    ].find((item) => typeof item === "string" && item.trim());
    return typeof words === "string" ? words : this.message;
  }
}

/** The process or its pipes are gone; nothing else can be sent on this connection. */
export class AcpClosedError extends Error {}

export class AcpTimeoutError extends Error {}

export class AcpUnsupportedError extends Error {}

export interface AcpPeerOptions {
  readonly name: string;
  readonly binary: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly onNotification: (method: string, params: Fields) => void;
  /** Rejecting with AcpUnsupportedError answers "method not found". */
  readonly onRequest: (method: string, params: Fields, signal: AbortSignal) => Promise<unknown>;
}

interface Pending {
  readonly method: string;
  readonly resolve: (result: Fields) => void;
  readonly reject: (error: Error) => void;
}

/** npm installs CLIs as .cmd shims on Windows, which only cmd.exe can start. Arguments are fixed flags. */
function start(options: AcpPeerOptions): ChildProcess {
  const shared = {
    cwd: options.cwd,
    env: buildChildEnv(options.env),
    stdio: "pipe" as const,
    windowsHide: true,
  };
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(options.binary)) {
    const line = [options.binary, ...options.args].map((part) => `"${part}"`).join(" ");
    return spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], {
      ...shared,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(options.binary, [...options.args], shared);
}

/**
 * JSON-RPC over a CLI's stdio. A single bad line, a late answer or an unknown method affects only
 * itself: the connection fails only when the process or its pipes do.
 */
export class AcpPeer {
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, Pending>();
  private readonly incoming = new Map<string | number, AbortController>();
  private readonly exited: Promise<void>;
  private sequence = 0;
  private stderr = "";
  private failure: Error | undefined;
  private closing: Promise<void> | undefined;

  private readonly options: AcpPeerOptions;

  constructor(options: AcpPeerOptions) {
    this.options = options;
    this.child = start(options);
    const { stdin, stdout, stderr } = this.child;
    const splitter = new NdjsonLineSplitter({
      maxLineBytes: MAX_ACP_BYTES,
      onLine: (line) => this.receive(line),
      onOversizedLine: (bytes, head) => this.receiveOversized(bytes, head),
    });
    stdout!.on("data", (chunk: Buffer) => splitter.push(chunk));
    stdout!.on("end", () => {
      splitter.flush();
      // Output usually ends because the process is exiting; its exit code says more.
      setTimeout(() => this.fail("closed its connection"), 1000).unref();
    });
    stderr!.setEncoding("utf8").on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    const broken = (error: Error) => this.fail(error.message);
    this.child.on("error", broken);
    for (const stream of [stdin!, stdout!, stderr!]) stream.on("error", broken);
    this.exited = new Promise((resolve) => {
      this.child.once("error", () => {
        if (this.child.pid === undefined) resolve();
      });
      this.child.once("exit", (code, signal) => {
        // A descendant may hold the pipes open; give buffered output a moment, then stop waiting.
        const drain = setTimeout(() => {
          this.fail(`exited (${signal ?? code})`);
          resolve();
        }, 1000);
        drain.unref?.();
        this.child.once("close", () => {
          clearTimeout(drain);
          this.fail(`exited (${signal ?? code})`);
          resolve();
        });
      });
    });
  }

  get closed(): boolean {
    return this.failure !== undefined || this.closing !== undefined;
  }

  /** Prompts pass no timeout: a turn ends when the agent answers, exits or the user stops it. */
  async request(method: string, params: Fields, timeoutMs?: number): Promise<Fields> {
    if (this.failure) throw this.failure;
    if (this.closing) throw new AcpClosedError(`${this.options.name} is closing`);
    const id = ++this.sequence;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Fields>((resolve, reject) => {
        this.pending.set(id, { method, resolve, reject });
        if (timeoutMs !== undefined)
          timer = setTimeout(() => {
            this.cancelRequest(id);
            reject(new AcpTimeoutError(`${this.options.name} did not answer ${method} in time`));
          }, timeoutMs);
        this.send({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  notify(method: string, params: Fields): void {
    if (this.closed) return;
    try {
      this.send({ method, params });
    } catch {
      // The connection is failing; its owner learns that from the request it is waiting on.
    }
  }

  /** Withdraws every question the agent is still waiting on. */
  abortIncoming(): void {
    for (const controller of this.incoming.values()) controller.abort();
  }

  /** Ends stdin so the CLI can save its session, then escalates. Safe to call repeatedly. */
  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    this.abortIncoming();
    const error = new AcpClosedError(`${this.options.name} is closing`);
    for (const item of this.pending.values()) item.reject(error);
    const { stdin, stdout, stderr } = this.child;
    stdin?.end();
    const safeKill = (signal: NodeJS.Signals) => {
      try {
        this.child.kill(signal);
      } catch {
        // The child may have already exited.
      }
    };
    const terminate = setTimeout(() => safeKill("SIGTERM"), CLOSE_TERM_MS);
    terminate.unref?.();
    const kill = setTimeout(() => {
      safeKill("SIGKILL");
      for (const stream of [stdin, stdout, stderr]) stream?.destroy();
    }, CLOSE_KILL_MS);
    kill.unref?.();
    await this.exited;
    clearTimeout(terminate);
    clearTimeout(kill);
  }

  private cancelRequest(id: number): void {
    this.notify("$/cancel_request", { requestId: id });
  }

  private fail(reason: string): void {
    if (this.failure) return;
    const detail = this.stderr.trim();
    this.failure = new AcpClosedError(
      `${this.options.name} ${reason}${detail ? `: ${detail}` : ""}`,
    );
    this.abortIncoming();
    for (const item of this.pending.values()) item.reject(this.failure);
  }

  private send(message: Fields): void {
    const frame = `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;
    if (Buffer.byteLength(frame) > MAX_ACP_BYTES)
      throw new Error(`Message to ${this.options.name} exceeds 32 MiB`);
    const { stdin } = this.child;
    if (!stdin?.writable) throw new AcpClosedError(`${this.options.name} closed its input`);
    if (stdin.writableLength > MAX_ACP_BYTES)
      throw new Error(`${this.options.name} stopped reading its input`);
    stdin.write(frame);
  }

  private reply(id: string | number, body: Fields): void {
    if (this.closed) return;
    try {
      this.send({ id, ...body });
    } catch {
      // Same as notify(): a broken pipe surfaces through the pending request.
    }
  }

  private receive(line: string): void {
    let frame: Fields | undefined;
    try {
      frame = record(JSON.parse(line));
    } catch {
      return; // CLIs print notices and warnings to stdout; they are not protocol frames.
    }
    if (!frame) return;
    const { id, method } = frame;
    if (typeof method === "string") {
      const params = record(frame.params) ?? {};
      if (id === undefined || id === null) this.notification(method, params);
      else if (typeof id === "string" || typeof id === "number") this.serve(id, method, params);
      return;
    }
    const numeric = typeof id === "string" ? Number(id) : id;
    const pending = typeof numeric === "number" ? this.pending.get(numeric) : undefined;
    if (!pending) return; // The answer to a request that was already given up on.
    const error = record(frame.error);
    if (!error) {
      pending.resolve(record(frame.result) ?? {});
      return;
    }
    pending.reject(
      new AcpAgentError(
        typeof error.code === "number" ? error.code : -32603,
        string(error.message) ?? `${pending.method} failed`,
        error.data,
      ),
    );
  }

  private notification(method: string, params: Fields): void {
    if (method === "$/cancel_request") {
      const target = params.requestId;
      if (typeof target === "string" || typeof target === "number")
        this.incoming.get(target)?.abort();
      return;
    }
    try {
      this.options.onNotification(method, params);
    } catch {
      // Isolate bad notifications so subsequent frames in the same stdout chunk stay intact.
    }
  }

  private serve(id: string | number, method: string, params: Fields): void {
    if (this.incoming.has(id) || this.incoming.size >= MAX_INCOMING) {
      this.reply(id, { error: { code: -32600, message: "Too many or duplicate requests" } });
      return;
    }
    const controller = new AbortController();
    this.incoming.set(id, controller);
    void Promise.resolve()
      .then(() => this.options.onRequest(method, params, controller.signal))
      .then(
        (result) => this.reply(id, { result }),
        (error: unknown) =>
          this.reply(id, {
            error:
              error instanceof AcpUnsupportedError
                ? { code: -32601, message: `Method not found: ${method}` }
                : { code: -32603, message: "The client could not handle this request" },
          }),
      )
      .finally(() => this.incoming.delete(id));
  }

  /** An oversized answer fails its own request; an oversized update is only lost output. */
  private receiveOversized(bytes: number, head: string): void {
    if (/"method"\s*:/.test(head)) return;
    const id = /"id"\s*:\s*"?(\d+)/.exec(head)?.[1];
    const pending = id === undefined ? undefined : this.pending.get(Number(id));
    if (pending)
      pending.reject(
        new Error(
          `${this.options.name} answered ${pending.method} with ${bytes} bytes (over 32 MiB)`,
        ),
      );
    else this.fail(`sent an unreadable ${bytes} byte message`);
  }
}
