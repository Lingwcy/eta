import type {
  AddComputeAccountInput,
  ComputeCostGuardPolicy,
  ComputeExecInput,
  ComputeExecResult,
  ComputeFileTransferInput,
  ComputeHardwareInfo,
  ComputePluginRun,
  ComputeSnapshot,
  ComputeSwitchImpact,
  ComputeTunnel,
  CreateComputeSessionInput,
  CreateComputeTunnelInput,
  RunComputePluginInput,
  SaveCustomPluginInput,
  UpdateComputeAccountInput,
} from "@eta/compute";
import type { AppearanceSnapshot } from "./appearance.ts";
import type {
  DesktopNotificationRequest,
  DesktopNotificationResult,
} from "./shared/notifications.ts";
import type { TerminalCommand, TerminalEvent, TerminalSessionInfo } from "./shared/terminal.ts";
import type { DesktopScheduleSnapshot } from "./shared/schedules.ts";
import type { ScheduleRequest, ScheduleOccurrence } from "@eta/core/shared/schedules";
import type {
  ScheduleWriteInput,
  ScheduleProposeInput,
  ScheduleDecisionInput,
  ScheduleRunInput,
} from "@eta/core/service/schedules/management";
import type { ReviewStats } from "@eta/core/service/runtime/review-log";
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
import type { CreateThreadConfiguration, ForkThreadInput } from "@eta/core/agent/protocol";
import type { BotConnection, BotState } from "./shared/bot.ts";
import type { SubagentCommand, SubagentSummary } from "@eta/core/shared/subagents";
import type { ImageAttachment, ImageSource } from "@eta/core/images/types";
import type { AuthProvider, LoginMethod, LoginState } from "./authentication.ts";
import type { QuotaConnection, SubscriptionQuota } from "@eta/core/shared/subscription-quota";
import type { OperationAdmission, OperationResult } from "@eta/core/agent/protocol";
import type { SessionResponse, SnapshotResponse } from "@eta/core/agent/protocol";
import type { AgentModel, ThinkingLevel } from "@eta/core/agent/protocol";
import type { DesktopSettings } from "./shared/settings.ts";
import type { ProjectMetadata } from "@eta/core/shared/projects";
import type { WorkspaceMetadata } from "@eta/core/shared/workspaces";
import type { ThreadMetadata } from "@eta/core/shared/threads";
import type { BrowserCommand, BrowserEvent, BrowserState } from "./browser/protocol.ts";
import type { StorageReport, StorageTarget } from "./shared/storage.ts";
import type { SkillCatalog } from "@eta/core/skills/types";
import type {
  WebSearchKeyedProviderId,
  WebSearchProviderId,
  WebSearchStatusSnapshot,
  WebSearchTestResult,
} from "@eta/core/shared/web-search";
import type {
  CustomProviderSaveInput,
  CustomProviderSummary,
  CustomProviderTestInput,
  CustomProviderTestResult,
} from "@eta/core/shared/custom-providers";
import type { SandboxMode } from "@eta/core/shared/sandbox";
import type {
  SshBinding,
  SshConnectState,
  SshDiscoverySnapshot,
  SshProbeResult,
  SshRemoteDirListing,
} from "@eta/core/shared/ssh";
import type { MessageReference } from "./shared/i18n/messages.ts";
import type { AppLocale } from "./shared/i18n/locales.ts";
import type { DesktopPluginHealthResult, DesktopPluginsSnapshot } from "./shared/plugins.ts";
import type { ComputerPermission, ComputerStatus } from "./shared/computer.ts";
import type {
  FileEditorOption,
  OpenFileTargetInput,
  WorkspaceFilePreviewInput,
  WorkspaceFilePreviewResult,
} from "./shared/workspace-files.ts";
import type {
  PrepareAttachmentInput,
  PreparedAttachmentResult,
  WorkspaceFileSearchInput,
  WorkspaceFileSearchResult,
} from "./shared/composer-context.ts";

export type AgentEvent =
  | { type: "snapshot"; value: SnapshotResponse }
  | { type: "error"; message: string; localization?: MessageReference };

export interface CommandErrorDto {
  code: string;
  message: string;
  retryable: boolean;
  localization?: MessageReference;
}
export type CommandReply<A> = { ok: true; value: A } | { ok: false; error: CommandErrorDto };

