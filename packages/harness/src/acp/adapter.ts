import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions, findLocalBinary, runCommand } from "../binary.ts";
import type {
  ExternalHarnessId,
  HarnessAdapter,
  HarnessCommand,
  HarnessModelSpec,
  HarnessRunRequest,
  HarnessStreamEvent,
  HarnessThinkingLevel,
} from "../types.ts";
import { defaultModel, type SessionOptions } from "./options.ts";
import { MAX_ACP_BYTES, record, type Fields } from "./peer.ts";
import { SessionLostError } from "./dialects.ts";
import { AcpSession, aborted, isFullAccess } from "./session.ts";
import { DEFAULT_MODEL_ID, type AcpAgentSpec } from "./spec.ts";

const IDLE_MS = 10 * 60_000;
/** How long a refresh waits for the agent's models; the first listing never holds up startup. */
const LISTING_MS = 6_000;
const FIRST_LISTING_MS = 500;
const COMMANDS_MS = 5_000;
const MAX_ATTACHMENT_BASE64 = Math.ceil((20 * 1024 * 1024) / 3) * 4;
const MAX_IMAGES = 20;

const isVideo = (mimeType: string) => mimeType === "video/mp4";

function promptBlocks(name: string, text: string, images: HarnessRunRequest["images"] = []) {
  if (!text.trim() && !images.length) throw new Error(`Empty ${name} prompt`);
  let size = Buffer.byteLength(text);
  if (size > MAX_ACP_BYTES) throw new Error(`${name} prompt is too large`);
  if (images.length > MAX_IMAGES)
    throw new Error(`Too many ${name} images (maximum ${MAX_IMAGES})`);
  let videos = 0;
  const blocks: Fields[] = text ? [{ type: "text", text }] : [];
  for (const { data, mimeType } of images) {
    const video = isVideo(mimeType);
    const kind = video ? "video" : "image";
    size += data.length + 128;
    if (size > MAX_ACP_BYTES || data.length > MAX_ATTACHMENT_BASE64)
      throw new Error(`${name} ${kind} attachments are too large`);
    if (
      !data ||
      Buffer.from(data, "base64").toString("base64") !== data ||
      (!video && !/^image\/(png|jpeg|webp|gif)$/.test(mimeType))
    )
      throw new Error(`Invalid ${name} ${kind} attachment`);
    blocks.push(
      video
        ? {
            type: "resource",
            resource: { uri: `attachment://video-${++videos}.mp4`, mimeType, blob: data },
          }
        : { type: "image", mimeType, data },
    );
  }
  return blocks;
}

function checkAttachments(name: string, session: AcpSession, images: HarnessRunRequest["images"]) {
  const accepts = record(session.capabilities.promptCapabilities);
  if (images?.some((item) => !isVideo(item.mimeType)) && accepts?.image !== true)
    throw new Error(`${name} does not support image attachments`);
  if (images?.some((item) => isVideo(item.mimeType)) && accepts?.embeddedContext !== true)
    throw new Error(`${name} does not support video attachments`);
}

interface Slot {
  signature: string;
  session: AcpSession | undefined;
  /** Set once the thread or the app let go of it; a turn still running must not keep its process. */
  released: boolean;
  /** Aborted on close so in-flight startup or open cannot outlive slot teardown. */
  readonly lifecycle: AbortController;
  /** Turns currently running or queued on this slot. */
  pending: number;
  /** Turns and closing of one conversation never overlap. */
  queue: Promise<unknown>;
  idle: ReturnType<typeof setTimeout> | undefined;
}

export interface AcpCache<T> {
  read(id: ExternalHarnessId): Promise<T[]>;
  write(id: ExternalHarnessId, items: readonly T[]): Promise<void>;
}

export interface AcpAdapterOptions {
  readonly binaryPath?: string;
  readonly runCmd?: typeof runCommand;
  readonly idleMs?: number;
  /** Remembers model lists across restarts, so saved chats can resolve theirs without a listing. */
  readonly modelCache?: AcpCache<HarnessModelSpec>;
  /** Remembers slash commands, which agents only report once a session is open. */
  readonly commandCache?: AcpCache<HarnessCommand>;
  /** Maps a listed model onto the model and effort the session offers. */
  readonly selectModel?: (
    request: HarnessRunRequest,
    options: SessionOptions,
  ) => { model: string; effort?: HarnessThinkingLevel };
}

