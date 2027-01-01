import { parseInitialAppearance } from "./preload-appearance.ts";
import type { AppearanceSnapshot } from "./appearance.ts";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { DesktopBridge } from "./bridge.ts";
import type { CommandReply, UpdateState } from "./bridge.ts";
import type { OperationAdmission, SnapshotResponse } from "@eta/core/agent/protocol";
import { applyIpcSnapshotDelta } from "./ipc-snapshot-delta.ts";
import type { AgentIpcEvent } from "./ipc-snapshot-delta.ts";
import { unwrapReply } from "./command-reply.ts";
import type { BrowserEvent } from "./browser/protocol.ts";
import type { TerminalEvent } from "./shared/terminal.ts";

async function invoke<A>(channel: string, ...args: unknown[]): Promise<A> {
  return unwrapReply((await ipcRenderer.invoke(channel, ...args)) as CommandReply<A>);
}

function submitReply(
  ...[id, prompt, images, requestId, whenBusy]: Parameters<DesktopBridge["submit"]>
): Promise<CommandReply<OperationAdmission>> {
  return ipcRenderer.invoke("eta:command", {
    type: "submit",
    id,
    prompt,
    ...(whenBusy === undefined ? {} : { whenBusy }),
    ...(images === undefined ? {} : { images }),
    requestId: requestId ?? globalThis.crypto.randomUUID(),
  });
}