export interface AgentBridge {
  openThread(id: string): Promise<SessionResponse>;
  /** Preserve retry policy as data across Electron contextBridge, not a thrown Error. */
  openThreadReply?(id: string): Promise<CommandReply<SessionResponse>>;
  operation(id: string, operationId: string): Promise<OperationResult>;
  configureSandbox(id: string, mode: SandboxMode): Promise<SessionResponse>;
  configureThread(
    id: string,
    provider: string,
    modelId: string,
    thinkingLevel: ThinkingLevel,
  ): Promise<SessionResponse>;
  submit(
    sessionId: string,
    prompt: string,
    images?: readonly ImageAttachment[],
    /** Retried attempts of one logical message reuse its durable identity. */
    requestId?: string,
    whenBusy?: import("@eta/core/agent/protocol").InputMode,
  ): Promise<OperationAdmission>;
  withdrawInput?(
    sessionId: string,
    operationId: string,
  ): Promise<import("@eta/core/agent/protocol").WithdrawnInput>;
  /** Keep unknown-admission retry policy intact across Electron contextBridge. */
  submitReply?(
    ...args: Parameters<AgentBridge["submit"]>
  ): Promise<CommandReply<OperationAdmission>>;
  stop(sessionId: string): Promise<void>;
  subscribe(sessionId: string, listener: (event: AgentEvent) => void, path?: string): () => void;
}

export interface DesktopLibrary {
  bot?: BotState;
  runningThreadIds?: readonly string[];
  projects: ReadonlyArray<ProjectMetadata>;
  workspaces: ReadonlyArray<WorkspaceMetadata>;
  threads: ReadonlyArray<ThreadMetadata>;
  settings: DesktopSettings;
  models: ReadonlyArray<AgentModel>;
  providers: ReadonlyArray<AuthProvider>;
  credentials: ReadonlyArray<{ providerId: string; type: "api_key" | "oauth" }>;
  /** User-configured custom / relay providers (non-secret summaries only). */
  customProviders?: ReadonlyArray<CustomProviderSummary>;
  /** Local, explicitly signed-in accounts with a supported quota reader; never credentials. */
  quotaConnections?: readonly QuotaConnection[];
}

/** Mirrors electron-updater's lifecycle; `unsupported` covers unpackaged development builds. */
export type UpdateState =
  | { status: "unsupported" }
  | { status: "idle" }
  | { status: "checking" }
  | { status: "not-available" }
  | { status: "available"; version: string }
  | { status: "downloading"; version: string; percent: number }
  | { status: "downloaded"; version: string }
  | { status: "error"; message: string; releaseUrl: string };

export interface AppInfo {
  locale?: AppLocale;
  platform?: string;
  version: string;
}

