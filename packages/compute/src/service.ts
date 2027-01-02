import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  ComputeError,
  createDictionary,
  DEFAULT_COST_GUARD_POLICY,
  getOwn,
  type AddComputeAccountInput,
  type ComputeAccount,
  type ComputeCliStatus,
  type ComputeCostGuardPolicy,
  type ComputeExecInput,
  type ComputeExecResult,
  type ComputeFileTransferInput,
  type ComputeGuardEvent,
  type ComputeHardwareInfo,
  type ComputePluginManifest,
  type ComputePluginRun,
  type ComputeProviderAdapter,
  type ComputeSession,
  type ComputeSnapshot,
  type ComputeSwitchImpact,
  type ComputeTunnel,
  type ComputeUsage,
  type CreateComputeSessionInput,
  type CreateComputeTunnelInput,
  type RunComputePluginInput,
  type SaveCustomPluginInput,
  type StoredComputeAccount,
  type UpdateComputeAccountInput,
} from "./types.ts";
import { AutoDLAdapter } from "./autodl/adapter.ts";
import { ColabAdapter } from "./colab/adapter.ts";
import { normalizeColabSessionName } from "./colab/parser.ts";
import type { TunnelSpawner } from "./colab/runner.ts";
import { evaluateCostGuard, normalizeCostGuardPolicy } from "./guard.ts";
import { normalizeApiBaseUrl, round2 } from "./http.ts";
import {
  BUILTIN_PLUGINS,
  buildBuiltinPluginScript,
  ComputePluginStore,
  renderCustomPluginScript,
} from "./plugins.ts";
import { RunPodAdapter } from "./runpod/adapter.ts";
import { ComputeAccountStore, defaultColabConfigPath } from "./store.ts";
import { TunnelManager } from "./tunnels.ts";
import { VastAdapter } from "./vast/adapter.ts";

const MAX_GUARD_EVENTS = 100;
const MAX_PLUGIN_RUNS = 50;

function cloneDictionary<T>(record: Record<string, T>): Record<string, T> {
  const copy = createDictionary<T>();
  for (const key of Object.keys(record)) {
    copy[key] = record[key]!;
  }
  return copy;
}

function toPublicAccount(account: StoredComputeAccount): ComputeAccount {
  const { apiKey, ...rest } = account;
  return {
    ...rest,
    ...(apiKey ? { hasApiKey: true } : {}),
    costGuard: { ...account.costGuard },
  };
}

export interface ComputeManagerOptions {
  dataRoot: string;
  colabAdapter?: ComputeProviderAdapter;
  /** Additional or replacement provider adapters keyed by `adapter.provider`. */
  adapters?: readonly ComputeProviderAdapter[];
  tunnelSpawner?: TunnelSpawner;
  defaultConfigPath?: string;
  /** Disable background guard interval timer (e.g. in deterministic unit tests). */
  disableGuardTimer?: boolean;
}

export class ComputeManager {
  private readonly store: ComputeAccountStore;
  private readonly pluginStore: ComputePluginStore;
  private readonly adapters: Map<string, ComputeProviderAdapter>;
  private readonly tunnels: TunnelManager;
  private readonly defaultConfigPath: string;
  private readonly disableGuardTimer: boolean;
  private readonly listeners = new Set<() => void>();

  private initialized = false;
  private initPromise: Promise<void> | undefined;
  private persistChain: Promise<void> = Promise.resolve();
  private disposed = false;
  private accounts: StoredComputeAccount[] = [];
  private activeAccountId: string | null = null;
  private cli: ComputeCliStatus = { available: false };
  private providerStatuses = createDictionary<ComputeCliStatus>();
  private usage = createDictionary<ComputeUsage>();
  private baselineBalances = createDictionary<number>();
  private sessions = createDictionary<ComputeSession[]>();
  private customPlugins: ComputePluginManifest[] = [];
  private pluginRuns: ComputePluginRun[] = [];
  private guardEvents: ComputeGuardEvent[] = [];
  private errors = createDictionary<string>();
  private updatedAt = Date.now();
  private guardTimer: ReturnType<typeof setInterval> | undefined;
  private guardChecking = false;

  constructor(options: ComputeManagerOptions) {
    this.store = new ComputeAccountStore(options.dataRoot);
    this.pluginStore = new ComputePluginStore(options.dataRoot);
    const colab = options.colabAdapter ?? new ColabAdapter();
    this.adapters = new Map<string, ComputeProviderAdapter>([
      [colab.provider, colab],
      ["autodl", new AutoDLAdapter()],
      ["runpod", new RunPodAdapter()],
      ["vast", new VastAdapter()],
    ]);
    if (options.adapters) {
      for (const adapter of options.adapters) {
        this.adapters.set(adapter.provider, adapter);
      }
    }
    this.defaultConfigPath = options.defaultConfigPath ?? defaultColabConfigPath();
    this.disableGuardTimer = options.disableGuardTimer ?? false;
    this.tunnels = new TunnelManager({
      spawner: options.tunnelSpawner,
      onChange: () => this.emit(),
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    if (this.disposed) return;
    this.updatedAt = Date.now();
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors so state transitions and remaining listeners complete.
      }
    }
  }