const bridge: DesktopBridge = {
  initialAppearance: parseInitialAppearance(process.argv),
  appearance: () => invoke("eta:appearance"),
  subscribeAppearance(listener) {
    const onChange = (_event: Electron.IpcRendererEvent, snapshot: AppearanceSnapshot) =>
      listener(snapshot);
    ipcRenderer.on("eta:appearance-changed", onChange);
    return () => ipcRenderer.removeListener("eta:appearance-changed", onChange);
  },
  scheduleSnapshot: () => invoke("eta:command", { type: "schedule-snapshot" }),
  writeSchedule: (input) => invoke("eta:command", { type: "schedule-write", input }),
  proposeSchedule: (input) => invoke("eta:command", { type: "schedule-propose", input }),
  decideSchedule: (input, approved) =>
    invoke("eta:command", { type: "schedule-decide", input, approved }),
  runSchedule: (input) => invoke("eta:command", { type: "schedule-run", input }),
  scheduleRuns: (scheduleId) => invoke("eta:command", { type: "schedule-runs", scheduleId }),
  scheduleRequest: (threadId, requestId) =>
    invoke("eta:command", { type: "schedule-request", threadId, requestId }),
  subscribeSchedules(listener) {
    ipcRenderer.on("eta:schedules-changed", listener);
    return () => ipcRenderer.removeListener("eta:schedules-changed", listener);
  },
  importBotCredentials: () => invoke("eta:command", { type: "bot-import-credentials" }),
  removeBotCredential: (providerId) =>
    invoke("eta:command", { type: "bot-remove-credential", providerId }),
  connectBot: (connection) => invoke("eta:command", { type: "bot-connect", connection }),
  disconnectBot: () => invoke("eta:command", { type: "bot-disconnect" }),
  mobile: (command) => invoke("eta:command", { type: "mobile", command }),
  reconnectBot: () => invoke("eta:command", { type: "bot-reconnect" }),
  subagent: (id, command) =>
    invoke("eta:command", {
      type: "subagent",
      id,
      command,
      requestId: globalThis.crypto.randomUUID(),
    }),
  skills: (cwd, workspaceId) =>
    invoke("eta:command", {
      type: "skills",
      ...(cwd ? { cwd } : {}),
      ...(workspaceId ? { workspaceId } : {}),
    }),
  openSkillsDirectory: (path, cwd) =>
    invoke("eta:command", { type: "open-skills-directory", path, ...(cwd ? { cwd } : {}) }),
  unloadSkill: (id, name) => invoke("eta:command", { type: "unload-skill", id, name }),
  subscribeLibrary(listener) {
    const onChange = (_event: Electron.IpcRendererEvent, reason: unknown) =>
      listener(reason === "credentials" ? reason : undefined);
    ipcRenderer.on("eta:library-changed", onChange);
    return () => ipcRenderer.removeListener("eta:library-changed", onChange);
  },
  openThreadWindow: (id) => invoke("eta:thread-window", id),
  openThreadFile: (id, mode) => invoke("eta:thread-file", id, mode),
  saveMarkdownFile: (input) => invoke("eta:save-markdown-file", input),
  readWorkspaceFile: (input) => invoke("eta:command", { type: "read-workspace-file", input }),
  searchWorkspaceFiles: (input) => invoke("eta:command", { type: "search-workspace-files", input }),
  prepareAttachment: (input) => invoke("eta:command", { type: "prepare-attachment", input }),
  getPathForFile: (file) => {
    try {
      return webUtils?.getPathForFile(file) || null;
    } catch {
      return null;
    }
  },
  chooseFiles: (options) => invoke("eta:choose-files", options),
  readClipboardFiles: () => invoke("eta:read-clipboard-files"),
  availableEditors: () => invoke("eta:available-editors"),
  openFileTarget: (input) => invoke("eta:open-file-target", input),
  openExternalUrl: (url) => invoke("eta:open-external-url", url),
  moveThread: (id, projectId) => invoke("eta:command", { type: "move-thread", id, projectId }),
  deleteThread: (id) => invoke("eta:command", { type: "delete-thread", id }),
  storage: () => invoke("eta:command", { type: "storage" }),
  revealStorage: (target) => invoke("eta:command", { type: "reveal-storage", target }),
  browser: (command) => invoke("browser:command", command),
  subscribeBrowser(listener) {
    const onEvent = (_event: Electron.IpcRendererEvent, value: BrowserEvent) => listener(value);
    ipcRenderer.on("browser:event", onEvent);
    return () => ipcRenderer.removeListener("browser:event", onEvent);
  },
  terminal: (command) => invoke("terminal:command", command),
  terminalWrite: (terminalId, data) => ipcRenderer.send("terminal:write", terminalId, data),
  terminalResize: (terminalId, cols, rows) =>
    ipcRenderer.send("terminal:resize", terminalId, cols, rows),
  terminalAck: (terminalId, chars) => ipcRenderer.send("terminal:ack", terminalId, chars),
  subscribeTerminal(listener) {
    const onEvent = (_event: Electron.IpcRendererEvent, value: TerminalEvent) => listener(value);
    ipcRenderer.on("terminal:event", onEvent);
    return () => ipcRenderer.removeListener("terminal:event", onEvent);
  },
  prepareImage: (source, cwd, provider, modelId) =>
    invoke("eta:command", {
      type: "prepare-image",
      source,
      ...(cwd === undefined ? {} : { cwd }),
      ...(provider === undefined ? {} : { provider }),
      ...(modelId === undefined ? {} : { modelId }),
    }),
  library: () => invoke("eta:command", { type: "library" }),
  chooseProject: () => invoke("eta:choose-project"),
  chooseDirectory: () => invoke("eta:choose-directory"),
  chooseSshConfigFile: () => invoke("eta:choose-ssh-config"),
  createCloudProject: (name, requestId) =>
    invoke("eta:command", { type: "create-cloud-project", name, requestId }),
  registerProject: (rootPath, name) =>
    invoke("eta:command", { type: "register-project", rootPath, name }),
  createThread: (workspaceId, requestId, configuration, environment) =>
    invoke("eta:command", {
      type: "create",
      workspaceId,
      requestId,
      ...(configuration ? { configuration } : {}),
      ...(environment ? { environment } : {}),
    }),
  forkThread: (input) => invoke("eta:command", { type: "fork-thread", input }),
  sshSnapshot: (configPath) =>
    invoke("eta:command", {
      type: "ssh-snapshot",
      ...(configPath ? { configPath } : {}),
    }),
  sshProbe: (binding) => invoke("eta:command", { type: "ssh-probe", binding }),
  sshConnectStart: (binding) => invoke("eta:command", { type: "ssh-connect-start", binding }),
  sshConnectState: (id) => invoke("eta:command", { type: "ssh-connect-state", id }),
  sshConnectAnswer: (id, promptId, value) =>
    invoke("eta:command", { type: "ssh-connect-answer", id, promptId, value }),
  sshConnectCancel: (id) => invoke("eta:command", { type: "ssh-connect-cancel", id }),
  sshListDirs: (binding, path) =>
    invoke("eta:command", {
      type: "ssh-list-dirs",
      binding,
      ...(path ? { path } : {}),
    }),
  openThread: (id) => invoke("eta:command", { type: "open", id }),
  openThreadReply: (id) => ipcRenderer.invoke("eta:command", { type: "open", id }),
  operation: (id, operationId) => invoke("eta:command", { type: "operation", id, operationId }),
  configureSandbox: (id, mode) => invoke("eta:command", { type: "configure-sandbox", id, mode }),
  decideApproval: (id, requestId, approved, reuse) =>
    invoke("eta:command", {
      type: "decide-approval",
      id,
      requestId,
      approved,
      ...(reuse ? { reuse } : {}),
    }),
  answerQuestion: (id, requestId, answers) =>
    invoke("eta:command", { type: "answer-question", id, requestId, answers }),
  agentCommands: (provider) => invoke("eta:command", { type: "agent-commands", provider }),
  reviewStats: () => invoke("eta:command", { type: "review-stats" }),
  githubIdentity: (projectId) => invoke("eta:command", { type: "github-identity", projectId }),
  githubQuery: (input) => invoke("eta:command", { type: "github-query", input }),
  gitRepository: (workspaceId) => invoke("eta:command", { type: "git-repository", workspaceId }),
  gitBranches: (workspaceId) => invoke("eta:command", { type: "git-branches", workspaceId }),
  workspaceChanges: (input) => invoke("eta:command", { type: "workspace-changes", input }),
  workspaceFileDiff: (input) => invoke("eta:command", { type: "workspace-file-diff", input }),
  fileChangeDiff: (input) => invoke("eta:command", { type: "file-change-diff", input }),
  selectGitHubRemote: (projectId, remoteName, requestId) =>
    invoke("eta:command", {
      type: "select-github-remote",
      projectId,
      remoteName,
      ...(requestId ? { requestId } : {}),
    }),
  listWorktrees: (projectId) => invoke("eta:command", { type: "list-worktrees", projectId }),
  reconcileWorktrees: (projectId) =>
    invoke("eta:command", { type: "reconcile-worktrees", projectId }),
  createWorktree: (input) => invoke("eta:command", { type: "create-worktree", input }),
  removeWorktree: (workspaceId, requestId) =>
    invoke("eta:command", { type: "remove-worktree", workspaceId, requestId }),
  renameThread: (id, title) => invoke("eta:command", { type: "rename", id, title }),
  archiveThread: (id, archived) => invoke("eta:command", { type: "archive", id, archived }),
  configureThread: (id, provider, modelId, thinkingLevel) =>
    invoke("eta:command", { type: "configure", id, provider, modelId, thinkingLevel }),
  submit: async (...args) => unwrapReply(await submitReply(...args)),
  submitReply,
  withdrawInput: (id, operationId) =>
    invoke("eta:command", { type: "withdraw-input", id, operationId }),
  stop: (id) => invoke("eta:command", { type: "stop", id }),
  resume: (id) => invoke("eta:command", { type: "resume", id }),
  compact: (id) => invoke("eta:command", { type: "compact", id }),
  updateSettings: (patch) => invoke("eta:command", { type: "settings", patch }),
  webSearchStatus: () => invoke("eta:command", { type: "web-search-status" }),
  setWebSearchKey: (providerId, apiKey) =>
    invoke("eta:command", { type: "web-search-set-key", providerId, apiKey }),
  removeWebSearchKey: (providerId) =>
    invoke("eta:command", { type: "web-search-remove-key", providerId }),
  testWebSearch: (providerId) => invoke("eta:command", { type: "web-search-test", providerId }),
  computerStatus: () => invoke("eta:command", { type: "computer-status" }),
  openComputerPermissions: (permission) =>
    invoke("eta:command", { type: "computer-permission", permission }),
  subscribeCompute(listener) {
    ipcRenderer.on("eta:compute-changed", listener);
    return () => ipcRenderer.removeListener("eta:compute-changed", listener);
  },
  computeSnapshot: () => invoke("eta:command", { type: "compute-snapshot" }),
  computeRefresh: (accountId) =>
    invoke("eta:command", {
      type: "compute-refresh",
      ...(accountId ? { accountId } : {}),
    }),
  computePreviewSwitch: (toAccountId) =>
    invoke("eta:command", { type: "compute-preview-switch", toAccountId }),
  computeAddAccount: (input) => invoke("eta:command", { type: "compute-add-account", input }),
  computeUpdateAccount: (input) => invoke("eta:command", { type: "compute-update-account", input }),
  computeRemoveAccount: (accountId) =>
    invoke("eta:command", { type: "compute-remove-account", accountId }),
  computeSelectAccount: (accountId) =>
    invoke("eta:command", { type: "compute-select-account", accountId }),
  computeUpdateCostGuard: (accountId, patch) =>
    invoke("eta:command", { type: "compute-update-cost-guard", accountId, patch }),
  computeCheckCostGuard: (accountId) =>
    invoke("eta:command", {
      type: "compute-check-cost-guard",
      ...(accountId ? { accountId } : {}),
    }),
  computeCreateSession: (input) => invoke("eta:command", { type: "compute-create-session", input }),
  computeStartSession: (accountId, sessionName) =>
    invoke("eta:command", { type: "compute-start-session", accountId, sessionName }),
  computeStopSession: (accountId, sessionName) =>
    invoke("eta:command", { type: "compute-stop-session", accountId, sessionName }),
  computeRestartKernel: (accountId, sessionName) =>
    invoke("eta:command", { type: "compute-restart-kernel", accountId, sessionName }),
  computeSessionUrl: (accountId, sessionName) =>
    invoke("eta:command", { type: "compute-session-url", accountId, sessionName }),
  computeInspectHardware: (accountId, sessionName) =>
    invoke("eta:command", { type: "compute-inspect-hardware", accountId, sessionName }),
  computeExec: (input) => invoke("eta:command", { type: "compute-exec", input }),
  computeUploadFile: (input) => invoke("eta:command", { type: "compute-upload-file", input }),
  computeDownloadFile: (input) => invoke("eta:command", { type: "compute-download-file", input }),
  computeStartTunnel: (input) => invoke("eta:command", { type: "compute-start-tunnel", input }),
  computeStopTunnel: (tunnelId) => invoke("eta:command", { type: "compute-stop-tunnel", tunnelId }),
  computeRunPlugin: (input) => invoke("eta:command", { type: "compute-run-plugin", input }),
  computeSaveCustomPlugin: (input) =>
    invoke("eta:command", { type: "compute-save-custom-plugin", input }),
  computeRemoveCustomPlugin: (pluginId) =>
    invoke("eta:command", { type: "compute-remove-custom-plugin", pluginId }),
  subscribePlugins(listener) {
    ipcRenderer.on("eta:plugins-changed", listener);
    return () => ipcRenderer.removeListener("eta:plugins-changed", listener);
  },
  pluginsSnapshot: () => invoke("eta:command", { type: "plugins-snapshot" }),
  pluginsRefresh: () => invoke("eta:command", { type: "plugins-refresh" }),
  pluginsSetEnabled: (pluginId, enabled) =>
    invoke("eta:command", { type: "plugins-set-enabled", pluginId, enabled }),
  pluginsSetupRuntime: (pluginId) =>
    invoke("eta:command", { type: "plugins-setup-runtime", pluginId }),
  pluginsCancelSetup: (pluginId) =>
    invoke("eta:command", { type: "plugins-cancel-setup", pluginId }),
  pluginsUninstall: (pluginId) => invoke("eta:command", { type: "plugins-uninstall", pluginId }),
  pluginsCheckHealth: (pluginId) =>
    invoke("eta:command", { type: "plugins-check-health", pluginId }),
  pluginsOpenFolder: (pluginId) => invoke("eta:command", { type: "plugins-open-folder", pluginId }),
  subscriptionQuota: (providerId, connectionId, refresh = false) =>
    invoke("eta:command", { type: "subscription-quota", providerId, connectionId, refresh }),
  startLogin: (provider, method) =>
    invoke("eta:command", { type: "login-start", provider, method }),
  loginState: (id) => invoke("eta:command", { type: "login-state", id }),
  answerLogin: (id, promptId, value) =>
    invoke("eta:command", { type: "login-answer", id, promptId, value }),
  cancelLogin: (id) => invoke("eta:command", { type: "login-cancel", id }),
  openLoginLink: (id, url) => invoke("eta:command", { type: "login-open", id, url }),
  removeCredential: (provider, method) =>
    invoke("eta:command", { type: "logout", provider, method }),
  saveCustomProvider: (input) => invoke("eta:command", { type: "custom-provider-save", input }),
  deleteCustomProvider: (id) => invoke("eta:command", { type: "custom-provider-delete", id }),
  testCustomProvider: (input) => invoke("eta:command", { type: "custom-provider-test", input }),
  refreshCustomProvider: (id) => invoke("eta:command", { type: "custom-provider-refresh", id }),
  appInfo: () => invoke("eta:update", "app-info"),
  updateState: () => invoke("eta:update", "state"),
  checkForUpdates: () => invoke("eta:update", "check"),
  installUpdate: () => invoke("eta:update", "install"),
  openReleasePage: () => invoke("eta:update", "release-page"),
  subscribeUpdate(listener) {
    const onEvent = (_event: Electron.IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on("eta:update-state", onEvent);
    return () => ipcRenderer.removeListener("eta:update-state", onEvent);
  },
  notifyThread: (request) => invoke("eta:notify", request),
  setActiveThread: (threadId) => ipcRenderer.send("eta:active-thread", threadId),
  subscribeOpenThread(listener) {
    const onEvent = (_event: Electron.IpcRendererEvent, threadId: unknown) => {
      if (typeof threadId === "string" && threadId) listener(threadId);
    };
    ipcRenderer.on("eta:open-thread", onEvent);
    return () => ipcRenderer.removeListener("eta:open-thread", onEvent);
  },
  subscribe(sessionId, listener, path) {
    const subscriptionId = globalThis.crypto.randomUUID();
    let currentSnapshot: SnapshotResponse | undefined;
    let currentRevision = 0;
    const onEvent = (
      _event: Electron.IpcRendererEvent,
      message: { sessionId: string; subscriptionId: string; event: AgentIpcEvent },
    ) => {
      if (message.sessionId !== sessionId || message.subscriptionId !== subscriptionId) return;
      if (message.event.type === "snapshot") {
        currentSnapshot = message.event.value;
        currentRevision = 0;
        listener(message.event);
        return;
      }
      if (message.event.type === "snapshot-delta") {
        const applied = applyIpcSnapshotDelta(
          currentSnapshot,
          currentRevision,
          message.event.value,
        );
        if (!applied) {
          listener({ type: "error", message: "Snapshot delta sequence is out of sync." });
          return;
        }
        currentSnapshot = applied.value;
        currentRevision = applied.revision;
        listener({ type: "snapshot", value: applied.value });
        return;
      }
      listener(message.event);
    };
    ipcRenderer.on("agent:event", onEvent);
    ipcRenderer.send("agent:watch", sessionId, subscriptionId, path);
    return () => {
      currentSnapshot = undefined;
      ipcRenderer.removeListener("agent:event", onEvent);
      ipcRenderer.send("agent:unwatch", subscriptionId);
    };
  },
};

contextBridge.exposeInMainWorld("eta", bridge);
