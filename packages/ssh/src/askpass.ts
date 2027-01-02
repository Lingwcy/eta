import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSshBaseArgs, validateSshBinding } from "./ssh-args.ts";
import {
  buildSshProbeCommand,
  classifySshStderr,
  parseSshProbeOutput,
  probeSshTarget,
} from "./transport.ts";
import type { SshAuthPrompt, SshBinding, SshConnectState } from "./types.ts";

const DEFAULT_SILENT_TIMEOUT_MS = 10_000;
const DEFAULT_INTERACTIVE_PHASE_TIMEOUT_MS = 25_000;
const DEFAULT_PROMPT_IDLE_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_CONTROL_PERSIST_SECONDS = 1800;
const SESSION_RETENTION_MS = 2 * 60_000;
const MAX_ASKPASS_REQUEST_BYTES = 16 * 1024;
const MAX_TIMER_MS = 2_147_483_647;

function normalizeTimerMs(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(value)));
}

function appendBounded(current: string, chunk: string, maxChars: number): string {
  const remaining = maxChars - current.length;
  if (remaining <= 0) return current;
  return chunk.length <= remaining ? current + chunk : current + chunk.slice(0, remaining);
}

const ASKPASS_HELPER_SOURCE = `import http from "node:http";

const prompt = process.argv[2] ?? "";
const port = Number(process.env.ETA_ASKPASS_PORT);
const token = process.env.ETA_ASKPASS_TOKEN ?? "";

if (!Number.isInteger(port) || port <= 0 || !token) {
  process.exit(1);
}

const body = JSON.stringify({ prompt });
const req = http.request(
  {
    host: "127.0.0.1",
    port,
    path: "/prompt",
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
      "x-eta-askpass-token": token,
    },
  },
  (res) => {
    let raw = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      if (raw.length < 64 * 1024) raw += chunk;
    });
    res.on("end", () => {
      if (res.statusCode !== 200) {
        process.exit(1);
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.ok === true && typeof parsed.value === "string") {
          process.stdout.write(parsed.value + "\\n", () => process.exit(0));
          return;
        }
      } catch {
        // Fall through to exit 1.
      }
      process.exit(1);
    });
  },
);

req.on("error", () => process.exit(1));
req.write(body);
req.end();
`;

/** Heuristic classifying whether an OpenSSH askpass prompt should be masked as a secret. */
export function classifyAskpassPrompt(message: string): { secret: boolean } {
  const lower = message.toLowerCase();
  if (
    lower.includes("(yes/no") ||
    lower.includes("continue connecting") ||
    lower.includes("fingerprint") ||
    lower.includes("press enter")
  ) {
    return { secret: false };
  }
  return { secret: true };
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function killSshChild(child: ChildProcess | undefined): void {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform !== "win32" && typeof child.pid === "number") {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
      // Fall back to direct kill.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited.
  }
}

interface PendingPrompt {
  readonly prompt: SshAuthPrompt;
  readonly resolve: (value: string) => void;
  readonly reject: () => void;
}

interface ManagedSession {
  state: SshConnectState;
  readonly abortController: AbortController;
  runPromise?: Promise<void>;
  child?: ChildProcess;
  pendingPrompt?: PendingPrompt;
  cleanupPromise?: Promise<void>;
  server?: Server;
  helperDir?: string;
  retentionTimer?: ReturnType<typeof setTimeout>;
}

export interface SshConnectOptions {
  readonly sshBinary?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly tempDir?: string;
  readonly controlPersistSeconds?: number;
  readonly silentTimeoutMs?: number;
  readonly interactiveTimeoutMs?: number;
  readonly promptIdleTimeoutMs?: number;
}

/**
 * Manages interactive SSH connection handshakes using OpenSSH's native `SSH_ASKPASS`
 * protocol and `ControlMaster` multiplexing.
 *
 * 1. Runs a fast silent `BatchMode=yes` probe first (zero prompt when keys are ready).
 * 2. Only when OpenSSH fails with `auth_failed` or `host_key`, starts an ephemeral
 *    authenticated loopback askpass server + private `0o700` helper script and invokes
 *    `ssh` with `SSH_ASKPASS_REQUIRE=force`, `AddKeysToAgent=yes`, and `ControlPersist=30m`.
 * 3. Cleans up temp files, sockets, and child processes deterministically on finish/cancel/dispose.
 */
