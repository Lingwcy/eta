import { SnapshotDeltaDecoder } from "@eta/core/shared/snapshot-delta";
import { LocalizedError, localizedMessage } from "../shared/i18n/messages.ts";
import { BotRequestError } from "../shared/bot-request-error.ts";
import {
  ScheduleSnapshotSchema,
  ScheduleRequestSchema,
  ScheduleOccurrenceSchema,
} from "@eta/core/shared/schedules";
import type { ScheduleSnapshot, ScheduleRequest } from "@eta/core/shared/schedules";
import type {
  ScheduleWriteInput,
  ScheduleProposeInput,
  ScheduleDecisionInput,
  ScheduleRunInput,
} from "@eta/core/service/schedules/management";
import type { DesktopScheduleSnapshot } from "../shared/schedules.ts";
import {
  mapScheduleSnapshot,
  mapScheduleRequest,
  mapScheduleChange,
  mapScheduleRun,
} from "./schedule-identities.ts";
import type { CreateThreadConfiguration, ForkThreadInput } from "@eta/core/agent/protocol";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { readFile, writeFile, rm } from "node:fs/promises";
import { Schema } from "effect";
import type { BotLibrary } from "@eta/core/shared/bot";
import type {
  SessionResponse,
  SnapshotResponse,
  OperationAdmission,
  OperationResult,
} from "@eta/core/agent/protocol";
import type { ProjectMetadata } from "@eta/core/shared/projects";
import type { ThreadMetadata } from "@eta/core/shared/threads";
import type { BotConnection, BotState } from "../shared/bot.ts";
import { isCloudId } from "../shared/bot.ts";
import { BotConnectionSchema } from "./bot-schema.ts";
import { EventStreamFrames } from "./event-stream.ts";
import type { LocalDesktopApplication } from "./bootstrap.ts";
import type { GitBranch, GitRepositoryInfo, WorktreeSummary } from "@eta/core/shared/git";
import type { CreateWorktreeInput } from "@eta/core/service/git/worktrees";
import type { GitHubIdentity, GitHubPage, GitHubQuery } from "@eta/core/shared/github";
import type {
  DiffContent,
  FileChangeDiffInput,
  WorkspaceChanges,
  WorkspaceChangesInput,
  WorkspaceFileDiffInput,
} from "@eta/core/shared/diff";
import type { WorkspaceFilePreviewInput } from "../shared/workspace-files.ts";
import type {
  PrepareAttachmentInput,
  WorkspaceFileSearchInput,
} from "../shared/composer-context.ts";

interface ThreadObserver {
  delivery?: Promise<void>;
  snapshot(value: SnapshotResponse): void | Promise<void>;
  error(message: string): void;
}

interface ThreadObservation {
  listeners: Set<ThreadObserver>;
  stop(): void;
  last?: SnapshotResponse;
  failure?: string;
}

function parseEventErrorMessage(data: string): string {
  try {
    const parsed = JSON.parse(data) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      "message" in parsed &&
      typeof parsed.message === "string" &&
      parsed.message.trim()
    )
      return parsed.message;
    return "Bot 连接失败";
  } catch {
    // Malformed JSON error payloads still fall back to raw text or a generic message.
    return data.trim() || "Bot 连接失败";
  }
}

function parseScheduleRevision(data: string): number | undefined {
  try {
    const parsed = JSON.parse(data) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      "revision" in parsed &&
      typeof parsed.revision === "number" &&
      Number.isFinite(parsed.revision)
    )
      return parsed.revision;
  } catch {
    // Ignore malformed SSE payloads rather than tearing down the live schedule stream.
  }
  return undefined;
}

/** Remote identities never enter the local catalog, even while a Bot is unavailable. */
export class DesktopBot {
  private connection?: BotConnection;
  private state: BotState = { status: "disconnected" };
  private prefix = "";
  private readonly listeners = new Set<() => void>();
  private readonly streams = new Set<AbortController>();
  private readonly observations = new Map<string, ThreadObservation>();
  private timer?: ReturnType<typeof setInterval>;
  private refreshing?: Promise<void>;
  private refreshQueued = false;
  private generation = 0;
  private scheduleCache?: ScheduleSnapshot;
  private scheduleCacheUrl?: string;
  private scheduleError?: string;
  private readonly scheduleListeners = new Set<() => void>();
  private scheduleTimer?: ReturnType<typeof setInterval>;
  private scheduleRefresh?: Promise<void>;
  private scheduleRefreshQueued = false;
  private stopScheduleEvents?: () => void;

  constructor(private readonly dataRoot: string) {}