  private pushGuardEvents(events: readonly ComputeGuardEvent[]): void {
    if (!events.length) return;
    this.guardEvents = [...events, ...this.guardEvents].slice(0, MAX_GUARD_EVENTS);
  }

  private reconcileGuardTimer(): void {
    if (this.guardTimer) {
      clearInterval(this.guardTimer);
      this.guardTimer = undefined;
    }
    if (this.disposed || this.disableGuardTimer) return;
    const enabledAccounts = this.accounts.filter((account) => account.costGuard.enabled);
    if (enabledAccounts.length === 0) return;
    const minIntervalSec = Math.min(
      ...enabledAccounts.map((account) => account.costGuard.pollIntervalSec),
    );
    this.guardTimer = setInterval(() => {
      if (this.guardChecking || this.disposed) return;
      this.guardChecking = true;
      void this.checkCostGuard()
        .catch(() => {})
        .finally(() => {
          this.guardChecking = false;
        });
    }, minIntervalSec * 1000);
    this.guardTimer.unref?.();
  }

  private ensureInitialized(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.initialize().catch((error) => {
      this.initPromise = undefined;
      throw error;
    });
    return this.initPromise;
  }

  private async initialize(): Promise<void> {
    const [loaded, customPlugins] = await Promise.all([
      this.store.load(),
      this.pluginStore.loadCustom(),
    ]);
    this.accounts = loaded.accounts;
    this.activeAccountId = loaded.activeAccountId;
    this.customPlugins = customPlugins;

    if (this.accounts.length === 0) {
      const defaultPath = this.defaultConfigPath;
      if (existsSync(defaultPath)) {
        const defaultAccount: ComputeAccount = {
          id: "colab-default",
          provider: "colab",
          label: "Colab (Default)",
          authStrategy: "oauth2",
          configPath: defaultPath,
          connected: false,
          costGuard: { ...DEFAULT_COST_GUARD_POLICY },
        };
        this.accounts = [defaultAccount];
        this.activeAccountId = defaultAccount.id;
        await this.persist();
      }
    }

    if (this.activeAccountId && !this.accounts.some((a) => a.id === this.activeAccountId)) {
      this.activeAccountId = this.accounts[0]?.id ?? null;
    }

    this.initialized = true;
    this.reconcileGuardTimer();
  }

  private persist(): Promise<void> {
    const snapshot = {
      version: 1 as const,
      activeAccountId: this.activeAccountId,
      accounts: this.accounts.map((account) => ({
        ...account,
        costGuard: { ...account.costGuard },
      })),
    };
    const next = this.persistChain.then(() => this.store.save(snapshot));
    this.persistChain = next.catch(() => {});
    return next;
  }