export class SshConnectManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private disposed = false;

  start(binding: SshBinding, options?: SshConnectOptions): SshConnectState {
    if (this.disposed) {
      throw new Error("SSH connect manager has been disposed.");
    }
    const valid = validateSshBinding(binding);
    const id = randomUUID();
    const managed: ManagedSession = {
      state: { id, status: "connecting", target: valid.target },
      abortController: new AbortController(),
    };
    this.sessions.set(id, managed);
    managed.runPromise = this.runSession(id, managed, valid, options);
    void managed.runPromise;
    return managed.state;
  }

  read(id: string): SshConnectState | undefined {
    return this.sessions.get(id)?.state;
  }

  answer(id: string, promptId: string, value: string): SshConnectState {
    const managed = this.sessions.get(id);
    if (!managed) {
      throw new Error("SSH connection session not found.");
    }
    const pending = managed.pendingPrompt;
    if (!pending || pending.prompt.id !== promptId) {
      return managed.state;
    }
    managed.pendingPrompt = undefined;
    managed.state = { id, status: "connecting", target: managed.state.target };
    pending.resolve(value);
    return managed.state;
  }

  cancel(id: string): SshConnectState | undefined {
    const managed = this.sessions.get(id);
    if (!managed) return undefined;
    if (
      managed.state.status === "connected" ||
      managed.state.status === "failed" ||
      managed.state.status === "cancelled"
    ) {
      return managed.state;
    }
    managed.state = { id, status: "cancelled", target: managed.state.target };
    managed.abortController.abort();
    const pending = managed.pendingPrompt;
    managed.pendingPrompt = undefined;
    pending?.reject();
    killSshChild(managed.child);
    void this.cleanupResources(managed);
    this.schedulePrune(id, managed);
    return managed.state;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    const teardowns: Promise<void>[] = [];
    for (const managed of sessions) {
      if (managed.retentionTimer) {
        clearTimeout(managed.retentionTimer);
        managed.retentionTimer = undefined;
      }
      managed.abortController.abort();
      const pending = managed.pendingPrompt;
      managed.pendingPrompt = undefined;
      pending?.reject();
      killSshChild(managed.child);
      teardowns.push(
        (async () => {
          await this.cleanupResources(managed);
          await managed.runPromise;
          await this.cleanupResources(managed);
        })(),
      );
    }
    await Promise.allSettled(teardowns);
  }

  private schedulePrune(id: string, managed: ManagedSession): void {
    if (this.disposed || this.sessions.get(id) !== managed) return;
    if (managed.retentionTimer) clearTimeout(managed.retentionTimer);
    managed.retentionTimer = setTimeout(() => {
      if (this.sessions.get(id) === managed) {
        this.sessions.delete(id);
      }
    }, SESSION_RETENTION_MS);
    managed.retentionTimer.unref?.();
  }

  private cleanupResources(managed: ManagedSession): Promise<void> {
    const drain = async (): Promise<void> => {
      while (managed.server || managed.helperDir) {
        const server = managed.server;
        managed.server = undefined;
        if (server) {
          await new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections?.();
          }).catch(() => {});
        }
        const helperDir = managed.helperDir;
        managed.helperDir = undefined;
        if (helperDir) {
          await rm(helperDir, { recursive: true, force: true }).catch(() => {});
        }
      }
    };
    const previous = managed.cleanupPromise ?? Promise.resolve();
    const next = previous.then(drain, drain);
    managed.cleanupPromise = next;
    return next;
  }

  private async runSession(
    id: string,
    managed: ManagedSession,
    valid: SshBinding,
    options?: SshConnectOptions,
  ): Promise<void> {
    const controlPersistSeconds = options?.controlPersistSeconds ?? DEFAULT_CONTROL_PERSIST_SECONDS;

    // Phase 1: fast non-interactive probe (zero popup when key is already ready in agent / unencrypted).
    const silent = await probeSshTarget(valid, {
      sshBinary: options?.sshBinary,
      env: options?.env,
      tempDir: options?.tempDir,
      multiplex: true,
      controlPersistSeconds,
      timeoutMs: options?.silentTimeoutMs ?? DEFAULT_SILENT_TIMEOUT_MS,
      signal: managed.abortController.signal,
    });

    if (managed.abortController.signal.aborted || managed.state.status === "cancelled") {
      this.schedulePrune(id, managed);
      return;
    }

    if (silent.ok) {
      managed.state = { id, status: "connected", target: valid.target, result: silent };
      this.schedulePrune(id, managed);
      return;
    }

    if (silent.errorCode !== "auth_failed" && silent.errorCode !== "host_key") {
      managed.state = {
        id,
        status: "failed",
        target: valid.target,
        error: silent.error ?? "SSH connection failed.",
        ...(silent.errorCode ? { errorCode: silent.errorCode } : {}),
      };
      this.schedulePrune(id, managed);
      return;
    }

    // Phase 2: interactive SSH_ASKPASS handshake with ControlMaster + AddKeysToAgent.
    await this.runInteractiveAskpass(id, managed, valid, controlPersistSeconds, options);
  }

  private async runInteractiveAskpass(
    id: string,
    managed: ManagedSession,
    valid: SshBinding,
    controlPersistSeconds: number,
    options?: SshConnectOptions,
  ): Promise<void> {
    const startedAt = Date.now();
    const token = randomBytes(32).toString("hex");
    const phaseTimeoutMs = normalizeTimerMs(
      options?.interactiveTimeoutMs,
      DEFAULT_INTERACTIVE_PHASE_TIMEOUT_MS,
    );
    const promptIdleTimeoutMs = normalizeTimerMs(
      options?.promptIdleTimeoutMs,
      DEFAULT_PROMPT_IDLE_TIMEOUT_MS,
    );

    let phaseTimer: ReturnType<typeof setTimeout> | undefined;
    let promptTimer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    const clearTimers = () => {
      if (phaseTimer) {
        clearTimeout(phaseTimer);
        phaseTimer = undefined;
      }
      if (promptTimer) {
        clearTimeout(promptTimer);
        promptTimer = undefined;
      }
    };

    const triggerTimeout = (message: string) => {
      if (
        timedOut ||
        managed.abortController.signal.aborted ||
        managed.state.status === "cancelled"
      )
        return;
      timedOut = true;
      clearTimers();
      const pending = managed.pendingPrompt;
      managed.pendingPrompt = undefined;
      pending?.reject();
      killSshChild(managed.child);
      managed.state = {
        id,
        status: "failed",
        target: valid.target,
        error: message,
        errorCode: "timeout",
      };
    };

    const armPhaseTimer = () => {
      clearTimers();
      phaseTimer = setTimeout(
        () => triggerTimeout("SSH authentication timed out."),
        phaseTimeoutMs,
      );
      phaseTimer.unref?.();
    };

    const armPromptTimer = () => {
      clearTimers();
      promptTimer = setTimeout(
        () => triggerTimeout("SSH password prompt timed out."),
        promptIdleTimeoutMs,
      );
      promptTimer.unref?.();
    };

    try {
      if (managed.abortController.signal.aborted) {
        return;
      }
      const helperDir = await mkdtemp(join(options?.tempDir ?? tmpdir(), "eta-askpass-"));
      managed.helperDir = helperDir;
      if (managed.abortController.signal.aborted) {
        return;
      }
      if (process.platform !== "win32") {
        await chmod(helperDir, 0o700);
      }

      const helperScriptPath = join(helperDir, "helper.mjs");
      await writeFile(helperScriptPath, ASKPASS_HELPER_SOURCE, { encoding: "utf8", mode: 0o600 });
      if (managed.abortController.signal.aborted) {
        return;
      }

      const launcherPath =
        process.platform === "win32"
          ? join(helperDir, "askpass.cmd")
          : join(helperDir, "askpass.sh");
      const launcherContent =
        process.platform === "win32"
          ? '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%ETA_ASKPASS_NODE%" "%ETA_ASKPASS_SCRIPT%" %*\r\n'
          : '#!/bin/sh\nexec env ELECTRON_RUN_AS_NODE=1 "$ETA_ASKPASS_NODE" "$ETA_ASKPASS_SCRIPT" "$@"\n';
      await writeFile(launcherPath, launcherContent, { encoding: "utf8", mode: 0o700 });
      if (process.platform !== "win32") {
        await chmod(launcherPath, 0o700);
      }
      if (managed.abortController.signal.aborted) {
        return;
      }

      const server = createServer((req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== "POST" || req.url !== "/prompt") {
          res.statusCode = 404;
          res.end();
          return;
        }
        const headerToken = req.headers["x-eta-askpass-token"];
        if (typeof headerToken !== "string" || !tokensEqual(headerToken, token)) {
          res.statusCode = 403;
          res.end();
          return;
        }
        const bodyChunks: Buffer[] = [];
        let bodyBytes = 0;
        let payloadTooLarge = false;
        req.on("error", () => {
          if (!res.writableEnded) {
            res.statusCode = 400;
            res.end();
          }
        });
        req.on("data", (chunk: Buffer) => {
          if (payloadTooLarge) return;
          bodyBytes += chunk.length;
          if (bodyBytes > MAX_ASKPASS_REQUEST_BYTES) {
            payloadTooLarge = true;
            bodyChunks.length = 0;
            if (!res.writableEnded) {
              res.statusCode = 413;
              res.end();
            }
            req.destroy();
            return;
          }
          bodyChunks.push(chunk);
        });
        req.on("end", () => {
          if (payloadTooLarge || res.writableEnded) return;
          const body = Buffer.concat(bodyChunks, bodyBytes).toString("utf8");
          if (
            timedOut ||
            managed.abortController.signal.aborted ||
            managed.state.status === "cancelled" ||
            managed.state.status === "failed" ||
            managed.state.status === "connected"
          ) {
            res.statusCode = 410;
            res.end();
            return;
          }
          let promptText = "Enter SSH password:";
          try {
            const parsed = JSON.parse(body) as { prompt?: unknown };
            if (typeof parsed.prompt === "string" && parsed.prompt.trim().length > 0) {
              promptText = parsed.prompt.trim();
            }
          } catch {
            // Keep fallback prompt text.
          }

          const { secret } = classifyAskpassPrompt(promptText);
          const prompt: SshAuthPrompt = {
            id: randomUUID(),
            message: promptText,
            secret,
          };

          // Reject any stale pending prompt before presenting the next one.
          managed.pendingPrompt?.reject();
          managed.state = { id, status: "prompt", target: valid.target, prompt };
          armPromptTimer();

          const finishResponse = (status: number, payload?: string) => {
            if (res.writableEnded) return;
            res.statusCode = status;
            if (payload !== undefined) {
              res.setHeader("content-type", "application/json");
              res.end(payload);
            } else {
              res.end();
            }
          };

          managed.pendingPrompt = {
            prompt,
            resolve: (value: string) => {
              if (timedOut || managed.abortController.signal.aborted) {
                finishResponse(410);
                return;
              }
              armPhaseTimer();
              finishResponse(200, JSON.stringify({ ok: true, value }));
            },
            reject: () => {
              finishResponse(410);
            },
          };

          res.once("close", () => {
            if (managed.pendingPrompt?.prompt.id === prompt.id && !res.writableEnded) {
              managed.pendingPrompt = undefined;
              if (
                !timedOut &&
                !managed.abortController.signal.aborted &&
                managed.state.status === "prompt" &&
                managed.state.prompt.id === prompt.id
              ) {
                managed.state = { id, status: "connecting", target: valid.target };
                armPhaseTimer();
              }
            }
          });
        });
      });

      managed.server = server;
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          server.off("error", onError);
          server.off("listening", onListening);
          resolve();
        };
        const onError = (error: Error) => {
          managed.abortController.signal.removeEventListener("abort", onAbort);
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          managed.abortController.signal.removeEventListener("abort", onAbort);
          server.off("error", onError);
          resolve();
        };
        if (managed.abortController.signal.aborted) {
          resolve();
          return;
        }
        managed.abortController.signal.addEventListener("abort", onAbort, { once: true });
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(0, "127.0.0.1");
      });

      if (managed.abortController.signal.aborted) {
        return;
      }

      const address = server.address();
      if (!address || typeof address === "string") {
        return;
      }
      const port = (address as AddressInfo).port;
      const sshBinary = options?.sshBinary ?? "ssh";
      const args = [
        ...buildSshBaseArgs(valid, {
          batchMode: false,
          addKeysToAgent: true,
          numberOfPasswordPrompts: 3,
          connectTimeoutSeconds: 15,
          multiplex: true,
          controlPersistSeconds,
          tempDir: options?.tempDir,
        }),
        buildSshProbeCommand(valid.remoteCwd),
      ];

      const childEnv: NodeJS.ProcessEnv = {
        ...(options?.env ?? process.env),
        SSH_ASKPASS: launcherPath,
        SSH_ASKPASS_REQUIRE: "force",
        DISPLAY: (options?.env ?? process.env).DISPLAY || "eta:0",
        ETA_ASKPASS_PORT: String(port),
        ETA_ASKPASS_TOKEN: token,
        ETA_ASKPASS_NODE: process.execPath,
        ETA_ASKPASS_SCRIPT: helperScriptPath,
      };

      armPhaseTimer();

      await new Promise<void>((resolve) => {
        let settled = false;
        let stdout = "";
        let stderr = "";
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimers();
          resolve();
        };

        let child: ChildProcess;
        try {
          child = spawn(sshBinary, args, {
            stdio: ["ignore", "pipe", "pipe"],
            detached: process.platform !== "win32",
            windowsHide: true,
            env: childEnv,
          });
          managed.child = child;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          managed.state = {
            id,
            status: "failed",
            target: valid.target,
            error: message,
            errorCode:
              (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "ssh_unavailable" : "unknown",
          };
          done();
          return;
        }

        child.stdout?.setEncoding("utf8");
        child.stderr?.setEncoding("utf8");
        child.stdout?.on("data", (chunk: string) => {
          stdout = appendBounded(stdout, chunk, 32 * 1024);
        });
        child.stderr?.on("data", (chunk: string) => {
          stderr = appendBounded(stderr, chunk, 32 * 1024);
        });

        child.once("error", (error: NodeJS.ErrnoException) => {
          if (managed.state.status === "cancelled" || timedOut) {
            done();
            return;
          }
          managed.state = {
            id,
            status: "failed",
            target: valid.target,
            error: error.code === "ENOENT" ? `SSH binary not found: ${sshBinary}` : error.message,
            errorCode: error.code === "ENOENT" ? "ssh_unavailable" : "unknown",
          };
          done();
        });

        child.once("close", (code) => {
          managed.child = undefined;
          const pending = managed.pendingPrompt;
          managed.pendingPrompt = undefined;
          pending?.reject();

          if (managed.state.status === "cancelled" || timedOut) {
            done();
            return;
          }

          const latencyMs = Date.now() - startedAt;
          if (code !== 0) {
            const classified = classifySshStderr(stderr);
            managed.state = {
              id,
              status: "failed",
              target: valid.target,
              error: classified.message,
              errorCode: classified.code,
            };
            done();
            return;
          }

          const result = parseSshProbeOutput(valid.target, stdout, latencyMs);
          if (!result.ok) {
            managed.state = {
              id,
              status: "failed",
              target: valid.target,
              error: result.error ?? "SSH target did not return expected probe output.",
              errorCode: result.errorCode ?? "unknown",
            };
          } else {
            managed.state = { id, status: "connected", target: valid.target, result };
          }
          done();
        });
      });
    } catch (error) {
      if (managed.state.status !== "cancelled" && !timedOut) {
        managed.state = {
          id,
          status: "failed",
          target: valid.target,
          error: error instanceof Error ? error.message : String(error),
          errorCode: "unknown",
        };
      }
    } finally {
      clearTimers();
      await this.cleanupResources(managed);
      this.schedulePrune(id, managed);
    }
  }
}
