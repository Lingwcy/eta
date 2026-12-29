import { z } from "zod";
import { BotClient, BotError } from "./client.ts";
import {
  groupFor,
  rootGroup,
  ConfigurationSchema,
  ImageAttachmentSchema,
  LibrarySchema,
} from "./contracts.ts";
import { getMessages } from "../i18n/index.ts";
import type {
  BotLibrary,
  Configuration,
  ImageAttachment,
  Connection,
  OpenThread,
  SnapshotResponse,
} from "./contracts.ts";

const DraftImageSchema = ImageAttachmentSchema.extend({ id: z.string() });
export type DraftImage = z.infer<typeof DraftImageSchema>;
export const MAX_DRAFT_IMAGES = 4;
export const MAX_IMAGE_BASE64_LENGTH = 32 * 1024 * 1024;

const PendingSchema = z.object({
  workspaceId: z.string(),
  threadId: z.string().optional(),
  prompt: z.string(),
  images: z.array(DraftImageSchema).optional(),
  createId: z.string(),
  messageId: z.string(),
  whenBusy: z.enum(["steer", "followUp"]).optional(),
  submittedAt: z.number().optional(),
  configuration: ConfigurationSchema,
});
export const CacheSchema = z.object({
  library: LibrarySchema.optional(),
  workspaceId: z.string().optional(),
  threadId: z.string().optional(),
  drafts: z.record(z.string(), z.string()).default({}),
  draftImages: z.record(z.string(), z.array(DraftImageSchema)).optional(),
  pending: PendingSchema.optional(),
  lastConfiguration: ConfigurationSchema.optional(),
});
export type MobileCache = z.infer<typeof CacheSchema>;
export interface MobileStorage {
  connection(): Promise<Connection | undefined>;
  saveConnection(value: Connection | undefined): Promise<void>;
  cache(url: string): Promise<MobileCache | undefined>;
  saveCache(url: string, value: MobileCache): Promise<void>;
  clear(): Promise<void>;
}
export type SubmittedInput = z.infer<typeof PendingSchema> & {
  threadId: string;
  submittedAt: number;
  operationId?: string;
};

export interface MobileState {
  submittedInputs: readonly SubmittedInput[];
  status: "loading" | "disconnected" | "connecting" | "connected" | "reconnecting" | "error";
  url?: string;
  desktopName?: string;
  error?: string;
  library?: BotLibrary;
  workspaceId?: string;
  threadId?: string;
  thread?: OpenThread;
  configuration?: Configuration;
  drafts: Record<string, string>;
  draftImages: Record<string, DraftImage[]>;
  pending?: z.infer<typeof PendingSchema>;
  sending: boolean;
  opening: boolean;
  foreground: boolean;
}

export function defaultConfiguration(library: BotLibrary): Configuration | undefined {
  const settings = library.settings;
  const model =
    library.models.find(
      (value) =>
        (!settings.defaultProvider || value.provider === settings.defaultProvider) &&
        (!settings.defaultModel || value.id === settings.defaultModel),
    ) ?? library.models[0];
  if (!model) return;
  return {
    provider: model.provider,
    modelId: model.id,
    thinkingLevel: model.thinkingLevels.includes(settings.defaultThinkingLevel)
      ? settings.defaultThinkingLevel
      : (model.thinkingLevels[0] ?? "off"),
    sandboxMode:
      !library.allowedSandboxModes || library.allowedSandboxModes.includes("danger-full-access")
        ? "danger-full-access"
        : (settings.defaultSandboxMode ?? library.allowedSandboxModes[0] ?? "danger-full-access"),
  };
}

export const draftKey = (state: Pick<MobileState, "threadId" | "workspaceId">) =>
  state.threadId ? `thread:${state.threadId}` : `workspace:${state.workspaceId ?? "none"}`;
const message = (error: unknown) =>
  error instanceof Error ? error.message : getMessages().errors.actionFailed;

/** Coordinates remote work. Leaving a view or disconnecting only cancels observation. */
export class MobileStore {
  private state: MobileState = {
    submittedInputs: [],
    status: "loading",
    drafts: {},
    draftImages: {},
    sending: false,
    opening: false,
    foreground: true,
  };
  private listeners = new Set<() => void>();
  private client?: BotClient;
  private epoch = 0;
  private connectionAttempt = 0;
  private view = 0;
  private draftIntent = 0;
  private observer?: AbortController;
  private directory?: AbortController;
  private dirty?: BotClient;
  private opener?: AbortController;
  private timer?: ReturnType<typeof setInterval>;
  private draftTimer?: ReturnType<typeof setTimeout>;
  private storageTail: Promise<void> = Promise.resolve();
  private refreshing?: BotClient;
  private projectRequest?: { name: string; id: string };