  async initialize() {
    try {
      const raw = await readFile(join(this.dataRoot, "bot-connection.json"), "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return;
          throw error;
        },
      );
      if (!raw) return;
      this.use(Schema.decodeUnknownSync(BotConnectionSchema)(JSON.parse(raw)));
      const cache = await readFile(join(this.dataRoot, "bot-library.json"), "utf8")
        .then((value) => JSON.parse(value) as { url: string; library: BotLibrary })
        .catch(() => undefined);
      if (cache?.url === this.connection?.url)
        this.state = { ...this.state, library: cache?.library };
      await this.refresh();
    } catch (error) {
      this.state = {
        ...this.state,
        status: "error",
        message: error instanceof Error ? error.message : "无法读取 Bot 连接",
        localization: error instanceof LocalizedError ? error.reference : undefined,
      };
    }
  }

  private use(connection: BotConnection) {
    if (!URL.canParse(connection.url))
      throw new LocalizedError("errors:bot.enterAValidBotHttpOrHttpsAddress");
    const url = new URL(connection.url);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new LocalizedError("errors:bot.enterAValidBotHttpOrHttpsAddress");
    if (!connection.token.trim()) throw new LocalizedError("errors:bot.enterTheBotAccessToken");
    this.connection = { url: url.href.replace(/\/+$/, ""), token: connection.token.trim() };
    this.prefix = `bot:${createHash("sha256").update(this.connection.url).digest("hex").slice(0, 16)}:`;
    this.state = {
      status: "error",
      url: this.connection.url,
      message: "尚未连接",
      localization: localizedMessage("settings:bot.notConnected"),
    };
  }

  private publish() {
    this.watchScheduleEvents();
    for (const listener of this.scheduleListeners) listener();
    for (const listener of this.listeners) listener();
  }
  private cancelStreams() {
    this.stopScheduleEvents?.();
    this.stopScheduleEvents = undefined;
    // Consumers can still settle after their transport is cancelled.
    for (const observation of this.observations.values()) observation.listeners.clear();
    this.observations.clear();
    for (const controller of this.streams) controller.abort();
    this.streams.clear();
  }

  async connect(connection: BotConnection) {
    const candidate = new DesktopBot(this.dataRoot);
    candidate.use(connection);
    const [library, capabilities] = await Promise.all([
      candidate.request<BotLibrary>("/v1/library").then((value) => candidate.mapLibrary(value)),
      candidate.readCapabilities(),
    ]);
    ++this.generation;
    if (
      this.connection?.url !== candidate.connection!.url ||
      this.connection?.token !== candidate.connection!.token
    )
      this.cancelStreams();
    this.use(candidate.connection!);
    this.state = {
      status: "connected",
      url: this.connection!.url,
      library,
      capabilities,
    };
    await writeFile(join(this.dataRoot, "bot-connection.json"), JSON.stringify(this.connection), {
      mode: 0o600,
    });
    await this.cache();
    this.publish();
    return this.state;
  }

  async disconnect() {
    ++this.generation;
    this.cancelStreams();
    this.connection = undefined;
    this.state = { status: "disconnected" };
    await rm(join(this.dataRoot, "bot-connection.json"), { force: true });
    await rm(join(this.dataRoot, "bot-library.json"), { force: true });
    this.scheduleCache = undefined;
    this.scheduleCacheUrl = undefined;
    this.scheduleRefreshQueued = false;
    await rm(join(this.dataRoot, "bot-schedules.json"), { force: true });
    this.publish();
    return this.state;
  }

  status() {
    return this.state;
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.refresh();
      }, 5000);
      this.timer.unref();
    }
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    };
  }

  private async readCapabilities(): Promise<readonly string[]> {
    const status = await this.request<{ capabilities?: unknown }>("/v1/status").catch(() => ({}));
    // An older Bot can omit this field or the endpoint entirely.
    return "capabilities" in status && Array.isArray(status.capabilities)
      ? status.capabilities.filter((value): value is string => typeof value === "string")
      : [];
  }

  async refresh(force = false) {
    if (this.refreshing) {
      if (!force) {
        await this.refreshing;
        return;
      }
      // Any number of forced requests during one read share a single follow-up read.
      this.refreshQueued = true;
      while (this.refreshing) await this.refreshing;
      return;
    }
    if (!this.connection) return;
    const generation = this.generation;
    this.refreshing = (async () => {
      try {
        const [library, capabilities] = await Promise.all([
          this.request<BotLibrary>("/v1/library").then((value) => this.mapLibrary(value)),
          this.readCapabilities(),
        ]);
        if (generation !== this.generation) return;
        const next: BotState = {
          status: "connected",
          url: this.connection!.url,
          library,
          // Older Bots omit the list; their features are then reported as unsupported.
          capabilities,
        };
        const changed = JSON.stringify(next) !== JSON.stringify(this.state);
        this.state = next;
        if (changed) {
          await this.cache();
          this.publish();
        }
      } catch (error) {
        if (generation !== this.generation) return;
        const next: BotState = {
          ...this.state,
          status: "error",
          message: error instanceof Error ? error.message : "Bot 连接失败",
          localization: error instanceof LocalizedError ? error.reference : undefined,
        };
        const changed = JSON.stringify(next) !== JSON.stringify(this.state);
        this.state = next;
        if (changed) this.publish();
      }
    })().finally(() => {
      this.refreshing = undefined;
      if (this.refreshQueued) {
        this.refreshQueued = false;
        void this.refresh(true).catch(() => {});
      }
    });
    return this.refreshing;
  }

  private cache() {
    return writeFile(
      join(this.dataRoot, "bot-library.json"),
      JSON.stringify({ url: this.connection?.url, library: this.state.library }),
      { mode: 0o600 },
    );
  }
  private raw(id: string) {
    if (!this.connection || !id.startsWith(this.prefix))
      throw new LocalizedError("errors:bot.theBotForThisCloudProjectOrChat");
    return id.slice(this.prefix.length);
  }
  private thread(value: ThreadMetadata): ThreadMetadata {
    return {
      ...value,
      id: this.prefix + value.id,
      workspaceId: this.prefix + value.workspaceId,
      ...(value.projectId ? { projectId: this.prefix + value.projectId } : {}),
      sessionRef: {
        ...value.sessionRef,
        metadata: { ...value.sessionRef.metadata, id: this.prefix + value.sessionRef.metadata.id },
      },
    };
  }
  private mapLibrary(library: BotLibrary): BotLibrary {
    return {
      ...library,
      projects: library.projects.map((project) => ({ ...project, id: this.prefix + project.id })),
      workspaces: library.workspaces.map((workspace) =>
        workspace.kind === "temporary"
          ? { ...workspace, id: this.prefix + workspace.id }
          : {
              ...workspace,
              id: this.prefix + workspace.id,
              projectId: this.prefix + workspace.projectId,
            },
      ),
      threads: library.threads.map((thread) => this.thread(thread)),
    };
  }
  private snapshot(value: SnapshotResponse): SnapshotResponse {
    if (!value.snapshot) return value;
    return {
      ...value,
      snapshot: {
        ...value.snapshot,
        inputQueueSupported:
          this.capabilities.includes("input-queue") && value.snapshot.inputQueueSupported === true,
        queuedInputs: value.snapshot.queuedInputs?.map((input) => ({
          ...input,
          operationId: this.prefix + input.operationId,
        })),
        transcript: value.snapshot.transcript.map((entry) => ({
          ...entry,
          id: this.prefix + entry.id,
        })),
        operation: value.snapshot.operation
          ? {
              ...value.snapshot.operation,
              id: this.prefix + value.snapshot.operation.id,
              ...(value.snapshot.operation.inputEntryId
                ? { inputEntryId: this.prefix + value.snapshot.operation.inputEntryId }
                : {}),
            }
          : null,
        lastResult: value.snapshot.lastResult
          ? {
              ...value.snapshot.lastResult,
              operationId: this.prefix + value.snapshot.lastResult.operationId,
              ...(value.snapshot.lastResult.inputEntryId
                ? { inputEntryId: this.prefix + value.snapshot.lastResult.inputEntryId }
                : {}),
            }
          : null,
      },
    };
  }
  private session(value: SessionResponse): SessionResponse {
    return {
      ...value,
      ...this.snapshot(value),
      id: this.prefix + value.id,
      ...(value.workspaceId ? { workspaceId: this.prefix + value.workspaceId } : {}),
    };
  }

  private async response(
    path: string,
    body?: object,
    signal?: AbortSignal,
    method?: string,
    acceptedStatuses: readonly number[] = [],
    headers?: Record<string, string>,
  ) {
    if (!this.connection) throw new LocalizedError("errors:bot.connectToABotFirst");
    const response = await fetch(this.connection.url + path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: {
        authorization: `Bearer ${this.connection.token}`,
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal ?? AbortSignal.timeout(10000),
      redirect: "error",
    }).catch((error: unknown) => {
      throw new BotRequestError(error instanceof Error ? error.message : "Bot 连接失败", true, {
        cause: error,
      });
    });
    if (!response.ok && !acceptedStatuses.includes(response.status)) {
      if (response.status === 401) {
        // Authentication is decided by the status; an unread error body must not delay it.
        void response.body?.cancel().catch(() => {});
        throw new BotRequestError("Bot 令牌无效", false);
      }
      const error = (await response.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      throw new BotRequestError(
        error?.error?.message ?? `Bot 请求失败 (${response.status})`,
        response.status === 408 || response.status === 429 || response.status >= 500,
      );
    }
    return response;
  }
  async request<T>(path: string, body?: object): Promise<T> {
    // A restored thread includes its full history. Keep the deadline alive through body reads,
    // while ordinary control requests retain their short timeout and SSE has its own lifetime.
    const snapshotResponse =
      /^\/v1\/threads\/[^/]+(?:\/(?:configure|sandbox|approvals\/[^/]+))?$/.test(path);
    const diffResponse =
      /^\/v1\/(?:workspaces\/[^/]+\/(?:changes|diff)|threads\/[^/]+\/file-change-diff)$/.test(path);
    const timeout = snapshotResponse ? 120000 : diffResponse ? 45000 : 10000;
    const signal = AbortSignal.timeout(timeout);
    let received = false;
    try {
      const response = await this.response(path, body, signal);
      received = true;
      return (await response.json()) as T;
    } catch (error) {
      if (signal.aborted)
        throw new BotRequestError(
          received
            ? `Bot 已响应，但读取响应内容超过 ${timeout / 1000} 秒，请稍后重试。`
            : `Bot 请求超过 ${timeout / 1000} 秒，可能是服务繁忙或连接异常，请稍后重试。`,
          true,
          { cause: error },
        );
      if (error instanceof TypeError)
        throw new BotRequestError(error.message, true, { cause: error });
      throw error;
    }
  }
  private route(id: string) {
    return `/v1/threads/${encodeURIComponent(this.raw(id))}`;
  }
  async createProject(name: string, requestId: string) {
    const project = await this.request<ProjectMetadata>("/v1/projects", { name, requestId });
    await this.refresh(true);
    return { ...project, id: this.prefix + project.id };
  }
  async open(id: string) {
    return this.session(await this.request<SessionResponse>(this.route(id)));
  }
  async operation(id: string, operationId: string): Promise<OperationResult> {
    const connection = this.connection;
    const prefix = this.prefix;
    const result = await this.request<OperationResult>(
      this.route(id) + `/operations/${encodeURIComponent(this.raw(operationId))}`,
    );
    if (this.connection !== connection)
      throw new LocalizedError("errors:bot.theBotForThisCloudProjectOrChat");
    return {
      ...result,
      operationId: prefix + result.operationId,
      ...(result.inputEntryId ? { inputEntryId: prefix + result.inputEntryId } : {}),
      ...(result.originOperationId ? { originOperationId: prefix + result.originOperationId } : {}),
    };
  }
  async create(
    workspaceId: string | null,
    requestId: string,
    configuration?: CreateThreadConfiguration,
  ) {
    if (workspaceId === null) this.requireCapability("temporary-workspace");
    if (configuration?.sandboxMode) this.requireSandbox();
    const generation = this.generation;
    const created = await this.request<SessionResponse>("/v1/threads", {
      workspaceId: workspaceId === null ? null : this.raw(workspaceId),
      requestId,
      ...(configuration ? { configuration } : {}),
    });
    if (generation !== this.generation)
      throw new LocalizedError("errors:bot.theBotForThisCloudProjectOrChat");
    const result = this.session(created);
    // A durable creation can be opened/submitted immediately; directory reads are not its receipt.
    // Follow any older refresh with a current read, without reviving a replaced connection.
    void (async () => {
      await this.refreshing;
      if (generation === this.generation) await this.refresh();
    })().catch(() => {});
    return result;
  }
  async fork(input: ForkThreadInput) {
    this.requireCapability("fork-thread");
    const generation = this.generation;
    const forked = await this.request<SessionResponse>(this.route(input.threadId) + "/fork", {
      requestId: input.requestId ?? crypto.randomUUID(),
      ...(input.atEntryId !== undefined ? { atEntryId: input.atEntryId } : {}),
      ...(input.workspaceId !== undefined ? { workspaceId: this.raw(input.workspaceId) } : {}),
    });
    if (generation !== this.generation)
      throw new LocalizedError("errors:bot.theBotForThisCloudProjectOrChat");
    const result = this.session(forked);
    void (async () => {
      await this.refreshing;
      if (generation === this.generation) await this.refresh();
    })().catch(() => {});
    return result;
  }
  async configure(id: string, provider: string, modelId: string, thinkingLevel: string) {
    return this.session(
      await this.request<SessionResponse>(this.route(id) + "/configure", {
        provider,
        modelId,
        thinkingLevel,
      }),
    );
  }
  async configureSandbox(id: string, mode: import("@eta/core/shared/sandbox").SandboxMode) {
    this.requireSandbox();
    return this.session(await this.request<SessionResponse>(this.route(id) + "/sandbox", { mode }));
  }
  private requireSandbox() {
    if (!this.state.library?.allowedSandboxModes?.length)
      throw new LocalizedError("errors:bot.thisBotDoesNotSupportSandboxingUpdateIt");
  }
  async decideApproval(id: string, requestId: string, approved: boolean, reuse?: "call" | "run") {
    return this.session(
      await this.request<SessionResponse>(
        this.route(id) + `/approvals/${encodeURIComponent(requestId)}`,
        { approved, ...(reuse ? { reuse } : {}) },
      ),
    );
  }
  async metadata(id: string, body: object) {
    const result = await this.request<ThreadMetadata>(this.route(id) + "/metadata", body);
    await this.refresh(true);
    return this.thread(result);
  }
  move(id: string, projectId: string | null) {
    return this.metadata(id, {
      action: "move",
      projectId: projectId === null ? null : this.raw(projectId),
    });
  }
  async submit(
    ...args: Parameters<LocalDesktopApplication["submit"]>
  ): Promise<OperationAdmission> {
    if (args[4] && args[4] !== "reject") this.requireCapability("input-queue");
    const receipt = await this.command<OperationAdmission>(args[0], "messages", {
      prompt: args[1],
      requestId: args[2] ?? crypto.randomUUID(),
      ...(args[3] ? { images: args[3] } : {}),
      ...(args[4] ? { whenBusy: args[4] } : {}),
    });
    return {
      ...receipt,
      operationId: this.prefix + receipt.operationId,
      ...(receipt.inputEntryId ? { inputEntryId: this.prefix + receipt.inputEntryId } : {}),
    };
  }
  withdrawInput(id: string, operationId: string) {
    this.requireCapability("input-queue");
    return this.command<import("@eta/core/agent/protocol").WithdrawnInput>(id, "inputs/withdraw", {
      operationId: this.raw(operationId),
    });
  }
  command<T>(id: string, action: string, body: object = {}) {
    return this.request<T>(this.route(id) + "/" + action, body);
  }
  async remove(id: string) {
    await this.command(id, "metadata", { action: "delete" });
    await this.refresh(true);
  }
  private worktree(value: WorktreeSummary): WorktreeSummary {
    return {
      ...value,
      projectId: this.prefix + value.projectId,
      ...(value.workspaceId ? { workspaceId: this.prefix + value.workspaceId } : {}),
      ...(value.continues ? { continues: this.prefix + value.continues } : {}),
    };
  }
  private get capabilities() {
    return this.state.capabilities ?? [];
  }
  private requireCapability(name: string) {
    if (!this.capabilities.includes(name))
      throw new LocalizedError("errors:bot.thisBotVersionDoesNotSupportThisFeature");
  }
  async gitRepository(workspaceId: string): Promise<GitRepositoryInfo> {
    this.requireCapability("git");
    const info = await this.request<GitRepositoryInfo>(
      `/v1/workspaces/${encodeURIComponent(this.raw(workspaceId))}/git`,
    );
    return { ...info, workspaceId };
  }
  /** A diff belongs to the connection that admitted it, including same-URL token changes. */
  private async diffRequest<T>(path: string, body: object): Promise<T> {
    this.requireCapability("code-diff");
    const connection = this.connection;
    const generation = this.generation;
    try {
      const result = await this.request<T>(path, body);
      if (this.connection !== connection || this.generation !== generation)
        throw new LocalizedError("errors:bot.theBotForThisCloudProjectOrChat");
      return result;
    } catch (error) {
      if (this.connection !== connection || this.generation !== generation)
        throw new LocalizedError("errors:bot.theBotForThisCloudProjectOrChat");
      throw error;
    }
  }
  async workspaceChanges(input: WorkspaceChangesInput): Promise<WorkspaceChanges> {
    const prefix = this.prefix;
    const result = await this.diffRequest<WorkspaceChanges>(
      `/v1/workspaces/${encodeURIComponent(this.raw(input.workspaceId))}/changes`,
      { scope: input.scope },
    );
    return { ...result, workspaceId: prefix + result.workspaceId };
  }
  workspaceFileDiff(input: WorkspaceFileDiffInput): Promise<DiffContent> {
    return this.diffRequest<DiffContent>(
      `/v1/workspaces/${encodeURIComponent(this.raw(input.workspaceId))}/diff`,
      { scope: input.scope, entryId: input.entryId, expectedRevision: input.expectedRevision },
    );
  }
  fileChangeDiff(input: FileChangeDiffInput): Promise<DiffContent> {
    return this.diffRequest<DiffContent>(this.route(input.threadId) + "/file-change-diff", {
      changeId: input.changeId,
    });
  }
  githubIdentity(projectId: string) {
    this.requireCapability("github");
    return this.request<GitHubIdentity>(
      `/v1/projects/${encodeURIComponent(this.raw(projectId))}/github/identity`,
    );
  }
  async githubQuery(input: GitHubQuery): Promise<GitHubPage> {
    this.requireCapability("github");
    const page = await this.request<GitHubPage>(
      `/v1/projects/${encodeURIComponent(this.raw(input.projectId))}/github`,
      { ...input, projectId: undefined },
    );
    const repository = (value: NonNullable<GitHubPage["repository"]>) => ({
      ...value,
      projectId: this.prefix + value.projectId,
      workspaceId: this.prefix + value.workspaceId,
    });
    return page.status === "ready"
      ? { ...page, repository: repository(page.repository) }
      : {
          ...page,
          ...(page.repository ? { repository: repository(page.repository) } : {}),
          ...(page.cached
            ? { cached: { ...page.cached, repository: repository(page.cached.repository) } }
            : {}),
        };
  }
  gitBranches(workspaceId: string) {
    this.requireCapability("git");
    return this.request<GitBranch[]>(
      `/v1/workspaces/${encodeURIComponent(this.raw(workspaceId))}/branches`,
    );
  }
  async selectGitHubRemote(projectId: string, remoteName: string | null, requestId?: string) {
    this.requireCapability("git");
    const info = await this.request<GitRepositoryInfo>(
      `/v1/projects/${encodeURIComponent(this.raw(projectId))}/github-remote`,
      { remoteName, ...(requestId ? { requestId } : {}) },
    );
    return { ...info, workspaceId: this.prefix + info.workspaceId };
  }
  async listWorktrees(projectId: string) {
    this.requireCapability("worktree");
    return (
      await this.request<WorktreeSummary[]>(
        `/v1/projects/${encodeURIComponent(this.raw(projectId))}/worktrees`,
      )
    ).map((value) => this.worktree(value));
  }
  async reconcileWorktrees(projectId: string) {
    this.requireCapability("worktree");
    const result = await this.request<WorktreeSummary[]>(
      `/v1/projects/${encodeURIComponent(this.raw(projectId))}/worktrees/reconcile`,
      {},
    );
    await this.refresh(true);
    return result.map((value) => this.worktree(value));
  }
  async createWorktree(input: CreateWorktreeInput) {
    this.requireCapability("worktree");
    const created = await this.request<WorktreeSummary>(
      `/v1/projects/${encodeURIComponent(this.raw(input.projectId))}/worktrees`,
      {
        baseWorkspaceId: this.raw(input.baseWorkspaceId),
        branch: input.branch,
        requestId: input.requestId,
        ...(input.continuesWorkspaceId
          ? { continuesWorkspaceId: this.raw(input.continuesWorkspaceId) }
          : {}),
      },
    );
    // The new workspace must be in the library before a thread can be created in it.
    await this.refresh(true);
    return this.worktree(created);
  }
  async removeWorktree(workspaceId: string, requestId: string) {
    this.requireCapability("worktree");
    const removed = await this.request<WorktreeSummary>(
      `/v1/workspaces/${encodeURIComponent(this.raw(workspaceId))}/remove`,
      { requestId },
    );
    await this.refresh(true);
    return this.worktree(removed);
  }
  skills(workspaceId: string) {
    return this.request<Awaited<ReturnType<LocalDesktopApplication["skills"]>>>(
      `/v1/skills?workspaceId=${encodeURIComponent(this.raw(workspaceId))}`,
    );
  }

  async subscribeThread(
    id: string,
    onSnapshot: (value: SnapshotResponse) => void | Promise<void>,
    onError: (message: string) => void,
    path?: string,
  ) {
    const route = this.route(id) + "/events" + (path ? `?path=${encodeURIComponent(path)}` : "");
    const listener: ThreadObserver = { snapshot: onSnapshot, error: onError };
    let observation = this.observations.get(route);
    if (!observation) {
      const created: ThreadObservation = { listeners: new Set(), stop: () => {} };
      const decoder = new SnapshotDeltaDecoder();
      observation = created;
      this.observations.set(route, created);
      created.stop = this.subscribeEvents(
        route,
        async (event, data) => {
          if (this.observations.get(route) !== created) return;
          const decoded = decoder.decode(event, data);
          if (!decoded) return;
          const value = this.snapshot(decoded);
          created.last = value;
          created.failure = undefined;
          const listeners = [...created.listeners];
          await Promise.all(listeners.map((current) => this.deliver(created, current, value)));
        },
        (message) => {
          decoder.reset();
          if (this.observations.get(route) !== created) return;
          created.failure = message;
          const listeners = [...created.listeners];
          for (const current of listeners) this.report(current, message);
        },
        true,
      );
    }
    const owner = observation;
    owner.listeners.add(listener);
    const last = owner.last;
    if (last) {
      // A joining consumer gets the latest view without another remote history projection.
      void Promise.resolve().then(async () => {
        if (this.observations.get(route) !== owner || owner.last !== last) return;
        await this.deliver(owner, listener, last);
        if (
          this.observations.get(route) === owner &&
          owner.listeners.has(listener) &&
          owner.failure
        )
          this.report(listener, owner.failure);
      });
    }
    return () => {
      owner.listeners.delete(listener);
      if (!owner.listeners.size) {
        owner.stop();
        if (this.observations.get(route) === owner) this.observations.delete(route);
      }
    };
  }

  private deliver(owner: ThreadObservation, listener: ThreadObserver, value: SnapshotResponse) {
    // Cached replay may still be pending when the next live frame arrives.
    const next = (listener.delivery ?? Promise.resolve()).then(async () => {
      if (!owner.listeners.has(listener)) return;
      try {
        await listener.snapshot(value);
      } catch (error) {
        if (owner.listeners.has(listener))
          this.report(listener, error instanceof Error ? error.message : "Bot 连接失败");
      }
    });
    listener.delivery = next;
    return next;
  }

  private report(listener: ThreadObserver, message: string) {
    try {
      listener.error(message);
    } catch {
      // One disposed consumer must not tear down observations shared by other views.
    }
  }

  private subscribeEvents(
    route: string,
    onEvent: (event: string | undefined, data: string) => void | Promise<void>,
    onError: (message: string) => void,
    incremental = false,
  ) {
    const controller = new AbortController();
    this.streams.add(controller);
    const watch = async () => {
      while (!controller.signal.aborted) {
        const attempt = new AbortController();
        const aborted = Promise.withResolvers<never>();
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const armDeadline = () => {
          clearTimeout(timer);
          timer = setTimeout(
            () =>
              attempt.abort(
                new LocalizedError("errors:bot.theBotConnectionWasInterruptedReconnecting"),
              ),
            45000,
          );
        };
        const cancelAttempt = () => attempt.abort(controller.signal.reason);
        const onAbort = () => {
          void reader?.cancel().catch(() => {});
          aborted.reject(attempt.signal.reason);
        };
        attempt.signal.addEventListener("abort", onAbort, { once: true });
        controller.signal.addEventListener("abort", cancelAttempt, { once: true });
        armDeadline();
        let failure: unknown;
        try {
          const response = await Promise.race([
            this.response(
              route,
              undefined,
              attempt.signal,
              undefined,
              [],
              incremental ? { "x-eta-snapshot": "delta-v1" } : undefined,
            ).then((response) => {
              if (attempt.signal.aborted) {
                void response.body?.cancel().catch(() => {});
                throw attempt.signal.reason;
              }
              return response;
            }),
            aborted.promise,
          ]);
          if (!response.body)
            throw new LocalizedError("errors:bot.theBotDidNotProvideALiveMessage");
          reader = response.body.getReader();
          const decoder = new TextDecoder();
          const frames = new EventStreamFrames();
          let skipLF = false;
          while (!attempt.signal.aborted) {
            // Cancelling a ReadableStream reader settles pending reads even if source cleanup hangs.
            // Do not race every frame against one pending promise: its reactions accumulate on long streams.
            const { value, done } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            if (!chunk) continue;
            // A CR is a complete line ending; swallow its optional LF even across reads.
            const normalized = (skipLF && chunk.startsWith("\n") ? chunk.slice(1) : chunk).replace(
              /\r\n|\r/g,
              "\n",
            );
            skipLF = chunk.endsWith("\r");
            for (const block of frames.push(normalized)) {
              if (attempt.signal.aborted) break;
              const event = block
                .split("\n")
                .find((line) => line.startsWith("event:"))
                ?.slice(6)
                .trim();
              const data = block
                .split("\n")
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trimStart())
                .join("\n");
              // Complete frames (including heartbeats), not model output or byte trickles, prove liveness.
              // Consumer backpressure is not a transport failure.
              clearTimeout(timer);
              await onEvent(event, data);
              if (!attempt.signal.aborted) armDeadline();
              if (event === "error") throw new Error(parseEventErrorMessage(data));
            }
          }
          throw new LocalizedError("errors:bot.theBotConnectionWasInterruptedReconnecting");
        } catch (error) {
          failure = error;
        } finally {
          clearTimeout(timer);
          controller.signal.removeEventListener("abort", cancelAttempt);
          attempt.signal.removeEventListener("abort", onAbort);
          attempt.abort();
          // Cancellation must not make recovery wait for an unresponsive body or source.
          void reader?.cancel().catch(() => {});
        }
        if (controller.signal.aborted) break;
        onError(failure instanceof Error ? failure.message : "Bot 连接失败");
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            controller.signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = setTimeout(finish, 2000);
          controller.signal.addEventListener("abort", finish, { once: true });
          if (controller.signal.aborted) finish();
        });
      }
    };
    void watch().finally(() => this.streams.delete(controller));
    return () => controller.abort();
  }

  private watchScheduleEvents() {
    if (
      !this.scheduleListeners.size ||
      !this.connection ||
      !this.capabilities.includes("schedules")
    ) {
      this.stopScheduleEvents?.();
      this.stopScheduleEvents = undefined;
      return;
    }
    if (this.stopScheduleEvents) return;
    this.stopScheduleEvents = this.subscribeEvents(
      "/v1/schedules/events",
      async (event, data) => {
        if (event !== "schedules") return;
        const revision = parseScheduleRevision(data);
        if (revision === undefined) return;
        if (revision !== this.scheduleCache?.revision || this.scheduleError)
          await this.refreshSchedules(true);
        // Scheduled submissions also change thread metadata in the library.
        void this.refresh(true);
      },
      () => {
        // Keep the last snapshot; the stream reconnects and polling remains a fallback.
      },
    );
  }

  private async refreshSchedules(force = false) {
    if (
      !this.connection ||
      this.state.status !== "connected" ||
      !this.capabilities.includes("schedules")
    )
      return;
    const generation = this.generation;
    if (this.scheduleRefresh) {
      if (!force) return this.scheduleRefresh;
      // Coalesce concurrent forced refreshes and still run after a failed in-flight read.
      this.scheduleRefreshQueued = true;
      let latest = this.scheduleRefresh;
      while (this.scheduleRefresh) {
        latest = this.scheduleRefresh;
        await latest.catch(() => undefined);
      }
      if (generation !== this.generation) return;
      return latest;
    }
    const url = this.connection.url;
    this.scheduleRefresh = (async () => {
      const raw = await this.request<unknown>("/v1/schedules");
      if (generation !== this.generation) return;
      const next = Schema.decodeUnknownSync(ScheduleSnapshotSchema)(raw);
      const changed =
        this.scheduleCacheUrl !== url || this.scheduleCache?.revision !== next.revision;
      const recovered = !!this.scheduleError;
      this.scheduleError = undefined;
      this.scheduleCache = next;
      this.scheduleCacheUrl = url;
      if (changed || recovered) {
        await writeFile(
          join(this.dataRoot, "bot-schedules.json"),
          JSON.stringify({ url, data: next }),
          { mode: 0o600 },
        );
        for (const listener of this.scheduleListeners) listener();
      }
    })()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "无法读取 Bot 定时任务";
        if (generation === this.generation && this.scheduleError !== message) {
          this.scheduleError = message;
          for (const listener of this.scheduleListeners) listener();
        }
        throw error;
      })
      .finally(() => {
        this.scheduleRefresh = undefined;
        if (this.scheduleRefreshQueued && generation === this.generation) {
          this.scheduleRefreshQueued = false;
          void this.refreshSchedules().catch(() => {});
        }
      });
    return this.scheduleRefresh;
  }
  async scheduleSnapshot(): Promise<DesktopScheduleSnapshot["snapshots"][number] | undefined> {
    if (!this.connection) return;
    if (!this.scheduleCache) {
      const cached = await readFile(join(this.dataRoot, "bot-schedules.json"), "utf8")
        .then((raw) =>
          Schema.decodeUnknownSync(
            Schema.Struct({ url: Schema.String, data: ScheduleSnapshotSchema }),
          )(JSON.parse(raw)),
        )
        .catch(() => undefined);
      if (cached?.url === this.connection.url) {
        this.scheduleCache = cached.data;
        this.scheduleCacheUrl = cached.url;
      }
    }
    await this.refreshSchedules().catch(() => undefined);
    const supported = this.capabilities.includes("schedules");
    const online = this.state.status === "connected" && !this.scheduleError;
    return {
      environment: {
        id: this.prefix,
        label: "Bot",
        status:
          !supported && this.state.status === "connected"
            ? "unsupported"
            : online
              ? "connected"
              : "offline",
        ...(!supported && this.state.status === "connected"
          ? {
              message: "当前 Bot 版本不支持定时任务",
              messageKey: "schedules:environment.unsupported" as const,
            }
          : !online
            ? {
                message: "缓存可能过期；Bot 可能仍在执行",
                messageKey: "schedules:environment.offline" as const,
              }
            : {}),
      },
      data: mapScheduleSnapshot(
        this.scheduleCacheUrl === this.connection.url && this.scheduleCache
          ? this.scheduleCache
          : { revision: 0, schedules: [], proposals: [], requests: [], lifecycleIntents: [] },
        (id) => this.prefix + id,
      ),
    };
  }
  subscribeSchedules(listener: () => void) {
    this.scheduleListeners.add(listener);
    this.watchScheduleEvents();
    if (!this.scheduleTimer) {
      this.scheduleTimer = setInterval(() => {
        void this.refreshSchedules().catch(() => undefined);
      }, 15000);
      this.scheduleTimer.unref();
    }
    return () => {
      this.scheduleListeners.delete(listener);
      if (!this.scheduleListeners.size) {
        clearInterval(this.scheduleTimer);
        this.scheduleTimer = undefined;
        this.watchScheduleEvents();
      }
    };
  }
  private async scheduleMutation(
    path: string,
    body: object,
    method = "POST",
  ): Promise<ScheduleRequest> {
    this.requireCapability("schedules");
    if (this.state.status !== "connected" || this.scheduleError)
      throw new LocalizedError("errors:bot.theBotIsOfflineScheduledTasksCannotBe");
    const timeout = 10000;
    const signal = AbortSignal.timeout(timeout);
    let received = false;
    let raw: unknown;
    let status = 200;
    try {
      const response = await this.response(path, body, signal, method, [409]);
      received = true;
      status = response.status;
      raw = await response.json();
    } catch (error) {
      if (signal.aborted)
        throw new BotRequestError(
          received
            ? `Bot 已响应，但读取响应内容超过 ${timeout / 1000} 秒，请稍后重试。`
            : `Bot 请求超过 ${timeout / 1000} 秒，可能是服务繁忙或连接异常，请稍后重试。`,
          true,
          { cause: error },
        );
      if (error instanceof TypeError)
        throw new BotRequestError(error.message, true, { cause: error });
      throw error;
    }
    let result: ScheduleRequest;
    try {
      result = Schema.decodeUnknownSync(ScheduleRequestSchema)(raw);
    } catch (error) {
      if (status === 409 && raw && typeof raw === "object" && "error" in raw) {
        const message = (raw as { error?: { message?: unknown } }).error?.message;
        if (typeof message === "string" && message.trim())
          throw new BotRequestError(message, false, { cause: error });
      }
      throw error;
    }
    void this.refreshSchedules(true).catch(() => undefined);
    return mapScheduleRequest(result, (id) => this.prefix + id);
  }
  writeSchedule(input: ScheduleWriteInput) {
    const change = mapScheduleChange(input.change, (id) => this.raw(id));
    const path =
      change.action === "create"
        ? `${this.route(input.threadId)}/schedules`
        : `/v1/schedules/${encodeURIComponent(change.scheduleId)}`;
    if (change.action === "create") {
      const { action: _action, ...fields } = change;
      return this.scheduleMutation(path, { ...fields, requestId: input.requestId });
    }
    this.raw(input.threadId);
    const { action, scheduleId: _scheduleId, ...body } = change;
    return this.scheduleMutation(
      path + (["pause", "resume"].includes(action) ? `/${action}` : ""),
      { ...body, requestId: input.requestId },
      action === "delete" ? "DELETE" : action === "update" ? "PATCH" : "POST",
    );
  }
  proposeSchedule(input: ScheduleProposeInput) {
    return this.scheduleMutation(`${this.route(input.threadId)}/schedule-proposals`, {
      requestId: input.requestId,
      change: mapScheduleChange(input.change, (id) => this.raw(id)),
      ...(input.replaces
        ? { replaces: { ...input.replaces, proposalId: this.raw(input.replaces.proposalId) } }
        : {}),
    });
  }
  decideSchedule(input: ScheduleDecisionInput, approved: boolean) {
    return this.scheduleMutation(
      `/v1/schedule-proposals/${encodeURIComponent(this.raw(input.proposalId))}/${approved ? "approve" : "reject"}`,
      { requestId: input.requestId, contentFingerprint: input.contentFingerprint },
    );
  }
  runSchedule(input: ScheduleRunInput) {
    this.raw(input.threadId);
    return this.scheduleMutation(
      `/v1/schedules/${encodeURIComponent(this.raw(input.scheduleId))}/run`,
      { requestId: input.requestId, expectedRevision: input.expectedRevision },
    );
  }
  async scheduleRuns(scheduleId: string) {
    this.requireCapability("schedules");
    const value = await this.request<{ runs: unknown }>(
      `/v1/schedules/${encodeURIComponent(this.raw(scheduleId))}/runs`,
    );
    return Schema.decodeUnknownSync(Schema.Array(ScheduleOccurrenceSchema))(value.runs).map((run) =>
      mapScheduleRun(run, (id) => this.prefix + id),
    );
  }
  async scheduleRequest(threadId: string, requestId: string) {
    this.requireCapability("schedules");
    this.raw(threadId);
    const value = await this.request<unknown>(
      `/v1/schedule-requests/${encodeURIComponent(requestId)}`,
    );
    return mapScheduleRequest(
      Schema.decodeUnknownSync(ScheduleRequestSchema)(value),
      (id) => this.prefix + id,
    );
  }
  close() {
    ++this.generation;
    this.scheduleRefreshQueued = false;
    this.cancelStreams();
    clearInterval(this.timer);
    this.listeners.clear();
    clearInterval(this.scheduleTimer);
    this.scheduleListeners.clear();
  }
}