/**
 * Runs an ACP agent as a harness. A chat keeps its agent process between turns, so commands and
 * subagents left running survive; turns without a session key use a process of their own.
 */
export function createAcpAdapter(
  spec: AcpAgentSpec,
  options: AcpAdapterOptions = {},
): HarnessAdapter {
  const { name } = spec;
  const execCmd = options.runCmd ?? runCommand;
  const slots = new Map<string, Slot>();
  const supported = new Set<string>();
  let known: HarnessModelSpec[] | undefined;
  let listing: Promise<void> | undefined;
  let listed = false;
  let disposed = false;
  let commands: readonly HarnessCommand[] | undefined;
  let commandProbe: Promise<void> | undefined;
  const probes = new AbortController();

  function learn(models: HarnessModelSpec[]): void {
    if (disposed || !models.length || JSON.stringify(models) === JSON.stringify(known)) return;
    known = models;
    void options.modelCache?.write(spec.id, models).catch(() => {});
  }

  function learnCommands(next: readonly HarnessCommand[]): void {
    if (disposed || JSON.stringify(next) === JSON.stringify(commands)) return;
    commands = next;
    void options.commandCache?.write(spec.id, next).catch(() => {});
  }

  async function checkVersion(binary: string, signal?: AbortSignal): Promise<void> {
    if (!spec.minVersion || supported.has(binary)) return;
    signal?.throwIfAborted();
    const { stdout, stderr } = await execCmd(binary, spec.versionArgs ?? ["--version"], {
      timeoutMs: 15_000,
      env: spec.env,
      signal,
    });
    signal?.throwIfAborted();
    const found = /\d+\.\d+\.\d+/.exec(`${stdout}\n${stderr}`)?.[0];
    // An unreadable version is not proof of an old one.
    if (found && compareVersions(found, spec.minVersion) < 0)
      throw new Error(
        `${name} ${found} is too old for Eta. Update it to ${spec.minVersion} or later.`,
      );
    supported.add(binary);
  }

  async function start(binary: string, args: readonly string[], cwd: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const session = new AcpSession(spec, binary, args, cwd, learnCommands);
    const stop = () => void session.close();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await session.initialize();
      signal?.throwIfAborted();
      return session;
    } catch (error) {
      await session.close();
      throw signal?.aborted ? aborted() : error;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  async function closeSlot(key: string, slot: Slot): Promise<void> {
    clearTimeout(slot.idle);
    slot.released = true;
    slot.lifecycle.abort();
    if (slots.get(key) === slot) slots.delete(key);
    const { session } = slot;
    slot.session = undefined;
    await session?.close();
  }

  async function runTurn(
    binary: string,
    request: HarnessRunRequest,
    emit: (event: HarnessStreamEvent) => void,
    slot?: Slot,
  ) {
    const { signal, images } = request;
    if (signal?.aborted) throw aborted();
    if (slot && (slot.released || disposed)) throw new Error(`${name} is shutting down`);
    const effectiveSignal = slot
      ? signal
        ? AbortSignal.any([signal, slot.lifecycle.signal])
        : slot.lifecycle.signal
      : signal;
    let blocks = promptBlocks(name, request.prompt, images);
    const saved = request.ephemeral ? undefined : request.nativeSessionId;
    const args = spec.args({ full: isFullAccess(request) });
    const signature = JSON.stringify([binary, args, request.cwd]);
    let session = slot?.session;
    if (
      slot &&
      session &&
      (session.closed || slot.signature !== signature || session.id !== saved)
    ) {
      slot.session = undefined;
      await session.close();
      session = undefined;
    }
    let keep = false;
    const launch = async () => {
      const next = await start(binary, args, request.cwd, effectiveSignal);
      if (slot && (slot.released || disposed)) {
        await next.close();
        throw new Error(`${name} is shutting down`);
      }
      if (slot) slot.session = next;
      session = next;
      checkAttachments(name, next, images);
      return next;
    };
    const startFresh = async (error: unknown) => {
      // Nothing of this turn ran in the lost conversation, so the chat can go on in a new one.
      if (!(error instanceof SessionLostError) || saved === undefined || !request.freshPrompt)
        throw error;
      blocks = promptBlocks(name, request.freshPrompt, images);
      await session?.close();
      session = await launch();
      await opened(session.open(), effectiveSignal);
    };
    try {
      if (!session) {
        await checkVersion(binary, effectiveSignal);
        session = await launch();
        await opened(session.open(saved), effectiveSignal).catch(startFresh);
      } else checkAttachments(name, session, images);
      if (slot && (slot.released || disposed)) throw new Error(`${name} is shutting down`);
      let acted = false;
      const run = (current: AcpSession) => {
        if (!spec.listing) learn(current.options.catalog());
        emit({ type: "session", sessionId: current.id });
        const selected = options.selectModel?.(request, current.options) ?? {
          model: request.modelId,
          effort: request.thinkingLevel,
        };
        return current.run({
          request,
          prompt: blocks,
          ...selected,
          emit(event) {
            acted = true;
            emit(event);
          },
        });
      };
      const result = await run(session).catch(async (error: unknown) => {
        if (acted) throw error;
        await startFresh(error);
        return run(session!);
      });
      keep = true;
      return { nativeSessionId: session.id, ...result };
    } catch (error) {
      if (error instanceof SessionLostError) emit({ type: "session_reset" });
      // A stopped or refused turn leaves a healthy agent; the next turn waits for it to settle.
      keep =
        !(error instanceof SessionLostError) &&
        !(slot?.released || disposed) &&
        Boolean(session?.id);
      throw signal?.aborted ? aborted() : error;
    } finally {
      if (session && slot && keep && !slot.released && !disposed && !session.closed) {
        slot.session = session;
        slot.signature = signature;
      } else {
        if (slot) slot.session = undefined;
        await session?.close();
      }
    }
  }

  async function opened(opening: Promise<void>, signal?: AbortSignal): Promise<void> {
    if (!signal) return opening;
    signal.throwIfAborted();
    let stop: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(aborted());
      signal.addEventListener("abort", stop, { once: true });
    });
    try {
      await Promise.race([opening, stopped]);
    } finally {
      opening.catch(() => {});
      if (stop) signal.removeEventListener("abort", stop);
    }
  }

  async function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      timer.unref?.();
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async function readModels(binary: string): Promise<HarnessModelSpec[]> {
    probes.signal.throwIfAborted();
    await checkVersion(binary, probes.signal);
    probes.signal.throwIfAborted();
    if (spec.listing) {
      const result = await execCmd(binary, spec.listing.args, {
        timeoutMs: 30_000,
        env: spec.env,
        signal: probes.signal,
      });
      probes.signal.throwIfAborted();
      return result.exitCode === 0 ? spec.listing.parse(result.stdout) : [];
    }
    const cwd = await mkdtemp(join(tmpdir(), "eta-models-"));
    try {
      const session = await start(binary, spec.args({ full: false }), cwd, probes.signal);
      const stop = () => void session.close();
      probes.signal.addEventListener("abort", stop, { once: true });
      try {
        await opened(session.open(), probes.signal);
        return session.options.catalog();
      } finally {
        probes.signal.removeEventListener("abort", stop);
        await session.discard();
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  /** Opens a throwaway conversation, because agents list their commands only inside one. */
  async function probeCommands(binary: string): Promise<void> {
    probes.signal.throwIfAborted();
    await checkVersion(binary, probes.signal);
    probes.signal.throwIfAborted();
    const cwd = await mkdtemp(join(tmpdir(), "eta-commands-"));
    try {
      const session = await start(binary, spec.args({ full: false }), cwd, probes.signal);
      const stop = () => void session.close();
      probes.signal.addEventListener("abort", stop, { once: true });
      try {
        await opened(session.open(), probes.signal);
        // The list follows the answer. An agent without commands sends none.
        for (
          let waited = 0;
          !session.reportedCommands &&
          !session.closed &&
          !probes.signal.aborted &&
          waited < COMMANDS_MS;
          waited += 50
        ) {
          await waitAbortable(50, probes.signal);
        }
      } finally {
        probes.signal.removeEventListener("abort", stop);
        await session.discard();
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  return {
    id: spec.id,
    name,
    supportsImages: true,
    supportsVideo: spec.supportsVideo,

    async detect() {
      return (
        options.binaryPath ??
        findLocalBinary(spec.command, {
          extraDirs: spec.directories?.map((dir) => join(homedir(), dir)),
        })
      );
    },

    async listModels(binary, signal) {
      const first = !listed;
      listed = true;
      if (first) known ??= (await options.modelCache?.read(spec.id))?.filter(Boolean);
      // Signed out, too old or slow: the agent stays selectable and its first turn says why.
      if (!first || !known?.length) {
        if (!disposed) {
          listing ??= readModels(binary)
            .then(learn)
            .catch(() => {})
            .finally(() => {
              listing = undefined;
            });
        }
        if (listing && !signal?.aborted) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          let onAbort: (() => void) | undefined;
          try {
            await Promise.race([
              listing,
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, first ? FIRST_LISTING_MS : LISTING_MS);
                if (signal) {
                  onAbort = () => resolve();
                  signal.addEventListener("abort", onAbort, { once: true });
                }
              }),
            ]);
          } finally {
            clearTimeout(timer);
            if (onAbort) signal?.removeEventListener("abort", onAbort);
          }
        }
      }
      // Chats started before the list was known keep resolving their model.
      return [defaultModel(name), ...(known ?? []).filter((item) => item.id !== DEFAULT_MODEL_ID)];
    },

    async listCommands(binary) {
      if (!commands) {
        const saved = await options.commandCache?.read(spec.id);
        if (saved?.length) commands ??= saved;
      }
      // One attempt per run: signed out or too old, a real turn says why.
      if (!commands && !disposed) await (commandProbe ??= probeCommands(binary).catch(() => {}));
      return commands ?? [];
    },

    async runTurn(binary, request, emit) {
      const key = request.ephemeral ? undefined : request.sessionKey;
      if (key === undefined) return runTurn(binary, request, emit);
      if (disposed) throw new Error(`${name} is shutting down`);
      const slot: Slot = slots.get(key) ?? {
        signature: "",
        session: undefined,
        released: false,
        lifecycle: new AbortController(),
        pending: 0,
        queue: Promise.resolve(),
        idle: undefined,
      };
      slots.set(key, slot);
      slot.pending++;
      clearTimeout(slot.idle);
      const turn = slot.queue.then(() => {
        clearTimeout(slot.idle);
        if (disposed || slot.released) throw new Error(`${name} is shutting down`);
        return runTurn(binary, request, emit, slot);
      });
      slot.queue = turn.then(
        () => {},
        () => {},
      );
      try {
        return await turn;
      } finally {
        slot.pending--;
        clearTimeout(slot.idle);
        if (slot.pending === 0 && !slot.released && !disposed && slots.get(key) === slot) {
          slot.idle = setTimeout(() => {
            if (slot.pending === 0 && !slot.released && !disposed && slots.get(key) === slot) {
              slot.queue = slot.queue.then(() => closeSlot(key, slot));
            }
          }, options.idleMs ?? IDLE_MS);
          slot.idle.unref?.();
        }
      }
    },

    async closeSessions(threadId) {
      const owned = [...slots].filter(
        ([key]) => key === threadId || key.startsWith(`${threadId}\0`),
      );
      await Promise.allSettled(
        owned.map(async ([key, slot]) => {
          const pending = slot.queue;
          await closeSlot(key, slot);
          await pending;
        }),
      );
    },

    async dispose() {
      disposed = true;
      probes.abort();
      await Promise.allSettled([commandProbe, listing]);
      const all = [...slots];
      await Promise.allSettled(
        all.map(async ([key, slot]) => {
          const pending = slot.queue;
          await closeSlot(key, slot);
          await pending;
        }),
      );
    },
  };
}