  constructor(
    private readonly storage: MobileStorage,
    private readonly makeClient: (connection: Connection) => BotClient,
    private readonly uuid: () => string,
  ) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(value: Partial<MobileState>) {
    if (value.thread) {
      const currentSubmitted = value.submittedInputs ?? this.state.submittedInputs;
      if (currentSubmitted.length > 0) {
        const thread = value.thread;
        const placed = new Set<string>();
        for (const entry of thread.snapshot.transcript) {
          if (entry.requestId !== undefined) placed.add(entry.requestId);
        }
        const withdrawnRequests = new Set<string>();
        const withdrawnOperations = new Set<string>();
        for (const input of thread.snapshot.queuedInputs ?? []) {
          if (!input.withdrawn) continue;
          withdrawnOperations.add(input.operationId);
          if (input.requestId !== undefined) withdrawnRequests.add(input.requestId);
        }
        const filtered = currentSubmitted.filter(
          (input) =>
            input.threadId !== thread.id ||
            (!placed.has(input.messageId) &&
              !withdrawnRequests.has(input.messageId) &&
              (input.operationId === undefined || !withdrawnOperations.has(input.operationId))),
        );
        if (filtered.length !== currentSubmitted.length) {
          value = { ...value, submittedInputs: filtered };
        }
      }
    }
    if (
      Object.entries(value).every(([key, value]) =>
        Object.is(this.state[key as keyof MobileState], value),
      )
    )
      return;
    this.state = { ...this.state, ...value };
    for (const listener of this.listeners) listener();
  }
  private storageAction<T>(action: () => Promise<T>) {
    const next = this.storageTail.then(action);
    // A failed operation still rejects its caller, but cannot block later storage access.
    this.storageTail = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  private persist() {
    const url = this.client?.cacheKey;
    const epoch = this.epoch;
    if (!url) return Promise.resolve();
    const cache: MobileCache = {
      library: this.state.library,
      workspaceId: this.state.workspaceId,
      threadId: this.state.threadId,
      drafts: this.state.drafts,
      draftImages: this.state.draftImages,
      pending: this.state.pending,
      lastConfiguration: this.state.configuration,
    };
    return this.storageAction(async () => {
      if (epoch === this.epoch) await this.storage.saveCache(url, cache);
    });
  }
  private persistInBackground(prefix = "") {
    const epoch = this.epoch;
    void this.persist().catch((error) => {
      if (epoch === this.epoch) this.update({ error: `${prefix}${message(error)}` });
    });
  }
  private saveLater() {
    clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(
      () => this.persistInBackground(getMessages().errors.draftSaveFailed),
      300,
    );
  }
  private stopObservation() {
    ++this.view;
    this.directory?.abort();
    this.observer?.abort();
    this.opener?.abort();
    clearInterval(this.timer);
    clearTimeout(this.draftTimer);
  }
  private watch() {
    this.observer?.abort();
    const client = this.client;
    const id = this.state.threadId;
    if (!client || !id || !this.state.foreground) return;
    const epoch = this.epoch;
    const view = this.view;
    const controller = new AbortController();
    this.observer = controller;
    let next: SnapshotResponse | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      if (epoch !== this.epoch || view !== this.view || !this.state.thread || !next) return;
      const current = next;
      next = undefined;
      const configuration = current.snapshot.configuration;
      const prevConfig = this.state.configuration;
      const nextSandboxMode = current.snapshot.sandbox?.mode;
      const nextConfig =
        prevConfig &&
        prevConfig.provider === configuration.model.provider &&
        prevConfig.modelId === configuration.model.modelId &&
        prevConfig.thinkingLevel === configuration.thinkingLevel &&
        prevConfig.sandboxMode === nextSandboxMode
          ? prevConfig
          : {
              ...prevConfig,
              ...configuration.model,
              thinkingLevel: configuration.thinkingLevel,
              sandboxMode: nextSandboxMode,
            };
      this.update({
        thread: { ...this.state.thread, ...current },
        configuration: nextConfig,
      });
    };
    controller.signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
      },
      { once: true },
    );
    void client
      .watch(
        id,
        controller.signal,
        (snapshot) => {
          if (epoch !== this.epoch || view !== this.view || !this.state.thread) return;
          next = snapshot;
          // Coalesce token bursts; terminal state and approvals remain immediate.
          if (!snapshot.snapshot.operation || snapshot.snapshot.operation.waitingForApproval) {
            clearTimeout(timer);
            flush();
          } else if (!timer) timer = setTimeout(flush, 80);
        },
        (error, fatal) => {
          if (epoch !== this.epoch || view !== this.view) return;
          this.update({ status: error ? (fatal ? "error" : "reconnecting") : "connected", error });
        },
      )
      .catch((error) => {
        if (epoch === this.epoch && view === this.view)
          this.update({ status: "error", error: message(error) });
      });
  }
  private poll() {
    clearInterval(this.timer);
    this.directory?.abort();
    const client = this.client;
    if (client && this.state.foreground) {
      if (client.connection.desktop) {
        const controller = new AbortController();
        this.directory = controller;
        void client.watchLibrary(
          controller.signal,
          () => {
            if (controller.signal.aborted) return;
            if (this.refreshing === client) this.dirty = client;
            else void this.refresh();
          },
          (error) => {
            if (controller.signal.aborted) return;
            const revoked = error instanceof BotError && error.status === 401;
            if (revoked) this.observer?.abort();
            this.update({ status: revoked ? "error" : "reconnecting", error: error.message });
          },
        );
        return;
      }
      this.timer = setInterval(() => {
        void this.refresh();
      }, 15000);
    }
  }
  async initialize() {
    const epoch = this.epoch;
    try {
      const connection = await this.storageAction(() => this.storage.connection());
      if (epoch !== this.epoch) return;
      if (!connection) {
        this.update({ status: "disconnected" });
        return;
      }
      this.client = this.makeClient(connection);
      const { url, desktop } = this.client.connection;
      const key = this.client.cacheKey;
      const cache = await this.storageAction(() => this.storage.cache(key));
      if (epoch !== this.epoch) return;
      this.update({ ...cache, url, desktopName: desktop?.name, status: "reconnecting" });
      if (cache?.library) {
        const remembered =
          cache.lastConfiguration &&
          cache.library.models.some(
            (m) =>
              m.provider === cache.lastConfiguration?.provider &&
              m.id === cache.lastConfiguration?.modelId,
          )
            ? cache.lastConfiguration
            : defaultConfiguration(cache.library);
        this.update({
          configuration:
            desktop && remembered && !cache.threadId
              ? { ...remembered, sandboxMode: "danger-full-access" }
              : remembered,
        });
      }
      if (epoch !== this.epoch) return;
      await this.reconnect();
    } catch (error) {
      if (epoch === this.epoch) this.update({ status: "error", error: message(error) });
    }
  }
  async connect(connection: Connection) {
    if (this.state.sending) throw new Error(getMessages().errors.waitSubmit);
    const candidate = this.makeClient(connection);
    ++this.draftIntent;
    // The old cache flush precedes the new epoch; preserve the latest call's intent.
    const attempt = ++this.connectionAttempt;
    await this.persist();
    if (attempt !== this.connectionAttempt) return;
    let epoch = ++this.epoch;
    this.stopObservation();
    this.update({ status: "connecting", error: undefined, opening: false });
    try {
      const library = await candidate.library();
      if (epoch !== this.epoch) return;
      if (candidate.connection.desktop && library.desktopAddresses)
        candidate.connection.desktop.addresses = library.desktopAddresses;
      const cache = await this.storageAction(() => this.storage.cache(candidate.cacheKey));
      await this.storageAction(async () => {
        if (epoch === this.epoch) await this.storage.saveConnection(candidate.connection);
      });
      if (epoch !== this.epoch) return;
      // Reads started against the old client during validation do not own this handoff.
      epoch = ++this.epoch;
      this.stopObservation();
      this.client = candidate;
      const threadId = library.threads.find((value) => value.id === cache?.threadId)?.id;
      const workspace = library.workspaces.find((value) => value.id === cache?.workspaceId);
      this.update({
        url: candidate.connection.url,
        desktopName: candidate.connection.desktop?.name,
        status: "connected",
        opening: false,
        error: undefined,
        library,
        drafts: cache?.drafts ?? {},
        draftImages: cache?.draftImages ?? {},
        pending: cache?.pending,
        submittedInputs: [],
        workspaceId:
          candidate.connection.desktop && !threadId && workspace?.kind === "temporary"
            ? rootGroup.id
            : (workspace?.id ?? library.workspaces[0]?.id),
        threadId,
        thread: undefined,
        configuration:
          cache?.lastConfiguration &&
          library.models.some(
            (m) =>
              m.provider === cache.lastConfiguration?.provider &&
              m.id === cache.lastConfiguration?.modelId,
          )
            ? candidate.connection.desktop && !threadId
              ? { ...cache.lastConfiguration, sandboxMode: "danger-full-access" }
              : cache.lastConfiguration
            : defaultConfiguration(library),
        sending: false,
      });
      await this.persist();
      if (epoch !== this.epoch) return;
      if (this.state.threadId) await this.open(this.state.threadId);
      if (epoch !== this.epoch) return;
      this.poll();
    } catch (error) {
      if (epoch !== this.epoch) return;
      // Before commit the old client is unchanged; after commit it must match the new state.
      this.update({ status: "error", error: message(error) });
      this.poll();
      throw error;
    }
  }
  async disconnect(forget = false) {
    ++this.draftIntent;
    const attempt = ++this.connectionAttempt;
    if (!forget) await this.persist();
    if (attempt !== this.connectionAttempt) return;
    ++this.epoch;
    this.stopObservation();
    this.client = undefined;
    this.projectRequest = undefined;
    // Subscribers may restart initialization as soon as disconnected state is published.
    const removed = this.storageAction(() =>
      forget ? this.storage.clear() : this.storage.saveConnection(undefined),
    );
    this.update({
      status: "disconnected",
      url: undefined,
      desktopName: undefined,
      library: undefined,
      threadId: undefined,
      thread: undefined,
      workspaceId: undefined,
      configuration: undefined,
      error: undefined,
      pending: undefined,
      submittedInputs: [],
      drafts: {},
      draftImages: {},
      sending: false,
      opening: false,
    });
    await removed;
  }
  async reconnect() {
    if (!this.client) return;
    const epoch = this.epoch;
    this.update({ status: "reconnecting", error: undefined });
    await this.refresh();
    if (epoch !== this.epoch) return;
    if (this.state.status === "connected" && this.state.threadId && !this.state.sending)
      await this.loadThread(this.state.threadId);
    if (epoch !== this.epoch) return;
    this.poll();
  }
  async refresh() {
    const client = this.client;
    if (!client || this.refreshing === client || !this.state.foreground) return;
    const epoch = this.epoch;
    this.refreshing = client;
    try {
      const directory = this.directory;
      const library = await client.library();
      if (epoch !== this.epoch || client !== this.client) return;
      // Only an authenticated desktop response can extend an existing pairing. Keep the
      // same client and host cache so open streams and pending admissions retain ownership.
      const { desktop } = client.connection;
      const addresses = library.desktopAddresses;
      if (desktop && addresses && desktop.addresses?.join() !== addresses.join()) {
        await this.storageAction(async () => {
          if (epoch !== this.epoch || client !== this.client) return;
          await this.storage.saveConnection({
            ...client.connection,
            desktop: { ...desktop, addresses },
          });
        });
        if (epoch !== this.epoch || client !== this.client) return;
        desktop.addresses = addresses;
      }
      const selected = library.threads.find((thread) => thread.id === this.state.threadId);
      const removed = this.state.threadId && !selected && !this.state.pending;
      if (removed) {
        this.observer?.abort();
        ++this.view;
        ++this.draftIntent;
        this.update({ threadId: undefined, thread: undefined, opening: false });
      }
      if (!library.workspaces.some((workspace) => workspace.id === this.state.workspaceId))
        ++this.draftIntent;
      this.update({
        library,
        status: "connected",
        error: undefined,
        workspaceId:
          removed && client.connection.desktop
            ? rootGroup.id
            : library.workspaces.some((workspace) => workspace.id === this.state.workspaceId)
              ? this.state.workspaceId
              : library.workspaces[0]?.id,
        ...(selected && this.state.thread
          ? { thread: { ...this.state.thread, thread: selected } }
          : {}),
        configuration:
          removed && client.connection.desktop
            ? defaultConfiguration(library)
            : (this.state.configuration ?? defaultConfiguration(library)),
      });
      const view = this.view;
      await this.persist();
      // The initial reconnect can fail offline. The directory stream subsequently
      // delivers a fresh baseline; resume the selected chat under the same owner.
      if (
        client.connection.desktop &&
        directory &&
        directory === this.directory &&
        !directory.signal.aborted &&
        epoch === this.epoch &&
        client === this.client &&
        view === this.view &&
        selected &&
        !this.state.sending &&
        !this.state.opening &&
        (!this.observer || this.observer.signal.aborted)
      )
        await this.loadThread(selected.id);
    } catch (error) {
      if (epoch !== this.epoch || client !== this.client) return;
      this.update({ status: "error", error: message(error) });
      if (error instanceof BotError && error.status === 401) this.observer?.abort();
    } finally {
      if (this.refreshing === client) this.refreshing = undefined;
      if (this.dirty === client) {
        this.dirty = undefined;
        if (client === this.client && epoch === this.epoch) void this.refresh();
      }
    }
  }
  async open(id: string) {
    if (this.state.sending) throw new Error(getMessages().errors.waitSubmit);
    ++this.draftIntent;
    return this.loadThread(id);
  }
  private async loadThread(id: string) {
    if (this.state.sending) throw new Error(getMessages().errors.waitSubmit);
    const client = this.requireClient();
    this.observer?.abort();
    this.opener?.abort();
    const epoch = this.epoch;
    const view = ++this.view;
    const controller = new AbortController();
    this.opener = controller;
    const metadata = this.state.library?.threads.find((thread) => thread.id === id);
    // Keep the currently visible transcript mounted when revalidating the same thread.
    const preserve = this.state.thread?.id === id;
    this.update({
      threadId: id,
      ...(!preserve ? { thread: undefined, opening: true } : {}),
      error: undefined,
      workspaceId: metadata?.workspaceId ?? this.state.workspaceId,
    });
    this.saveLater();
    try {
      const thread = await client.open(id, controller.signal);
      if (epoch !== this.epoch || view !== this.view) return;
      this.useThread(thread);
      await this.persist();
      if (epoch !== this.epoch || view !== this.view) return;
      this.watch();
    } catch (error) {
      if (epoch !== this.epoch || view !== this.view) return;
      this.update({ opening: false, error: message(error) });
    }
  }
  /** Reconciles the active thread in place without tearing down its view or live event stream. */
  private async syncThread(id: string) {
    const client = this.requireClient();
    const epoch = this.epoch;
    const view = this.view;
    try {
      const thread = await client.open(id);
      if (epoch !== this.epoch || view !== this.view || this.state.threadId !== id) return;
      this.useThread(thread);
      await this.persist();
      if (epoch === this.epoch && view === this.view && this.state.threadId === id) this.watch();
    } catch (error) {
      if (epoch === this.epoch && view === this.view && this.state.threadId === id)
        this.update({ error: message(error) });
    }
  }
  private useThread(thread: OpenThread) {
    const config = thread.snapshot.configuration;
    this.update({
      threadId: thread.id,
      thread,
      workspaceId: thread.thread.workspaceId,
      opening: false,
      configuration: {
        ...config.model,
        thinkingLevel: config.thinkingLevel,
        sandboxMode: thread.snapshot.sandbox?.mode,
      },
    });
  }
  newThread(target?: string) {
    let workspaceId = target ?? this.state.workspaceId;
    if (this.state.sending) throw new Error(getMessages().errors.waitSubmit);
    if (this.client?.connection.desktop && this.state.library)
      workspaceId = groupFor(
        this.state.library,
        workspaceId,
        target === undefined ? this.state.thread?.thread : undefined,
      );
    else if (
      this.state.library?.workspaces.find((value) => value.id === workspaceId)?.kind === "temporary"
    )
      workspaceId = undefined;
    ++this.draftIntent;
    this.observer?.abort();
    this.opener?.abort();
    ++this.view;
    this.update({
      workspaceId,
      threadId: undefined,
      thread: undefined,
      opening: false,
      error: undefined,
      configuration:
        this.client?.connection.desktop && this.state.configuration
          ? { ...this.state.configuration, sandboxMode: "danger-full-access" }
          : (this.state.configuration ??
            (this.state.library ? defaultConfiguration(this.state.library) : undefined)),
    });
    this.saveLater();
  }
  setDraft(value: string) {
    this.update({ drafts: { ...this.state.drafts, [draftKey(this.state)]: value } });
    this.saveLater();
  }
  /** Native pickers suspend observation; only an explicit draft change cancels their result. */
  captureImageDraft() {
    const intent = this.draftIntent;
    const key = draftKey(this.state);
    const isCurrent = () =>
      intent === this.draftIntent &&
      key === draftKey(this.state) &&
      !this.state.pending &&
      !this.state.sending;
    return {
      isCurrent,
      add: (images: readonly ImageAttachment[]) => {
        if (isCurrent()) this.addImages(images);
      },
    };
  }
  addImages(images: readonly ImageAttachment[]) {
    if (this.state.pending || this.state.sending || !images.length) return;
    const key = draftKey(this.state);
    const current = this.state.draftImages[key] ?? [];
    const { errors } = getMessages();
    const added = images.map((image) => ImageAttachmentSchema.parse(image));
    if (current.length + added.length > MAX_DRAFT_IMAGES) throw new Error(errors.maxImages);
    if (
      [...current, ...added].reduce((total, image) => total + image.data.length, 0) >
      MAX_IMAGE_BASE64_LENGTH
    )
      throw new Error(errors.totalImageSize);
    this.update({
      draftImages: {
        ...this.state.draftImages,
        [key]: [...current, ...added.map((image) => ({ ...image, id: this.uuid() }))],
      },
    });
    this.saveLater();
  }
  removeImage(id: string) {
    if (this.state.pending || this.state.sending) return;
    const key = draftKey(this.state);
    this.update({
      draftImages: {
        ...this.state.draftImages,
        [key]: (this.state.draftImages[key] ?? []).filter((image) => image.id !== id),
      },
    });
    this.saveLater();
  }
  private requireClient() {
    if (!this.client || this.state.status !== "connected")
      throw new Error(getMessages().errors.connectFirst);
    return this.client;
  }
  async send(mode: "steer" | "followUp" = "steer") {
    const { errors } = getMessages();
    if (this.state.sending) return;
    this.requireClient();
    if (this.state.pending) throw new Error(errors.confirmPendingFirst);
    const prompt = this.state.drafts[draftKey(this.state)] ?? "";
    const images = this.state.draftImages[draftKey(this.state)] ?? [];
    if (!prompt.trim() && !images.length) return;
    if (
      !this.state.workspaceId ||
      !this.state.configuration ||
      (!this.state.threadId &&
        this.state.library?.workspaces.find((value) => value.id === this.state.workspaceId)
          ?.kind === "temporary")
    )
      throw new Error(errors.selectProjectAndModel);
    if (this.state.threadId && !this.state.thread) throw new Error(errors.waitThreadLoad);
    if (this.state.thread?.thread.archivedAt) throw new Error(errors.unarchiveFirst);
    const streaming = !!this.state.thread?.snapshot.operation;
    if (streaming && !this.state.thread?.snapshot.inputQueueSupported)
      throw new Error(errors.noFollowUpSupport);
    if (
      this.state.thread?.snapshot.recoveryRequired ||
      this.state.thread?.snapshot.blockedReason ||
      this.state.thread?.snapshot.faulted
    )
      throw new Error(this.state.thread.snapshot.blockedReason ?? errors.recoverTaskFirst);
    ++this.draftIntent;
    this.update({
      pending: {
        prompt,
        submittedAt: Date.now(),
        ...(streaming ? { whenBusy: mode } : {}),
        ...(images.length ? { images } : {}),
        workspaceId: this.state.workspaceId,
        threadId: this.state.threadId,
        configuration: this.state.configuration,
        createId: this.uuid(),
        messageId: this.uuid(),
      },
    });
    await this.retrySend();
  }
  async retrySend() {
    if (this.state.sending || !this.state.pending) return;
    const client = this.requireClient();
    const epoch = this.epoch;
    let pending = this.state.pending;
    this.update({
      sending: true,
      error: undefined,
      ...(pending.whenBusy && pending.threadId
        ? {
            submittedInputs: [
              ...this.state.submittedInputs.filter(
                (input) =>
                  input.threadId !== pending.threadId || input.messageId !== pending.messageId,
              ),
              {
                ...pending,
                threadId: pending.threadId,
                submittedAt: pending.submittedAt ?? Date.now(),
              },
            ],
          }
        : {}),
    });
    try {
      // Persist both IDs before the first request; a process death can then be retried safely.
      await this.persist();
      if (epoch !== this.epoch) return;
      if (!pending.threadId) {
        const thread = await client.create(
          client.connection.desktop && pending.workspaceId === rootGroup.id
            ? null
            : pending.workspaceId,
          pending.createId,
          pending.configuration,
        );
        if (epoch !== this.epoch) return;
        pending = { ...pending, threadId: thread.id };
        const drafts = { ...this.state.drafts };
        const key = `workspace:${pending.workspaceId}`;
        if (drafts[key] === pending.prompt) {
          drafts[`thread:${thread.id}`] = pending.prompt;
          delete drafts[key];
        }
        const draftImages = { ...this.state.draftImages };
        if (draftImages[key]) {
          draftImages["thread:" + thread.id] = draftImages[key];
          delete draftImages[key];
        }
        this.update({ pending, drafts, draftImages });
        this.useThread(thread);
        if (this.state.library)
          this.update({
            library: {
              ...this.state.library,
              threads: [
                ...this.state.library.threads.filter((value) => value.id !== thread.id),
                thread.thread,
              ],
            },
          });
        await this.persist();
        if (epoch !== this.epoch) return;
        this.watch();
      }
      const admission = await client.send(
        pending.threadId!,
        pending.prompt,
        pending.messageId,
        pending.images,
        pending.whenBusy,
      );
      if (epoch !== this.epoch) return;
      const key = `thread:${pending.threadId}`;
      const originalKey =
        this.state.drafts[key] === pending.prompt ? key : `workspace:${pending.workspaceId}`;
      const drafts = { ...this.state.drafts };
      if (drafts[originalKey] === pending.prompt) delete drafts[originalKey];
      const draftImages = { ...this.state.draftImages };
      const sentIds = new Set(pending.images?.map((image) => image.id));
      for (const imageKey of [key, "workspace:" + pending.workspaceId]) {
        if (draftImages[imageKey]) {
          draftImages[imageKey] = draftImages[imageKey].filter((image) => !sentIds.has(image.id));
          if (!draftImages[imageKey].length) delete draftImages[imageKey];
        }
      }
      this.update({
        pending: undefined,
        submittedInputs: this.state.submittedInputs.map((input) =>
          input.messageId === pending.messageId && input.threadId === pending.threadId
            ? { ...input, operationId: admission.operationId }
            : input,
        ),
        draftImages,
        drafts,
        sending: false,
      });
      await this.persist();
      if (epoch !== this.epoch) return;
      await this.refresh();
      if (epoch !== this.epoch) return;
      if (this.state.threadId === pending.threadId) await this.syncThread(pending.threadId!);
    } catch (error) {
      if (epoch !== this.epoch) return;
      // An explicit rejection means the server did not admit this input. A timeout stays unresolved.
      const rejected =
        error instanceof BotError && error.status !== undefined && error.status < 500;
      this.update({
        sending: false,
        error: message(error),
        ...(rejected
          ? {
              pending: undefined,
              submittedInputs: this.state.submittedInputs.filter(
                (input) =>
                  input.messageId !== pending.messageId || input.threadId !== pending.threadId,
              ),
            }
          : {}),
      });
      await this.persist();
      throw error;
    } finally {
      if (epoch === this.epoch) this.update({ sending: false });
    }
  }
  async restoreInput(operationId: string) {
    const client = this.requireClient();
    const epoch = this.epoch;
    const view = this.view;
    const id = this.state.threadId;
    const { errors } = getMessages();
    if (!id || this.state.pending) throw new Error(errors.confirmCurrentDelivery);
    const restoredRequestId = this.state.thread?.snapshot.queuedInputs?.find(
      (input) => input.operationId === operationId,
    )?.requestId;
    const result = await client.withdrawInput(id, operationId);
    if (epoch !== this.epoch) return false;
    const remainingSubmittedInputs =
      result.status === "already_placed"
        ? this.state.submittedInputs
        : this.state.submittedInputs.filter(
            (input) =>
              input.threadId !== id ||
              (input.operationId !== operationId &&
                (restoredRequestId === undefined || input.messageId !== restoredRequestId)),
          );
    if (view !== this.view) {
      if (remainingSubmittedInputs.length !== this.state.submittedInputs.length) {
        this.update({ submittedInputs: remainingSubmittedInputs });
      }
      return false;
    }
    if (result.status === "already_placed" || result.prompt === undefined) {
      if (remainingSubmittedInputs.length !== this.state.submittedInputs.length) {
        this.update({ submittedInputs: remainingSubmittedInputs });
      }
      throw new Error(errors.alreadyCommitted);
    }
    const key = draftKey(this.state);
    const images = this.state.draftImages[key] ?? [];
    if (images.length + (result.images?.length ?? 0) > MAX_DRAFT_IMAGES) {
      if (remainingSubmittedInputs.length !== this.state.submittedInputs.length) {
        this.update({ submittedInputs: remainingSubmittedInputs });
      }
      throw new Error(errors.retractRemoveImages);
    }
    this.update({
      submittedInputs: remainingSubmittedInputs,
      drafts: {
        ...this.state.drafts,
        [key]: [this.state.drafts[key], result.prompt].filter(Boolean).join("\n\n"),
      },
      draftImages: {
        ...this.state.draftImages,
        [key]: [
          ...images,
          ...(result.images ?? []).map((image) => ({ ...image, id: this.uuid() })),
        ],
      },
    });
    await this.persist();
    if (epoch !== this.epoch || view !== this.view) return false;
    await this.open(id);
    return this.state.threadId === id;
  }
  async createProject(name: string) {
    const client = this.requireClient();
    const epoch = this.epoch;
    const intent = this.draftIntent;
    if (!this.projectRequest || this.projectRequest.name !== name)
      this.projectRequest = { name, id: this.uuid() };
    const project = await client.project(name, this.projectRequest.id);
    if (epoch !== this.epoch) return;
    this.projectRequest = undefined;
    await this.refresh();
    if (epoch !== this.epoch || intent !== this.draftIntent) return;
    const workspace = this.state.library?.workspaces.find(
      (value) => value.projectId === project.id && value.kind === "project-root",
    );
    if (workspace) this.newThread(workspace.id);
  }
  async configure(configuration: Configuration) {
    const { errors } = getMessages();
    if (this.state.sending || this.state.pending) throw new Error(errors.confirmCurrentDelivery);
    const client = this.requireClient();
    const epoch = this.epoch;
    const view = this.view;
    const id = this.state.threadId;
    if (this.state.thread?.snapshot.operation) throw new Error(errors.waitTaskBeforeConfig);
    if (!id) {
      this.update({ configuration });
      await this.persist();
      return;
    }
    if (!this.state.thread) throw new Error(errors.waitThreadLoad);
    let thread = await client.configure(id, configuration);
    if (epoch !== this.epoch || view !== this.view) return;
    this.useThread(thread);
    if (configuration.sandboxMode && configuration.sandboxMode !== thread.snapshot.sandbox?.mode) {
      thread = await client.sandbox(id, configuration.sandboxMode);
      if (epoch !== this.epoch || view !== this.view) return;
      this.useThread(thread);
    }
    await this.persist();
  }
  async control(action: "stop" | "resume") {
    const client = this.requireClient();
    const id = this.state.threadId;
    const epoch = this.epoch;
    const view = this.view;
    if (!id) return;
    await client[action](id);
    if (epoch === this.epoch && view === this.view) await this.syncThread(id);
  }
  async approve(requestId: string, approved: boolean, reuse?: "call" | "run") {
    const client = this.requireClient();
    const id = this.state.threadId;
    const epoch = this.epoch;
    const view = this.view;
    if (!id) return;
    const thread = await client.approve(id, requestId, approved, reuse);
    if (epoch === this.epoch && view === this.view) this.useThread(thread);
  }
  async metadata(id: string, action: { title: string } | { archived: boolean }) {
    const client = this.requireClient();
    const epoch = this.epoch;
    const thread =
      "title" in action
        ? await client.rename(id, action.title)
        : await client.archive(id, action.archived);
    if (epoch !== this.epoch) return;
    if (this.state.library)
      this.update({
        library: {
          ...this.state.library,
          threads: this.state.library.threads.map((value) => (value.id === id ? thread : value)),
        },
      });
    if (this.state.threadId === id && this.state.thread)
      this.update({ thread: { ...this.state.thread, thread } });
    await this.persist();
  }
  setForeground(foreground: boolean) {
    if (foreground === this.state.foreground) return;
    this.update({ foreground });
    if (!foreground) {
      this.stopObservation();
      this.persistInBackground();
    } else if (this.client) {
      void this.reconnect().catch((error) => this.update({ error: message(error) }));
    }
  }
  dispose() {
    ++this.draftIntent;
    ++this.connectionAttempt;
    this.stopObservation();
    ++this.epoch;
    this.listeners.clear();
  }
}