  private getAdapter(provider: string): ComputeProviderAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) {
      throw new ComputeError("InvalidInput", `Unsupported compute provider: ${provider}`);
    }
    return adapter;
  }

  private requireAccount(accountId?: string): StoredComputeAccount {
    const targetId = accountId ?? this.activeAccountId;
    if (!targetId) {
      throw new ComputeError("AccountNotFound", "No compute account selected.");
    }
    const account = this.accounts.find((entry) => entry.id === targetId);
    if (!account) {
      throw new ComputeError("AccountNotFound", `Compute account not found: ${targetId}`);
    }
    return account;
  }

  private touchSessionActivity(accountId: string, sessionName: string): void {
    const list = getOwn(this.sessions, accountId);
    if (!list) return;
    const now = Date.now();
    this.sessions[accountId] = list.map((session) =>
      session.name === sessionName ? { ...session, lastActivityAt: now } : session,
    );
  }

  private mergeSessions(
    accountId: string,
    incoming: ComputeSession[],
    now: number,
  ): ComputeSession[] {
    const prev = getOwn(this.sessions, accountId) ?? [];
    const prevByName = new Map(prev.map((session) => [session.name, session]));
    return incoming.map((session) => {
      const prior = prevByName.get(session.name);
      return {
        ...session,
        startedAt: prior?.startedAt ?? session.startedAt ?? now,
        lastActivityAt: prior?.lastActivityAt ?? session.lastActivityAt ?? now,
        hardware: session.hardware ?? prior?.hardware,
        url: session.url ?? prior?.url,
        provisionAttempts: session.provisionAttempts ?? prior?.provisionAttempts,
      };
    });
  }

  private allPlugins(): ComputePluginManifest[] {
    return [
      ...BUILTIN_PLUGINS.map((plugin) => ({ ...plugin, parameters: [...plugin.parameters] })),
      ...this.customPlugins.map((plugin) => ({ ...plugin, parameters: [...plugin.parameters] })),
    ];
  }

  async snapshot(): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    const usageCopy = createDictionary<ComputeUsage>();
    for (const key of Object.keys(this.usage)) {
      usageCopy[key] = { ...this.usage[key]! };
    }
    const sessionsCopy = createDictionary<ComputeSession[]>();
    for (const key of Object.keys(this.sessions)) {
      sessionsCopy[key] = this.sessions[key]!.map((session) => ({
        ...session,
        accelerator: { ...session.accelerator },
        ...(session.hardware ? { hardware: { ...session.hardware } } : {}),
      }));
    }
    return {
      cli: { ...this.cli },
      providerStatuses: cloneDictionary(this.providerStatuses),
      accounts: this.accounts.map(toPublicAccount),
      activeAccountId: this.activeAccountId,
      usage: usageCopy,
      sessions: sessionsCopy,
      tunnels: this.tunnels.list(),
      plugins: this.allPlugins(),
      pluginRuns: this.pluginRuns.map((run) => ({ ...run })),
      guardEvents: this.guardEvents.map((event) => ({ ...event })),
      errors: cloneDictionary(this.errors),
      updatedAt: this.updatedAt,
    };
  }

  async previewAccountSwitch(toAccountId: string): Promise<ComputeSwitchImpact> {
    await this.ensureInitialized();
    this.requireAccount(toAccountId);
    const fromAccountId = this.activeAccountId;
    if (!fromAccountId || fromAccountId === toAccountId) {
      return {
        fromAccountId,
        toAccountId,
        activeSessionCount: 0,
        activeTunnelCount: 0,
        runningPluginCount: 0,
        costGuardEnabled: false,
        affectedSessions: [],
      };
    }
    const fromAccount = this.accounts.find((entry) => entry.id === fromAccountId);
    const activeSessions = (getOwn(this.sessions, fromAccountId) ?? []).filter(
      (session) => session.status === "running" || session.status === "starting",
    );
    const activeTunnels = this.tunnels
      .list()
      .filter(
        (tunnel) =>
          tunnel.accountId === fromAccountId &&
          (tunnel.status === "starting" || tunnel.status === "active"),
      );
    const runningPlugins = this.pluginRuns.filter(
      (run) => run.accountId === fromAccountId && run.status === "running",
    );
    return {
      fromAccountId,
      toAccountId,
      activeSessionCount: activeSessions.length,
      activeTunnelCount: activeTunnels.length,
      runningPluginCount: runningPlugins.length,
      costGuardEnabled: fromAccount?.costGuard.enabled ?? false,
      affectedSessions: activeSessions.map((session) => session.name),
    };
  }

  async refresh(accountId?: string): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    if (this.disposed) return this.snapshot();
    const targets = accountId
      ? [this.requireAccount(accountId)]
      : this.accounts.length > 0
        ? [...this.accounts]
        : [];

    const needsColabProbe = !accountId || targets.some((account) => account.provider === "colab");
    if (needsColabProbe) {
      const colab = this.adapters.get("colab");
      if (colab) {
        const probe = await colab.probe();
        if (this.disposed) return this.snapshot();
        this.cli = probe;
        this.providerStatuses.colab = { ...this.cli };
      }
    }

    await Promise.all(
      targets.map(async (account) => {
        const adapter = this.getAdapter(account.provider);
        const now = Date.now();
        if (
          adapter.capabilities.kind === "cli" &&
          account.provider === "colab" &&
          !this.cli.available
        ) {
          const liveAccount = this.accounts.find((entry) => entry.id === account.id);
          if (this.disposed || !liveAccount) return;
          const message = this.cli.error ?? "Colab CLI is not available.";
          this.errors[account.id] = message;
          liveAccount.connected = false;
          liveAccount.lastCheckedAt = now;
          liveAccount.lastError = message;
          return;
        }
        try {
          if (adapter.capabilities.kind === "api") {
            const providerProbe = await adapter.probe();
            if (!this.disposed) this.providerStatuses[account.provider] = providerProbe;
          }
          const [rawUsage, rawSessions] = await Promise.all([
            adapter.getUsage(account),
            adapter.listSessions(account),
          ]);
          const liveAccount = this.accounts.find((entry) => entry.id === account.id);
          if (this.disposed || !liveAccount) return;
          const mergedSessions = this.mergeSessions(account.id, rawSessions, now);
          const runningCostSum = mergedSessions
            .filter((session) => session.status === "running")
            .reduce(
              (sum, session) =>
                sum +
                (typeof session.hourlyCost === "number" &&
                Number.isFinite(session.hourlyCost) &&
                session.hourlyCost > 0
                  ? session.hourlyCost
                  : 0),
              0,
            );
          const burnRatePerHour =
            rawUsage.burnRatePerHour ?? (runningCostSum > 0 ? round2(runningCostSum) : null);
          const estimatedHoursRemaining =
            rawUsage.estimatedHoursRemaining ??
            (rawUsage.balance !== null && burnRatePerHour !== null && burnRatePerHour > 0
              ? Number((rawUsage.balance / burnRatePerHour).toFixed(1))
              : null);

          if (
            rawUsage.balance !== null &&
            getOwn(this.baselineBalances, account.id) === undefined
          ) {
            this.baselineBalances[account.id] = rawUsage.balance;
          }
          const baseline = getOwn(this.baselineBalances, account.id) ?? rawUsage.balance;
          const spentSinceBaseline =
            baseline !== null && rawUsage.balance !== null
              ? Number(Math.max(0, baseline - rawUsage.balance).toFixed(3))
              : null;
          this.usage[account.id] = {
            ...rawUsage,
            burnRatePerHour,
            estimatedHoursRemaining,
            baselineBalance: baseline,
            spentSinceBaseline,
          };
          this.sessions[account.id] = mergedSessions;
          delete this.errors[account.id];
          liveAccount.connected = true;
          liveAccount.lastCheckedAt = now;
          delete liveAccount.lastError;
        } catch (error) {
          const liveAccount = this.accounts.find((entry) => entry.id === account.id);
          if (this.disposed || !liveAccount) return;
          const message = error instanceof Error ? error.message : String(error);
          this.errors[account.id] = message;
          liveAccount.connected = false;
          liveAccount.lastCheckedAt = now;
          liveAccount.lastError = message;
        }
      }),
    );

    if (this.disposed) return this.snapshot();
    await this.persist();
    this.emit();
    return this.snapshot();
  }

  async checkCostGuard(accountId?: string, now = Date.now()): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    if (this.disposed) return this.snapshot();
    const targets = accountId
      ? [this.requireAccount(accountId)]
      : this.accounts.filter((account) => account.costGuard.enabled);

    if (targets.length === 0) return this.snapshot();

    await this.refresh(accountId);
    if (this.disposed) return this.snapshot();

    for (const target of targets) {
      const account = this.accounts.find((entry) => entry.id === target.id);
      if (this.disposed || !account || !account.costGuard.enabled) continue;
      const evaluation = evaluateCostGuard({
        account,
        usage: getOwn(this.usage, account.id),
        sessions: getOwn(this.sessions, account.id) ?? [],
        activeTunnelSessions: this.tunnels.activeSessionNames(account.id),
        now,
      });

      this.pushGuardEvents(evaluation.events);

      if (evaluation.stopSessions.length > 0) {
        const adapter = this.getAdapter(account.provider);
        for (const item of evaluation.stopSessions) {
          if (this.disposed || !this.accounts.some((entry) => entry.id === account.id)) break;
          this.tunnels.stopForSession(account.id, item.sessionName);
          try {
            await adapter.stopSession(account, item.sessionName);
            if (!this.disposed && this.accounts.some((entry) => entry.id === account.id)) {
              const existing = getOwn(this.sessions, account.id) ?? [];
              this.sessions[account.id] = existing.filter(
                (session) => session.name !== item.sessionName,
              );
            }
          } catch (error) {
            if (!this.disposed) {
              this.pushGuardEvents([
                {
                  id: randomUUID(),
                  accountId: account.id,
                  sessionName: item.sessionName,
                  severity: "warning",
                  rule: item.rule,
                  message: `Cost guard failed to stop '${item.sessionName}': ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                  timestamp: Date.now(),
                },
              ]);
            }
          }
        }
      }
    }

    this.emit();
    return this.snapshot();
  }

  async updateCostGuard(
    accountId: string,
    patch: Partial<ComputeCostGuardPolicy>,
  ): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    const account = this.requireAccount(accountId);
    account.costGuard = normalizeCostGuardPolicy(patch, account.costGuard);
    // Reset baseline balance when enabling or updating spend cap so spend tracking starts fresh.
    const currentBalance = getOwn(this.usage, account.id)?.balance;
    if (currentBalance !== null && currentBalance !== undefined) {
      this.baselineBalances[account.id] = currentBalance;
      const usage = getOwn(this.usage, account.id);
      if (usage) {
        this.usage[account.id] = {
          ...usage,
          baselineBalance: currentBalance,
          spentSinceBaseline: 0,
        };
      }
    }
    const adapter = this.getAdapter(account.provider);
    const unit =
      getOwn(this.usage, account.id)?.currencyLabel ?? adapter.capabilities.currencyLabel;
    this.pushGuardEvents([
      {
        id: randomUUID(),
        accountId: account.id,
        severity: "info",
        rule: "check",
        message: account.costGuard.enabled
          ? `Cost guard enabled (floor: ${account.costGuard.balanceFloorCu ?? "off"} ${unit}, cap: ${account.costGuard.sessionSpendCapCu ?? "off"} ${unit}, max: ${account.costGuard.maxRuntimeMinutes ?? "off"}m, idle: ${account.costGuard.idleStopMinutes ?? "off"}m).`
          : "Cost guard disabled.",
        timestamp: Date.now(),
      },
    ]);
    await this.persist();
    this.reconcileGuardTimer();
    this.emit();
    return this.snapshot();
  }

  async addAccount(input: AddComputeAccountInput): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    const label = input.label.trim();
    if (!label) {
      throw new ComputeError("InvalidInput", "Account label cannot be empty.");
    }
    const adapter = this.getAdapter(input.provider);
    const isApi = adapter.capabilities.kind === "api";
    const apiKey = input.apiKey?.trim() || undefined;
    if (isApi && !apiKey) {
      throw new ComputeError(
        "InvalidInput",
        `API token/key is required for ${input.provider} accounts.`,
      );
    }
    const apiBaseUrl =
      isApi && input.apiBaseUrl?.trim()
        ? normalizeApiBaseUrl(
            input.apiBaseUrl,
            adapter.capabilities.defaultBaseUrl ?? input.apiBaseUrl,
          )
        : undefined;

    const id = `${input.provider}-${randomUUID().slice(0, 8)}`;
    const configPath =
      input.configPath?.trim() ||
      (isApi
        ? (apiBaseUrl ?? adapter.capabilities.defaultBaseUrl ?? input.provider)
        : this.defaultConfigPath);
    const account: StoredComputeAccount = {
      id,
      provider: input.provider,
      label,
      authStrategy: input.authStrategy ?? (isApi ? "token" : "oauth2"),
      configPath,
      ...(input.oauthConfigPath?.trim() ? { oauthConfigPath: input.oauthConfigPath.trim() } : {}),
      ...(apiKey ? { apiKey, hasApiKey: true } : {}),
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      ...(input.defaultImage?.trim() ? { defaultImage: input.defaultImage.trim() } : {}),
      ...(input.defaultRegion?.trim() ? { defaultRegion: input.defaultRegion.trim() } : {}),
      connected: false,
      costGuard: { ...DEFAULT_COST_GUARD_POLICY },
    };

    const previousAccounts = this.accounts;
    const previousActiveAccountId = this.activeAccountId;
    this.accounts = [...this.accounts, account];
    this.activeAccountId = account.id;
    try {
      await this.persist();
    } catch (error) {
      this.accounts = previousAccounts;
      this.activeAccountId = previousActiveAccountId;
      throw error;
    }
    this.emit();
    return this.refresh(account.id);
  }

  async updateAccount(input: UpdateComputeAccountInput): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    const account = this.requireAccount(input.accountId);
    const adapter = this.getAdapter(account.provider);
    const next: StoredComputeAccount = {
      ...account,
      costGuard: { ...account.costGuard },
    };
    if (input.label !== undefined) {
      const label = input.label.trim();
      if (!label) throw new ComputeError("InvalidInput", "Account label cannot be empty.");
      next.label = label;
    }
    if (input.authStrategy !== undefined) next.authStrategy = input.authStrategy;
    if (input.configPath !== undefined) {
      const configPath = input.configPath.trim();
      if (!configPath) throw new ComputeError("InvalidInput", "Config path cannot be empty.");
      next.configPath = configPath;
    }
    if (input.oauthConfigPath !== undefined) {
      if (input.oauthConfigPath === null || !input.oauthConfigPath.trim()) {
        delete next.oauthConfigPath;
      } else {
        next.oauthConfigPath = input.oauthConfigPath.trim();
      }
    }
    if (input.apiKey !== undefined) {
      if (input.apiKey === null || !input.apiKey.trim()) {
        delete next.apiKey;
        delete next.hasApiKey;
      } else {
        next.apiKey = input.apiKey.trim();
        next.hasApiKey = true;
      }
    }
    if (input.apiBaseUrl !== undefined) {
      if (input.apiBaseUrl === null || !input.apiBaseUrl.trim()) {
        delete next.apiBaseUrl;
        if (adapter.capabilities.defaultBaseUrl) {
          next.configPath = adapter.capabilities.defaultBaseUrl;
        }
      } else {
        const normalized = normalizeApiBaseUrl(
          input.apiBaseUrl,
          adapter.capabilities.defaultBaseUrl ?? input.apiBaseUrl,
        );
        next.apiBaseUrl = normalized;
        next.configPath = normalized;
      }
    }
    if (input.defaultImage !== undefined) {
      if (input.defaultImage === null || !input.defaultImage.trim()) {
        delete next.defaultImage;
      } else {
        next.defaultImage = input.defaultImage.trim();
      }
    }
    if (input.defaultRegion !== undefined) {
      if (input.defaultRegion === null || !input.defaultRegion.trim()) {
        delete next.defaultRegion;
      } else {
        next.defaultRegion = input.defaultRegion.trim();
      }
    }
    const previousAccounts = this.accounts;
    this.accounts = this.accounts.map((entry) => (entry.id === account.id ? next : entry));
    try {
      await this.persist();
    } catch (error) {
      this.accounts = previousAccounts;
      throw error;
    }
    this.emit();
    return this.refresh(account.id);
  }

  async removeAccount(accountId: string): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    const next = this.accounts.filter((entry) => entry.id !== accountId);
    if (next.length === this.accounts.length) {
      throw new ComputeError("AccountNotFound", `Compute account not found: ${accountId}`);
    }
    this.tunnels.stopForAccount(accountId);
    this.accounts = next;
    delete this.usage[accountId];
    delete this.baselineBalances[accountId];
    delete this.sessions[accountId];
    delete this.errors[accountId];
    if (this.activeAccountId === accountId) {
      this.activeAccountId = this.accounts[0]?.id ?? null;
    }
    await this.persist();
    this.reconcileGuardTimer();
    this.emit();
    return this.snapshot();
  }

  async selectAccount(accountId: string): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    const account = this.requireAccount(accountId);
    this.activeAccountId = account.id;
    await this.persist();
    this.emit();
    return this.snapshot();
  }

  async createSession(input: CreateComputeSessionInput): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    const account = this.requireAccount(input.accountId);
    const adapter = this.getAdapter(account.provider);
    const session = await adapter.createSession(account, input);
    const existing = getOwn(this.sessions, account.id) ?? [];
    this.sessions[account.id] = [
      session,
      ...existing.filter((entry) => entry.name !== session.name),
    ];
    delete this.errors[account.id];
    account.connected = true;
    account.lastCheckedAt = Date.now();
    delete account.lastError;
    await this.persist();
    this.emit();
    return this.refresh(account.id);
  }

  async availableSessionNames(accountId?: string): Promise<string[]> {
    await this.ensureInitialized();
    const targetId = accountId ?? this.activeAccountId;
    if (!targetId) return [];
    return (getOwn(this.sessions, targetId) ?? []).map((session) => session.name);
  }

  /**
   * Resolve a target account + canonical CLI session name.
   * - If `requestedName` is omitted and exactly one active session exists, selects it automatically.
   * - If `requestedName` is a display string (`[name] ...`), full ID (`account:name`), or backend endpoint,
   *   normalizes and matches it to the canonical session name.
   */
  async resolveSession(
    accountId?: string,
    requestedName?: string,
  ): Promise<{ account: ComputeAccount; sessionName: string; availableSessions: string[] }> {
    await this.ensureInitialized();
    const account = this.requireAccount(accountId);
    let known = getOwn(this.sessions, account.id);
    if (known === undefined) {
      await this.refresh(account.id);
      known = getOwn(this.sessions, account.id) ?? [];
    }
    const active = known.filter(
      (session) => session.status === "running" || session.status === "starting",
    );
    const pool = active.length > 0 ? active : known;
    const availableSessions = pool.map((session) => session.name);

    const raw = requestedName?.trim();
    if (!raw) {
      if (availableSessions.length === 1) {
        return { account, sessionName: availableSessions[0]!, availableSessions };
      }
      if (availableSessions.length === 0) {
        throw new ComputeError(
          "SessionNotFound",
          `No active sessions found on account '${account.id}'. Create a session first with create_session.`,
        );
      }
      throw new ComputeError(
        "InvalidInput",
        `Multiple active sessions found (${availableSessions.join(", ")}). Specify sessionName explicitly.`,
      );
    }

    const normalized =
      account.provider === "colab"
        ? normalizeColabSessionName(raw)
        : raw.startsWith(`${account.id}:`)
          ? raw.slice(account.id.length + 1).trim()
          : raw;
    const matched = known.find(
      (session) =>
        session.name === normalized ||
        session.name === raw ||
        session.id === raw ||
        session.endpoint === raw ||
        session.endpoint === normalized,
    );
    if (matched) {
      return { account, sessionName: matched.name, availableSessions };
    }

    if (known.length > 0) {
      const hint = availableSessions.length
        ? ` Available sessions: ${availableSessions.join(", ")}.`
        : " No active sessions on this account.";
      throw new ComputeError("SessionNotFound", `Session ${JSON.stringify(raw)} not found.${hint}`);
    }

    return { account, sessionName: normalized || raw, availableSessions };
  }

  async startSession(accountId?: string, sessionName?: string): Promise<ComputeSnapshot> {
    const { account, sessionName: target } = await this.resolveSession(accountId, sessionName);
    const adapter = this.getAdapter(account.provider);
    if (!adapter.startSession) {
      throw new ComputeError(
        "InvalidInput",
        `Provider '${account.provider}' does not support restarting stopped instances.`,
      );
    }
    await adapter.startSession(account, target);
    this.touchSessionActivity(account.id, target);
    this.emit();
    return this.refresh(account.id);
  }

  async stopSession(accountId?: string, sessionName?: string): Promise<ComputeSnapshot> {
    const { account, sessionName: target } = await this.resolveSession(accountId, sessionName);
    const adapter = this.getAdapter(account.provider);
    this.tunnels.stopForSession(account.id, target);
    await adapter.stopSession(account, target);
    const existing = getOwn(this.sessions, account.id) ?? [];
    this.sessions[account.id] =
      adapter.capabilities.kind === "cli"
        ? existing.filter((entry) => entry.name !== target)
        : existing.map((entry) =>
            entry.name === target ? { ...entry, status: "stopped" as const } : entry,
          );
    this.emit();
    return this.refresh(account.id);
  }

  async restartKernel(accountId?: string, sessionName?: string): Promise<ComputeSnapshot> {
    const { account, sessionName: target } = await this.resolveSession(accountId, sessionName);
    const adapter = this.getAdapter(account.provider);
    await adapter.restartKernel(account, target);
    this.touchSessionActivity(account.id, target);
    this.emit();
    return this.snapshot();
  }

  async getSessionUrl(accountId?: string, sessionName?: string): Promise<string> {
    const { account, sessionName: target } = await this.resolveSession(accountId, sessionName);
    const adapter = this.getAdapter(account.provider);
    const url = await adapter.getSessionUrl(account, target);
    const existing = getOwn(this.sessions, account.id) ?? [];
    this.sessions[account.id] = existing.map((session) =>
      session.name === target ? { ...session, url } : session,
    );
    this.emit();
    return url;
  }

  async inspectSessionHardware(
    accountId?: string,
    sessionName?: string,
  ): Promise<ComputeHardwareInfo> {
    const { account, sessionName: target } = await this.resolveSession(accountId, sessionName);
    const adapter = this.getAdapter(account.provider);
    const hardware = await adapter.inspectHardware(account, target);
    const existing = getOwn(this.sessions, account.id) ?? [];
    this.sessions[account.id] = existing.map((session) =>
      session.name === target ? { ...session, hardware, lastActivityAt: Date.now() } : session,
    );
    this.emit();
    return hardware;
  }

  async execCode(input: ComputeExecInput): Promise<ComputeExecResult> {
    const { account, sessionName: target } = await this.resolveSession(
      input.accountId,
      input.sessionName,
    );
    const adapter = this.getAdapter(account.provider);
    const result = await adapter.execCode(account, target, input.code, {
      timeoutMs: input.timeoutMs,
    });
    this.touchSessionActivity(account.id, target);
    this.emit();
    return result;
  }

  async uploadFile(input: ComputeFileTransferInput): Promise<void> {
    const { account, sessionName: target } = await this.resolveSession(
      input.accountId,
      input.sessionName,
    );
    const adapter = this.getAdapter(account.provider);
    await adapter.uploadFile(account, target, input.localPath, input.remotePath);
    this.touchSessionActivity(account.id, target);
    this.emit();
  }

  async downloadFile(input: ComputeFileTransferInput): Promise<void> {
    const { account, sessionName: target } = await this.resolveSession(
      input.accountId,
      input.sessionName,
    );
    const adapter = this.getAdapter(account.provider);
    await adapter.downloadFile(account, target, input.remotePath, input.localPath);
    this.touchSessionActivity(account.id, target);
    this.emit();
  }

  async startTunnel(input: CreateComputeTunnelInput): Promise<ComputeTunnel> {
    if (this.disposed) {
      throw new ComputeError("TunnelFailed", "Compute manager has been disposed.");
    }
    const { account, sessionName: target } = await this.resolveSession(
      input.accountId,
      input.sessionName,
    );
    if (this.disposed || !this.accounts.some((entry) => entry.id === account.id)) {
      throw new ComputeError("TunnelFailed", "Compute account is no longer active.");
    }
    const adapter = this.getAdapter(account.provider);
    const tunnel = this.tunnels.start({
      account,
      adapter,
      sessionName: target,
      localPort: input.localPort,
      remotePort: input.remotePort,
    });
    this.touchSessionActivity(account.id, target);
    return tunnel;
  }

  async stopTunnel(tunnelId: string): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    this.tunnels.stop(tunnelId);
    return this.snapshot();
  }

  async saveCustomPlugin(input: SaveCustomPluginInput): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    const saved = await this.pluginStore.saveCustom(input);
    this.customPlugins = [...this.customPlugins.filter((plugin) => plugin.id !== saved.id), saved];
    this.emit();
    return this.snapshot();
  }

  async removeCustomPlugin(pluginId: string): Promise<ComputeSnapshot> {
    await this.ensureInitialized();
    await this.pluginStore.removeCustom(pluginId);
    this.customPlugins = this.customPlugins.filter((plugin) => plugin.id !== pluginId);
    this.emit();
    return this.snapshot();
  }

  async runPlugin(input: RunComputePluginInput): Promise<ComputePluginRun> {
    const { account, sessionName: target } = await this.resolveSession(
      input.accountId,
      input.sessionName,
    );
    const adapter = this.getAdapter(account.provider);
    const manifest = this.allPlugins().find((plugin) => plugin.id === input.pluginId);
    if (!manifest) {
      throw new ComputeError("PluginNotFound", `Compute plugin not found: ${input.pluginId}`);
    }

    const mergedParams: Record<string, string | number | boolean> = {};
    for (const param of manifest.parameters) {
      if (param.defaultValue !== undefined) {
        mergedParams[param.key] = param.defaultValue;
      }
      if (Object.prototype.hasOwnProperty.call(input.params, param.key)) {
        mergedParams[param.key] = input.params[param.key]!;
      }
      if (param.required && !String(mergedParams[param.key] ?? "").trim()) {
        throw new ComputeError("InvalidInput", `Missing required plugin parameter: ${param.label}`);
      }
    }

    const script = manifest.builtin
      ? buildBuiltinPluginScript(manifest.id, mergedParams)
      : renderCustomPluginScript(manifest, mergedParams);
    if (!script) {
      throw new ComputeError("PluginNotFound", `No script generator for plugin: ${manifest.id}`);
    }

    const run: ComputePluginRun = {
      id: `run-${randomUUID().slice(0, 8)}`,
      pluginId: manifest.id,
      pluginName: manifest.name,
      accountId: account.id,
      sessionName: target,
      status: "running",
      startedAt: Date.now(),
      output: "",
    };
    this.pluginRuns = [run, ...this.pluginRuns].slice(0, MAX_PLUGIN_RUNS);
    this.emit();

    try {
      const execResult = await adapter.execCode(account, target, script, {
        timeoutMs: 300_000,
      });
      this.touchSessionActivity(account.id, target);
      const combined = [execResult.stdout, execResult.stderr].filter(Boolean).join("\n");
      run.output = combined;
      run.finishedAt = Date.now();
      if (execResult.exitCode !== 0) {
        run.status = "failed";
        run.error = execResult.stderr || `Plugin script exited with code ${execResult.exitCode}`;
      } else {
        run.status = "succeeded";
        const remotePort = Number(mergedParams.port ?? manifest.defaultRemotePort ?? 0);
        if (
          input.autoForwardPort &&
          remotePort > 0 &&
          !this.disposed &&
          this.accounts.some((entry) => entry.id === account.id)
        ) {
          const localPort = input.localPort ?? remotePort;
          try {
            const tunnel = this.tunnels.start({
              account,
              adapter,
              sessionName: target,
              localPort,
              remotePort,
            });
            run.tunnelId = tunnel.id;
            run.forwardedUrl = tunnel.url;
          } catch (tunnelError) {
            run.output = `${run.output}\n[Port forward skipped: ${
              tunnelError instanceof Error ? tunnelError.message : String(tunnelError)
            }]`.trim();
          }
        }
      }
    } catch (error) {
      run.status = "failed";
      run.finishedAt = Date.now();
      run.error = error instanceof Error ? error.message : String(error);
    }

    this.emit();
    return { ...run };
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    if (this.guardTimer) {
      clearInterval(this.guardTimer);
      this.guardTimer = undefined;
    }
    this.tunnels.dispose();
  }
}
