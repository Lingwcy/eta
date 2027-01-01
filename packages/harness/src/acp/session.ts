import { elicitationQuestion } from "./questions.ts";
import { parseCommands } from "./commands.ts";
import type {
  HarnessCommand,
  HarnessRunRequest,
  HarnessStreamEvent,
  HarnessThinkingLevel,
  HarnessUsage,
  UserQuestion,
} from "../types.ts";
import type { ChildSessionObserver } from "./antigravity/support.ts";
import {
  isAuthRequired,
  isBusy,
  isSessionLost,
  SessionLostError,
  type AcpDialect,
} from "./dialects.ts";
import { TurnEvents } from "./events.ts";
import { SessionOptions } from "./options.ts";
import {
  AcpAgentError,
  AcpPeer,
  AcpUnsupportedError,
  objects,
  record,
  string,
  type Fields,
} from "./peer.ts";
import { DEFAULT_MODEL_ID, type AcpAgentSpec } from "./spec.ts";

const CONTROL_TIMEOUT_MS = 30_000;
const OPEN_TIMEOUT_MS = 60_000;
const CANCEL_DRAIN_MS = 3_000;
const BUSY_RETRIES = 5;
/** After the agent has answered, how long silent children may still hold the turn open. */
const CHILD_SILENCE_MS = 60_000;
/** Children that finish after the answer wake the agent; this much quiet means it is done. */
const WAKE_QUIET_MS = 3_000;

export interface AcpTurnResult {
  readonly finalText: string;
  readonly usage?: HarnessUsage;
}

export interface AcpTurn {
  readonly request: HarnessRunRequest;
  readonly prompt: readonly Fields[];
  readonly emit: (event: HarnessStreamEvent) => void;
  readonly model: string;
  readonly effort?: HarnessThinkingLevel;
}

export const isFullAccess = (request: HarnessRunRequest) =>
  !request.ephemeral && request.sandboxMode === "danger-full-access";

export const aborted = () => new Error("Aborted");

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** One agent process holding one conversation. Turns run one at a time. */
export class AcpSession {
  id = "";
  options = new SessionOptions({});
  capabilities: Fields = {};
  private readonly peer: AcpPeer;
  private readonly dialect: AcpDialect;
  private readonly env: Readonly<Record<string, string>>;
  private turn: { events: TurnEvents; request: HarnessRunRequest } | undefined;
  private promptOpen = false;
  private observer: ChildSessionObserver | null = null;
  /** Resolves once a stopped turn has let go of the agent. */
  private draining: Promise<void> | undefined;

  private readonly spec: AcpAgentSpec;
  private readonly args: readonly string[];
  private readonly cwd: string;
  private readonly onCommands: ((commands: HarnessCommand[]) => void) | undefined;
  reportedCommands = false;