export interface DesktopBridge extends AgentBridge {
  readonly initialAppearance: AppearanceSnapshot;
  appearance(): Promise<AppearanceSnapshot>;
  subscribeAppearance(listener: (snapshot: AppearanceSnapshot) => void): () => void;
  scheduleSnapshot(): Promise<DesktopScheduleSnapshot>;
  writeSchedule(input: ScheduleWriteInput): Promise<ScheduleRequest>;
  proposeSchedule(input: ScheduleProposeInput): Promise<ScheduleRequest>;
  decideSchedule(input: ScheduleDecisionInput, approved: boolean): Promise<ScheduleRequest>;
  runSchedule(input: ScheduleRunInput): Promise<ScheduleRequest>;
  scheduleRuns(scheduleId: string): Promise<readonly ScheduleOccurrence[]>;
  scheduleRequest(threadId: string, requestId: string): Promise<ScheduleRequest | undefined>;
  subscribeSchedules(listener: () => void): () => void;
  githubIdentity(projectId: string): Promise<GitHubIdentity>;
  githubQuery(input: GitHubQuery): Promise<GitHubPage>;
  decideApproval(
    id: string,
    requestId: string,
    approved: boolean,
    reuse?: "call" | "run",
  ): Promise<SessionResponse>;
  /** `null` skips the questions. */
  answerQuestion(
    id: string,
    requestId: string,
    answers: readonly import("@eta/core/shared/questions").UserAnswer[] | null,
  ): Promise<SessionResponse>;
  /** Summary of this computer's automatic review log. */
  reviewStats(): Promise<ReviewStats>;
  /** Live repository state of a workspace in its own environment (this computer or the Bot). */
  gitRepository(workspaceId: string): Promise<GitRepositoryInfo>;
  gitBranches(workspaceId: string): Promise<readonly GitBranch[]>;
  workspaceChanges(input: WorkspaceChangesInput): Promise<WorkspaceChanges>;
  workspaceFileDiff(input: WorkspaceFileDiffInput): Promise<DiffContent>;
  fileChangeDiff(input: FileChangeDiffInput): Promise<DiffContent>;
  selectGitHubRemote(
    projectId: string,
    remoteName: string | null,
    requestId?: string,
  ): Promise<GitRepositoryInfo>;
  listWorktrees(projectId: string): Promise<readonly WorktreeSummary[]>;
  reconcileWorktrees(projectId: string): Promise<readonly WorktreeSummary[]>;
  createWorktree(input: CreateWorktreeInput): Promise<WorktreeSummary>;
  removeWorktree(workspaceId: string, requestId: string): Promise<WorktreeSummary>;
  importBotCredentials(): Promise<{ imported: number }>;
  removeBotCredential(providerId: string): Promise<void>;
  connectBot(connection: BotConnection): Promise<BotState>;
  disconnectBot(): Promise<BotState>;
  mobile(
    command: import("./shared/mobile.ts").MobileCommand,
  ): Promise<import("./shared/mobile.ts").MobileStatus>;
  reconnectBot(): Promise<BotState>;
  subagent(id: string, command: SubagentCommand): Promise<readonly SubagentSummary[]>;
  skills(cwd?: string, workspaceId?: string): Promise<SkillCatalog>;
  /** Slash commands a local agent runs itself. */
  agentCommands(provider: string): Promise<readonly import("@eta/harness/types").HarnessCommand[]>;
  openSkillsDirectory(path: string, cwd?: string): Promise<void>;
  unloadSkill(id: string, name: string): Promise<void>;
  subscribeLibrary(listener: (reason?: "credentials") => void): () => void;
  openThreadWindow(id: string): Promise<void>;
  openThreadFile(id: string, mode: "default" | "reveal" | "choose"): Promise<void>;
  saveMarkdownFile?(input: {
    defaultName: string;
    content: string;
  }): Promise<{ saved: boolean; filePath?: string }>;
  readWorkspaceFile(input: WorkspaceFilePreviewInput): Promise<WorkspaceFilePreviewResult>;
  searchWorkspaceFiles?(input: WorkspaceFileSearchInput): Promise<WorkspaceFileSearchResult>;
  prepareAttachment?(input: PrepareAttachmentInput): Promise<PreparedAttachmentResult>;
  getPathForFile?(file: File): string | null;
  chooseFiles?(options?: { cwd?: string; multiple?: boolean }): Promise<readonly string[]>;
  readClipboardFiles?(): Promise<readonly string[]>;
  availableEditors(): Promise<readonly FileEditorOption[]>;
  openFileTarget(input: OpenFileTargetInput): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
  moveThread(id: string, projectId: string | null): Promise<ThreadMetadata>;
  deleteThread(id: string): Promise<void>;
  storage(): Promise<StorageReport>;
  revealStorage(target: StorageTarget): Promise<void>;
  browser(command: BrowserCommand): Promise<BrowserState | null>;
  subscribeBrowser(listener: (event: BrowserEvent) => void): () => void;
  terminal(command: TerminalCommand): Promise<TerminalSessionInfo | null>;
  terminalWrite(terminalId: string, data: string): void;
  terminalResize(terminalId: string, cols: number, rows: number): void;
  terminalAck(terminalId: string, chars: number): void;
  subscribeTerminal(listener: (event: TerminalEvent) => void): () => void;
  library(): Promise<DesktopLibrary>;
  prepareImage(
    source: ImageSource,
    cwd?: string,
    provider?: string,
    modelId?: string,
  ): Promise<ImageAttachment>;
  chooseProject(): Promise<ProjectMetadata | null>;
  chooseDirectory(): Promise<string | null>;
  chooseSshConfigFile(): Promise<string | null>;
  createCloudProject(name: string, requestId: string): Promise<ProjectMetadata>;
  registerProject(rootPath: string, name: string): Promise<ProjectMetadata>;
  createThread(
    workspaceId: string | null,
    requestId: string,
    configuration?: CreateThreadConfiguration,
    environment?: "local" | "cloud" | "ssh",
  ): Promise<SessionResponse>;
  forkThread?(input: ForkThreadInput): Promise<SessionResponse>;
  sshSnapshot(configPath?: string): Promise<SshDiscoverySnapshot>;
  sshProbe(binding: SshBinding): Promise<SshProbeResult>;
  sshConnectStart(binding: SshBinding): Promise<SshConnectState>;
  sshConnectState(id: string): Promise<SshConnectState | null>;
  sshConnectAnswer(id: string, promptId: string, value: string): Promise<SshConnectState>;
  sshConnectCancel(id: string): Promise<SshConnectState | null>;
  sshListDirs(binding: SshBinding, path?: string): Promise<SshRemoteDirListing>;
  renameThread(id: string, title: string): Promise<ThreadMetadata>;
  archiveThread(id: string, archived: boolean): Promise<ThreadMetadata>;
  resume(id: string): Promise<void>;
  compact(id: string): Promise<void>;
  updateSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings>;
  webSearchStatus?(): Promise<WebSearchStatusSnapshot>;
  setWebSearchKey?(
    providerId: WebSearchKeyedProviderId,
    apiKey: string,
  ): Promise<WebSearchStatusSnapshot>;
  removeWebSearchKey?(providerId: WebSearchKeyedProviderId): Promise<WebSearchStatusSnapshot>;
  testWebSearch?(providerId: WebSearchProviderId): Promise<WebSearchTestResult>;
  computerStatus(): Promise<ComputerStatus>;
  openComputerPermissions(permission: ComputerPermission): Promise<void>;
  subscribeCompute(listener: () => void): () => void;
  computeSnapshot(): Promise<ComputeSnapshot>;
  computeRefresh(accountId?: string): Promise<ComputeSnapshot>;
  computePreviewSwitch(toAccountId: string): Promise<ComputeSwitchImpact>;
  computeAddAccount(input: AddComputeAccountInput): Promise<ComputeSnapshot>;
  computeUpdateAccount(input: UpdateComputeAccountInput): Promise<ComputeSnapshot>;
  computeRemoveAccount(accountId: string): Promise<ComputeSnapshot>;
  computeSelectAccount(accountId: string): Promise<ComputeSnapshot>;
  computeUpdateCostGuard(
    accountId: string,
    patch: Partial<ComputeCostGuardPolicy>,
  ): Promise<ComputeSnapshot>;
  computeCheckCostGuard(accountId?: string): Promise<ComputeSnapshot>;
  computeCreateSession(input: CreateComputeSessionInput): Promise<ComputeSnapshot>;
  computeStartSession(accountId: string, sessionName: string): Promise<ComputeSnapshot>;
  computeStopSession(accountId: string, sessionName: string): Promise<ComputeSnapshot>;
  computeRestartKernel(accountId: string, sessionName: string): Promise<ComputeSnapshot>;
  computeSessionUrl(accountId: string, sessionName: string): Promise<string>;
  computeInspectHardware(accountId: string, sessionName: string): Promise<ComputeHardwareInfo>;
  computeExec(input: ComputeExecInput): Promise<ComputeExecResult>;
  computeUploadFile(input: ComputeFileTransferInput): Promise<void>;
  computeDownloadFile(input: ComputeFileTransferInput): Promise<void>;
  computeStartTunnel(input: CreateComputeTunnelInput): Promise<ComputeTunnel>;
  computeStopTunnel(tunnelId: string): Promise<ComputeSnapshot>;
  computeRunPlugin(input: RunComputePluginInput): Promise<ComputePluginRun>;
  computeSaveCustomPlugin(input: SaveCustomPluginInput): Promise<ComputeSnapshot>;
  computeRemoveCustomPlugin(pluginId: string): Promise<ComputeSnapshot>;
  subscribePlugins(listener: () => void): () => void;
  pluginsSnapshot(): Promise<DesktopPluginsSnapshot>;
  pluginsRefresh(): Promise<DesktopPluginsSnapshot>;
  pluginsSetEnabled(pluginId: string, enabled: boolean): Promise<DesktopPluginsSnapshot>;
  pluginsSetupRuntime(pluginId: string): Promise<DesktopPluginsSnapshot>;
  pluginsCancelSetup(pluginId: string): Promise<boolean>;
  pluginsUninstall(pluginId: string): Promise<DesktopPluginsSnapshot>;
  pluginsCheckHealth(pluginId: string): Promise<DesktopPluginHealthResult>;
  pluginsOpenFolder(pluginId: string): Promise<void>;
  startLogin(provider: string, method: LoginMethod): Promise<LoginState>;
  loginState(id: string): Promise<LoginState>;
  answerLogin(id: string, promptId: string, value: string): Promise<void>;
  cancelLogin(id: string): Promise<void>;
  openLoginLink(id: string, url: string): Promise<void>;
  removeCredential(provider: string, method: LoginMethod): Promise<void>;
  saveCustomProvider(input: CustomProviderSaveInput): Promise<CustomProviderSummary>;
  deleteCustomProvider(id: string): Promise<void>;
  testCustomProvider(input: CustomProviderTestInput): Promise<CustomProviderTestResult>;
  refreshCustomProvider(id: string): Promise<CustomProviderSummary>;
  subscriptionQuota(
    providerId: string,
    connectionId: string,
    refresh?: boolean,
  ): Promise<SubscriptionQuota | null>;
  appInfo(): Promise<AppInfo>;
  updateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  installUpdate(): Promise<void>;
  openReleasePage(): Promise<void>;
  subscribeUpdate(listener: (state: UpdateState) => void): () => void;
  notifyThread?(request: DesktopNotificationRequest): Promise<DesktopNotificationResult>;
  setActiveThread?(threadId: string | null): void;
  subscribeOpenThread?(listener: (threadId: string) => void): () => void;
}

declare global {
  interface Window {
    eta: DesktopBridge;
  }
}
