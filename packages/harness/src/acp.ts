import { spawn } from "node:child_process";
import { buildChildEnv } from "./binary.ts";
import { NdjsonLineSplitter } from "./ndjson.ts";

export type Fields = Record<string, unknown>;
export function record(value: unknown): Fields | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

export const MAX_ACP_BYTES = 32 * 1024 * 1024;
export type AcpCall = (method: string, params: Fields) => Promise<Fields>;
interface Pending {
  id: number;
  method: string;
  sessionId?: string;
  resolve: (result: Fields) => void;
  reject: (error: Error) => void;
}

/** One turn owns one process. Calls are sequential, but the agent can send updates and
 * permission requests while session/prompt is outstanding. */
export async function withAcpProcess<T>(
  binary: string,
  args: string[],
  options: {
    cwd: string;
    signal?: AbortSignal;
    update: (value: Fields) => void;
    permission: (params: Fields, signal: AbortSignal) => Promise<Fields>;
  },
  run: (call: AcpCall) => Promise<T>,
): Promise<T> {
  const { signal } = options;
  signal?.throwIfAborted();
  const child = spawn(binary, args, {
    cwd: options.cwd,
    env: buildChildEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: "true" }),
    stdio: "pipe",
  });
  const permissions = new AbortController();
  const awaiting = new Set<string | number>();
  let sequence = 0;
  let pending: Pending | undefined;
  let failure: Error | undefined;
  let stderr = "";
  let closing = false;
  let terminatedByClose = false;
  const fail = (error: Error) => {
    failure ??= error;
    permissions.abort();
    pending?.reject(failure);
    pending = undefined;
  };
  const send = (message: Fields) => {
    const frame = JSON.stringify({ jsonrpc: "2.0", ...message });
    if (Buffer.byteLength(frame) + 1 > MAX_ACP_BYTES) throw new Error("ACP message exceeds 32 MiB");
    if (child.stdin.writableLength > MAX_ACP_BYTES) throw new Error("ACP write queue is full");
    child.stdin.write(frame + "\n");
  };
  const abort = () => {
    if (
      pending?.method === "session/prompt" &&
      child.stdin.writable &&
      child.stdin.writableLength <= MAX_ACP_BYTES
    ) {
      try {
        send({ method: "session/cancel", params: { sessionId: pending.sessionId } });
      } catch {
        // Best-effort cancellation before failing the aborted turn.
      }
    }
    fail(new Error("Aborted"));
  };
  const receive = (line: string) => {
    const frame = record(JSON.parse(line));
    if (frame?.jsonrpc !== "2.0") throw new Error("Invalid ACP response");
    const { id, method } = frame;
    if (typeof method === "string") {
      const params = record(frame.params);
      const active =
        pending?.method === "session/prompt" && params?.sessionId === pending.sessionId;
      if (id !== undefined) {
        if (typeof id !== "number" && typeof id !== "string")
          throw new Error("Invalid ACP request ID");
        if (awaiting.has(id) || awaiting.size >= 32)
          throw new Error("Invalid concurrent ACP request");
        if (method !== "session/request_permission" || !params) {
          send({ id, error: { code: -32601, message: "Unsupported ACP client method" } });
        } else if (!active) {
          send({ id, result: { outcome: { outcome: "cancelled" } } });
        } else {
          const owner = pending;
          awaiting.add(id);
          void options
            .permission(params, permissions.signal)
            .then((result) => {
              awaiting.delete(id);
              if (!failure && pending === owner && !closing) send({ id, result });
            })
            .catch(fail);
        }
      } else if (active && method === "session/update") {
        const update = record(params?.update);
        if (update) options.update(update);
      }
      return;
    }
    if (!pending || id !== pending.id) throw new Error("Unmatched ACP response");
    const error = record(frame.error);
    if (error) {
      const detail = typeof error.message === "string" ? error.message : "Request failed";
      throw new Error(`Antigravity ${pending.method}: ${detail}`);
    }
    const result = record(frame.result);
    if (!result) throw new Error(`Invalid ACP result for ${pending.method}`);
    if (pending.method === "session/prompt") permissions.abort();
    pending.resolve(result);
    pending = undefined;
  };
  const splitter = new NdjsonLineSplitter({
    maxLineBytes: MAX_ACP_BYTES,
    onLine(line) {
      if (failure || closing) return;
      try {
        receive(line);
      } catch (error) {
        fail(
          error instanceof SyntaxError
            ? new Error("Malformed ACP frame")
            : error instanceof Error
              ? error
              : new Error("Invalid ACP frame"),
        );
      }
    },
    onOversizedLine: () => fail(new Error("ACP response exceeds 32 MiB")),
  });
  child.stdout.on("data", (chunk: Buffer) => splitter.push(chunk));
  child.stdout.on("end", () => {
    splitter.flush();
    if (pending)
      fail(new Error(`Antigravity ACP closed during ${pending.method}: ${stderr.trim()}`));
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
  });
  child.on("error", fail);
  child.stdin.on("error", (error) => {
    if (!closing) fail(error);
  });
  child.stdout.on("error", fail);
  child.stderr.on("error", fail);
  child.once("exit", () => {
    // A descendant may still hold a pipe. Do not leave a prompt waiting on it.
    if (pending) {
      const drain = setTimeout(() => {
        if (pending) fail(new Error(`Antigravity exited during ${pending.method}`));
      }, 1500);
      child.once("close", () => clearTimeout(drain));
    }
  });
  const closed = new Promise<void>((resolve) => {
    child.once("close", (code, reason) => {
      const expectedTeardown = terminatedByClose && !pending;
      if (!expectedTeardown && (code !== 0 || pending)) {
        fail(
          new Error(
            `Antigravity ACP exited (${reason ?? code})${pending ? ` during ${pending.method}` : ""}: ${stderr.trim()}`,
          ),
        );
      }
      resolve();
    });
  });
  const call: AcpCall = async (method, params) => {
    if (failure) throw failure;
    signal?.throwIfAborted();
    if (pending) throw new Error("Concurrent ACP request is not supported");
    if (!child.stdin.writable || child.stdout.readableEnded)
      throw new Error("Antigravity ACP stream closed");
    const id = ++sequence;
    // Prompt lifetime belongs to the host's cancellation and stream-idle policy.
    const deadline =
      method === "session/prompt"
        ? undefined
        : setTimeout(() => fail(new Error(`Antigravity ${method} timed out`)), 30_000);
    try {
      return await new Promise<Fields>((resolve, reject) => {
        pending = {
          id,
          method,
          sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined,
          resolve,
          reject,
        };
        try {
          send({ id, method, params });
        } catch (error) {
          pending = undefined;
          reject(error);
        }
      });
    } finally {
      clearTimeout(deadline);
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  let result: T;
  try {
    result = await run(call);
  } finally {
    closing = true;
    permissions.abort();
    signal?.removeEventListener("abort", abort);
    child.stdin.end();
    const terminate = setTimeout(() => {
      terminatedByClose = true;
      child.kill("SIGTERM");
    }, 1500);
    const kill = setTimeout(() => {
      terminatedByClose = true;
      child.kill("SIGKILL");
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }, 4000);
    await closed;
    clearTimeout(terminate);
    clearTimeout(kill);
  }
  if (failure) throw failure;
  return result;
}