export function withBot(local: LocalDesktopApplication, bot: DesktopBot) {
  const choose = async (value: Promise<SessionResponse>) => {
    const opened = await value;
    await local.updateSettings({ activeThreadId: opened.id });
    return opened;
  };
  return {
    ...local,
    scheduleSnapshot: async (): Promise<DesktopScheduleSnapshot> => {
      const [data, remote] = await Promise.all([local.scheduleSnapshot(), bot.scheduleSnapshot()]);
      return {
        snapshots: [
          { environment: { id: "local", label: "本地", status: "connected" }, data },
          ...(remote ? [remote] : []),
        ],
      };
    },
    writeSchedule: (input: ScheduleWriteInput) =>
      isCloudId(input.threadId) ? bot.writeSchedule(input) : local.writeSchedule(input),
    proposeSchedule: (input: ScheduleProposeInput) =>
      isCloudId(input.threadId) ? bot.proposeSchedule(input) : local.proposeSchedule(input),
    decideSchedule: (input: ScheduleDecisionInput, approved: boolean) =>
      isCloudId(input.proposalId)
        ? bot.decideSchedule(input, approved)
        : local.decideSchedule(input, approved),
    runSchedule: (input: ScheduleRunInput) =>
      isCloudId(input.threadId) ? bot.runSchedule(input) : local.runSchedule(input),
    scheduleRuns: (id: string) => (isCloudId(id) ? bot.scheduleRuns(id) : local.scheduleRuns(id)),
    scheduleRequest: (threadId: string, requestId: string) =>
      isCloudId(threadId)
        ? bot.scheduleRequest(threadId, requestId)
        : local.scheduleRequest(threadId, requestId),
    subscribeSchedules: (listener: () => void) => {
      const a = local.subscribeSchedules(listener);
      const b = bot.subscribeSchedules(listener);
      return () => {
        a();
        b();
      };
    },
    importBotCredentials: async () => {
      const credentials = await local.exportBotCredentials();
      if (!Object.keys(credentials).length)
        throw new LocalizedError("errors:bot.thereAreNoClientModelCredentialsToImport");
      const result = await bot.request<{ imported: number }>("/v1/credentials/import", {
        credentials,
      });
      await bot.refresh(true);
      return result;
    },
    removeBotCredential: async (providerId: string) => {
      await bot.request("/v1/credentials/remove", { providerId });
      await bot.refresh(true);
    },
    createCloudProject: (name: string, requestId: string) => bot.createProject(name, requestId),
    connectBot: (connection: BotConnection) => bot.connect(connection),
    disconnectBot: () => bot.disconnect(),
    reconnectBot: async () => {
      await bot.refresh(true);
      return bot.status();
    },
    subscribeLibrary: (listener: (reason?: "credentials") => void) => {
      const a = local.subscribeLibrary(listener);
      const b = bot.subscribe(listener);
      return () => {
        a();
        b();
      };
    },
    library: async () => {
      const library = await local.library();
      const state = bot.status();
      return {
        ...library,
        bot: state,
        projects: [...library.projects, ...(state.library?.projects ?? [])],
        workspaces: [...library.workspaces, ...(state.library?.workspaces ?? [])],
        threads: [...library.threads, ...(state.library?.threads ?? [])],
      };
    },
    gitRepository: (workspaceId: string) =>
      isCloudId(workspaceId) ? bot.gitRepository(workspaceId) : local.gitRepository(workspaceId),
    githubIdentity: (projectId: string) =>
      isCloudId(projectId) ? bot.githubIdentity(projectId) : local.githubIdentity(projectId),
    githubQuery: (input: GitHubQuery) =>
      isCloudId(input.projectId) ? bot.githubQuery(input) : local.githubQuery(input),
    gitBranches: (workspaceId: string) =>
      isCloudId(workspaceId) ? bot.gitBranches(workspaceId) : local.gitBranches(workspaceId),
    workspaceChanges: (input: WorkspaceChangesInput) =>
      isCloudId(input.workspaceId) ? bot.workspaceChanges(input) : local.workspaceChanges(input),
    workspaceFileDiff: (input: WorkspaceFileDiffInput) =>
      isCloudId(input.workspaceId) ? bot.workspaceFileDiff(input) : local.workspaceFileDiff(input),
    fileChangeDiff: (input: FileChangeDiffInput) =>
      isCloudId(input.threadId) ? bot.fileChangeDiff(input) : local.fileChangeDiff(input),
    selectGitHubRemote: (projectId: string, remoteName: string | null, requestId?: string) =>
      isCloudId(projectId)
        ? bot.selectGitHubRemote(projectId, remoteName, requestId)
        : local.selectGitHubRemote(projectId, remoteName, requestId),
    listWorktrees: (projectId: string) =>
      isCloudId(projectId) ? bot.listWorktrees(projectId) : local.listWorktrees(projectId),
    reconcileWorktrees: (projectId: string) =>
      isCloudId(projectId)
        ? bot.reconcileWorktrees(projectId)
        : local.reconcileWorktrees(projectId),
    createWorktree: (input: CreateWorktreeInput) =>
      isCloudId(input.projectId) ? bot.createWorktree(input) : local.createWorktree(input),
    removeWorktree: (workspaceId: string, requestId: string) =>
      isCloudId(workspaceId)
        ? bot.removeWorktree(workspaceId, requestId)
        : local.removeWorktree(workspaceId, requestId),
    createThread: (
      id: string | null,
      requestId?: string,
      configuration?: CreateThreadConfiguration,
      environment?: "local" | "cloud" | "ssh",
    ) =>
      environment === "ssh"
        ? local.createThread(null, requestId, configuration)
        : isCloudId(id) || (id === null && environment === "cloud")
          ? choose(bot.create(id, requestId ?? crypto.randomUUID(), configuration))
          : local.createThread(id, requestId, configuration),
    forkThread: (input: ForkThreadInput) => {
      if (
        input.workspaceId !== undefined &&
        isCloudId(input.threadId) !== isCloudId(input.workspaceId)
      ) {
        return Promise.reject(new LocalizedError("errors:bot.aChatCanOnlyMoveBetweenProjectsIn"));
      }
      return isCloudId(input.threadId) ? choose(bot.fork(input)) : local.forkThread(input);
    },
    openThread: (id: string) => (isCloudId(id) ? choose(bot.open(id)) : local.openThread(id)),
    operation: (id: string, operationId: string) =>
      isCloudId(id) ? bot.operation(id, operationId) : local.operation(id, operationId),
    configureThread: (...args: Parameters<LocalDesktopApplication["configureThread"]>) =>
      isCloudId(args[0]) ? choose(bot.configure(...args)) : local.configureThread(...args),
    configureSandbox: (...args: Parameters<LocalDesktopApplication["configureSandbox"]>) =>
      isCloudId(args[0]) ? choose(bot.configureSandbox(...args)) : local.configureSandbox(...args),
    decideApproval: (...args: Parameters<LocalDesktopApplication["decideApproval"]>) =>
      isCloudId(args[0]) ? choose(bot.decideApproval(...args)) : local.decideApproval(...args),
    answerQuestion: (...args: Parameters<LocalDesktopApplication["answerQuestion"]>) => {
      // Bots run unattended and never offer agents a way to ask.
      if (isCloudId(args[0])) throw new LocalizedError("errors:bot.thisBotDoesNotSupportQuestions");
      return local.answerQuestion(...args);
    },
    withdrawInput: (id: string, operationId: string) =>
      isCloudId(id) ? bot.withdrawInput(id, operationId) : local.withdrawInput(id, operationId),
    submit: (...args: Parameters<LocalDesktopApplication["submit"]>) =>
      isCloudId(args[0]) ? bot.submit(...args) : local.submit(...args),
    stop: (id: string) => (isCloudId(id) ? bot.command<void>(id, "stop") : local.stop(id)),
    resume: (id: string) => (isCloudId(id) ? bot.command<void>(id, "resume") : local.resume(id)),
    compact: (id: string) => (isCloudId(id) ? bot.command<void>(id, "compact") : local.compact(id)),
    renameThread: (id: string, title: string) =>
      isCloudId(id) ? bot.metadata(id, { action: "rename", title }) : local.renameThread(id, title),
    archiveThread: (id: string, archived: boolean) =>
      isCloudId(id)
        ? bot.metadata(id, { action: "archive", archived })
        : local.archiveThread(id, archived),
    moveThread: (id: string, projectId: string | null) => {
      if (projectId !== null && isCloudId(id) !== isCloudId(projectId))
        return Promise.reject(new LocalizedError("errors:bot.aChatCanOnlyMoveBetweenProjectsIn"));
      return isCloudId(id) ? bot.move(id, projectId) : local.moveThread(id, projectId);
    },
    deleteThread: (id: string) => (isCloudId(id) ? bot.remove(id) : local.deleteThread(id)),
    threadFile: (id: string) =>
      isCloudId(id)
        ? Promise.reject(new LocalizedError("errors:bot.cloudChatFilesAreStoredOnTheBot"))
        : local.threadFile(id),
    readWorkspaceFile: (input: WorkspaceFilePreviewInput) =>
      isCloudId(input.workspaceId)
        ? Promise.resolve({
            status: "unavailable" as const,
            reason: "cloud-unsupported" as const,
            displayPath: input.path,
          })
        : local.readWorkspaceFile(input),
    searchWorkspaceFiles: (input: WorkspaceFileSearchInput) =>
      isCloudId(input.threadId) || isCloudId(input.workspaceId)
        ? Promise.resolve({
            status: "unavailable" as const,
            reason: "cloud-unsupported" as const,
          })
        : local.searchWorkspaceFiles(input),
    prepareAttachment: (input: PrepareAttachmentInput) =>
      isCloudId(input.workspaceId)
        ? local.prepareAttachment({ ...input, workspaceId: undefined })
        : local.prepareAttachment(input),
    resolveWorkspaceFilePath: (path: string, workspaceId?: string) =>
      isCloudId(workspaceId)
        ? Promise.reject(new LocalizedError("errors:bot.cloudFilesCannotBeOpenedLocally"))
        : local.resolveWorkspaceFilePath(path, workspaceId),
    resolveTerminalContext: (input: { threadId?: string; workspaceId?: string }) =>
      isCloudId(input.threadId) || isCloudId(input.workspaceId)
        ? Promise.resolve({ kind: "cloud" as const })
        : local.resolveTerminalContext(input),
    subagent: (...args: Parameters<LocalDesktopApplication["subagent"]>) =>
      isCloudId(args[0])
        ? bot.command<Awaited<ReturnType<LocalDesktopApplication["subagent"]>>>(
            args[0],
            "subagent",
            { command: args[1], requestId: args[2] },
          )
        : local.subagent(...args),
    unloadSkill: (id: string, name: string) =>
      isCloudId(id) ? bot.command<void>(id, "unload-skill", { name }) : local.unloadSkill(id, name),
    skills: (cwd?: string, workspaceId?: string) =>
      isCloudId(workspaceId) ? bot.skills(workspaceId!) : local.skills(cwd),
    subscribe: (...args: Parameters<LocalDesktopApplication["subscribe"]>) =>
      isCloudId(args[0]) ? bot.subscribeThread(...args) : local.subscribe(...args),
    close: async () => {
      bot.close();
      await local.close();
    },
  };
}