  constructor(
    spec: AcpAgentSpec,
    binary: string,
    args: readonly string[],
    cwd: string,
    onCommands?: (commands: HarnessCommand[]) => void,
  ) {
    this.onCommands = onCommands;
    this.spec = spec;
    this.args = args;
    this.cwd = cwd;
    this.dialect = spec.dialect ?? {};
    this.env = Object.fromEntries(
      Object.entries({ ...process.env, ...spec.env }).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    this.peer = new AcpPeer({
      name: spec.name,
      binary,
      args,
      env: spec.env,
      cwd,
      onNotification: (method, params) => this.notification(method, params),
      onRequest: (method, params, signal) => this.serve(method, params, signal),
    });
  }

  get closed(): boolean {
    return this.peer.closed;
  }

  async initialize(): Promise<Fields> {
    const init = await this.peer.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: this.dialect.clientCapabilities ?? {},
        clientInfo: { name: "eta", version: "1" },
      },
      OPEN_TIMEOUT_MS,
    );
    if (init.protocolVersion !== 1)
      throw new Error(`${this.spec.name} speaks an unsupported ACP version. Update it and retry.`);
    this.capabilities = record(init.agentCapabilities) ?? {};
    const methodId = this.spec.authMethod?.();
    if (methodId && objects(init.authMethods).some((item) => item.id === methodId))
      await this.peer
        .request("authenticate", { methodId }, OPEN_TIMEOUT_MS)
        .catch((error: unknown) => {
          throw this.explain(error);
        });
    return init;
  }

  /** Opens a new conversation, or the saved one without replaying it into the chat. */
  async open(saved?: string): Promise<void> {
    const params = { cwd: this.cwd, mcpServers: [] };
    let session: Fields;
    if (saved === undefined) session = await this.control("session/new", params, OPEN_TIMEOUT_MS);
    else {
      const resume = record(this.capabilities.sessionCapabilities)?.resume;
      if (!resume && this.capabilities.loadSession !== true)
        throw new SessionLostError(`${this.spec.name} cannot reopen a saved conversation`);
      session = await this.control(
        resume ? "session/resume" : "session/load",
        { ...params, sessionId: saved },
        OPEN_TIMEOUT_MS,
      );
    }
    const id = string(session.sessionId) ?? saved;
    if (!id) throw new Error(`${this.spec.name} opened a conversation without an ID`);
    this.id = id;
    this.options = new SessionOptions(session);
    this.observer =
      this.spec.observeChildren?.({
        launch: { args: this.args, env: this.env },
        providerSessionId: id,
        emit: (method, value) => this.notification(method, record(value) ?? {}),
        now: Date.now,
        isParentTurnOpen: () => this.promptOpen,
      }) ?? null;
  }

  async run(turn: AcpTurn): Promise<AcpTurnResult> {
    await this.draining;
    const { request } = turn;
    const { signal } = request;
    signal?.throwIfAborted();
    const events = new TurnEvents(this.id, this.dialect, turn.emit);
    this.turn = { events, request };
    this.observer?.resume?.();
    let stop: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      stop = () => {
        if (this.promptOpen) this.peer.notify("session/cancel", { sessionId: this.id });
        this.peer.abortIncoming();
        reject(aborted());
      };
      signal?.addEventListener("abort", stop, { once: true });
    });
    stopped.catch(() => {});
    let answer: Promise<Fields> | undefined;
    try {
      const configured = this.configure(turn);
      configured.catch(() => {});
      await Promise.race([configured, stopped]);
      signal?.throwIfAborted();
      this.promptOpen = true;
      answer = this.prompt(turn.prompt, events, signal).finally(() => {
        this.promptOpen = false;
      });
      const result = await Promise.race([answer, stopped]);
      if (result.stopReason !== "end_turn")
        throw new Error(
          `${this.spec.name} stopped: ${string(result.stopReason) ?? "missing stop reason"}`,
        );
      await Promise.race([this.settle(events, signal), stopped]);
      return events.finish(result);
    } catch (error) {
      if (signal?.aborted && answer) this.draining = this.drain(answer);
      if (signal?.aborted) throw aborted();
      // What the agent told the user explains more than the error it then failed with.
      throw (error instanceof AcpAgentError && events.notice) || this.explain(error);
    } finally {
      if (stop) signal?.removeEventListener("abort", stop);
      this.peer.abortIncoming();
      this.observer?.pause?.();
      if (this.turn?.events === events) this.turn = undefined;
    }
  }

  async close(): Promise<void> {
    this.observer?.dispose();
    this.observer = null;
    await this.peer.close();
  }

  /** Removes a conversation that was only opened to read the model list. */
  async discard(): Promise<void> {
    const sessions = record(this.capabilities.sessionCapabilities);
    const method = sessions?.delete
      ? "session/delete"
      : sessions?.close
        ? "session/close"
        : undefined;
    if (method) await this.peer.request(method, { sessionId: this.id }, 2_000).catch(() => {});
    await this.close();
  }

  private async prompt(
    prompt: readonly Fields[],
    events: TurnEvents,
    signal?: AbortSignal,
  ): Promise<Fields> {
    return this.retryBusy(
      () => this.peer.request("session/prompt", { sessionId: this.id, prompt }),
      () => !events.started,
      signal,
    );
  }

  private control(
    method: string,
    params: Fields,
    timeoutMs = CONTROL_TIMEOUT_MS,
    signal?: AbortSignal,
  ) {
    return this.retryBusy(
      () => this.peer.request(method, params, timeoutMs),
      () => true,
      signal,
    ).catch((error: unknown) => {
      throw this.explain(error);
    });
  }

  /** Repeats only a request the agent refused before starting it. */
  private async retryBusy(
    send: () => Promise<Fields>,
    safe = () => true,
    signal?: AbortSignal,
  ): Promise<Fields> {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        return await send();
      } catch (error) {
        if (attempt >= BUSY_RETRIES || !isBusy(error) || !safe() || signal?.aborted) throw error;
        await sleep(250 * 2 ** attempt, signal);
        signal?.throwIfAborted();
      }
    }
  }

  private explain(error: unknown): unknown {
    if (!(error instanceof AcpAgentError)) return error;
    const { name, login } = this.spec;
    if (isAuthRequired(error))
      return new Error(`${name} is not signed in. Run \`${login}\` in a terminal, then retry.`);
    const words = this.dialect.promptError?.(error) ?? `${name}: ${error.detail}`;
    return isSessionLost(this.dialect, error) ? new SessionLostError(words) : new Error(words);
  }

  private async drain(answer: Promise<Fields>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      answer.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), CANCEL_DRAIN_MS);
      }),
    ]);
    clearTimeout(timer);
    // An agent that ignores the cancellation could still be changing files; end it.
    if (!settled) await this.close();
  }

  private async settle(events: TurnEvents, signal?: AbortSignal): Promise<void> {
    if (!events.hasWorkingChildren) return;
    let activity = events.activity;
    let quietSince = Date.now();
    while (this.turn?.events === events && !this.closed && !signal?.aborted) {
      await sleep(100, signal);
      if (events.activity !== activity) {
        activity = events.activity;
        quietSince = Date.now();
      }
      const limit = events.hasWorkingChildren ? CHILD_SILENCE_MS : WAKE_QUIET_MS;
      if (Date.now() - quietSince >= limit) return;
    }
  }

  private async configure({ request, model, effort }: AcpTurn): Promise<void> {
    const { signal } = request;
    signal?.throwIfAborted();
    if (model !== DEFAULT_MODEL_ID) await this.select("model", model, signal);
    if (effort) {
      signal?.throwIfAborted();
      const offered = this.options.choices("thought_level");
      if (this.spec.strict || offered.some((item) => item.value === effort))
        await this.select("thought_level", effort, signal);
    }
    for (const setting of this.options.drifted(this.spec.settings ?? {})) {
      signal?.throwIfAborted();
      const answer = await this.control(
        "session/set_config_option",
        {
          sessionId: this.id,
          ...setting,
        },
        CONTROL_TIMEOUT_MS,
        signal,
      );
      this.options.replace(answer.configOptions);
    }
    signal?.throwIfAborted();
    const mode = this.mode(request);
    if (mode) await this.select("mode", mode, signal);
  }

  /** The strictest mode that fits the sandbox. Without one, Eta answers each request instead. */
  private mode(request: HarnessRunRequest): string | undefined {
    const modes = this.spec.modes ?? {};
    const offered = this.options.choices("mode").map((item) => item.value);
    const plan =
      modes.plan ?? offered.find((value) => /^(plan|read-?only|architect)$/i.test(value));
    if (request.ephemeral || request.sandboxMode === "read-only") return plan ?? modes.ask;
    if (isFullAccess(request)) return modes.full ?? modes.ask;
    return modes.edit ?? modes.ask;
  }

  private async select(
    kind: "model" | "thought_level" | "mode",
    value: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.options.current(kind) === value) return;
    const { name } = this.spec;
    const selection = this.options.selection(kind, value);
    if (!selection) {
      // An agent without modes asks before acting; one without this model cannot run it.
      if (kind === "mode" && !this.spec.strict) return;
      throw new Error(`${name} does not offer ${kind} ${value}. Update it and retry.`);
    }
    const answer = await this.control(
      selection.method,
      {
        sessionId: this.id,
        ...selection.params,
      },
      CONTROL_TIMEOUT_MS,
      signal,
    );
    this.options.replace(answer.configOptions);
    this.options.selected(kind, value);
    if (Array.isArray(answer.configOptions) && this.options.current(kind) !== value)
      throw new Error(`${name} did not select ${kind} ${value}`);
  }

  private notification(method: string, params: Fields): void {
    const update = record(params.update);
    if (update?.sessionUpdate === "available_commands_update") {
      // It may arrive before the answer that names the session.
      if (this.id && params.sessionId !== this.id) return;
      this.reportedCommands = true;
      this.onCommands?.(parseCommands(update.availableCommands));
      return;
    }
    if (method === "session/update" && update && params.sessionId === this.id) {
      this.options.observe(update);
      this.observer?.observeUpdate(update);
    }
    // Between turns this is replayed history or work nobody is waiting for.
    this.turn?.events.notification(method, params);
  }

  private async serve(method: string, params: Fields, signal: AbortSignal): Promise<unknown> {
    const settled = this.dialect.settle?.(method, params);
    if (settled) return settled;
    const question = this.dialect.question?.(method, params) ?? elicitationQuestion(method, params);
    if (question) return question.reply(await this.ask(question.questions, signal));
    if (method !== "session/request_permission") throw new AcpUnsupportedError(method);
    return { outcome: await this.permission(params, signal) };
  }

  private async ask(questions: readonly UserQuestion[], signal: AbortSignal) {
    const { turn } = this;
    if (!turn || !questions.length || turn.request.ephemeral) return;
    const answers = await turn.request.askUser?.(questions, signal, this.spec.name);
    return signal.aborted || this.turn !== turn ? undefined : answers;
  }

  private async permission(params: Fields, signal: AbortSignal): Promise<Fields> {
    const cancelled = { outcome: "cancelled" };
    const { turn } = this;
    const call = record(params.toolCall);
    const tool = turn && call && turn.events.permissionTool(params.sessionId, call);
    if (!turn || !tool) return cancelled;
    const { request, events } = turn;
    const options = objects(params.options);
    const choose = (...kinds: string[]) =>
      kinds
        .map((kind) => string(options.find((option) => option.kind === kind)?.optionId))
        .find((id) => id !== undefined);
    const full = isFullAccess(request);
    // One approval covers one request; a standing grant needs full access.
    const allow = full ? choose("allow_once", "allow_always") : choose("allow_once");
    const approved =
      allow !== undefined &&
      !request.ephemeral &&
      (full || (await request.requestPermission?.(tool, signal, this.spec.name)) === true);
    if (signal.aborted || this.turn !== turn) return cancelled;
    if (!approved) events.denied(tool);
    const optionId = approved ? allow : choose("reject_once", "reject_always");
    return optionId === undefined ? cancelled : { outcome: "selected", optionId };
  }
}
