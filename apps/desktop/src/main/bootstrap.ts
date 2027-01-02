import {
  ComputeManager,
  type AddComputeAccountInput,
  type ComputeCostGuardPolicy,
  type ComputeExecInput,
  type ComputeFileTransferInput,
  type CreateComputeSessionInput,
  type CreateComputeTunnelInput,
  type RunComputePluginInput,
  type SaveCustomPluginInput,
  type UpdateComputeAccountInput,
} from "@eta/compute";
import { ExternalHarnessRegistry } from "@eta/harness";
import {
  listSshRemoteDirectories,
  probeSshTarget,
  scanSshConfigHosts,
  SshConnectManager,
  type SshBinding,
  type SshDiscoverySnapshot,
} from "@eta/ssh";
import { DesktopPluginManager } from "./plugins/index.ts";
import { LocalizedError } from "../shared/i18n/messages.ts";
import type { CreateThreadConfiguration, ForkThreadInput } from "@eta/core/agent/protocol";
import { startMobileGateway } from "./mobile/gateway.ts";
import { mobileRoutes } from "./mobile/routes.ts";
import { DesktopBot, withBot } from "./bot.ts";
import type { SubagentCommand } from "@eta/core/shared/subagents";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve, basename } from "node:path";
import {
  supportsNativeMedia,
  type ImageAttachment,
  type ImageSource,
  type ImageProcessor,
} from "@eta/core/images/types";
import { randomUUID } from "node:crypto";
import { registerBundledOAuthFlows } from "@eta/core/service/models/index";
import { createModels } from "@earendil-works/pi-ai";
import { createSubscriptionQuotaService } from "@eta/core/service/subscription-quota/index";
import { Schema } from "effect";
import { DesktopAuthentication } from "./authentication/index.ts";
import type { LoginMethod } from "../authentication.ts";
import { join } from "node:path";
import { Effect, ManagedRuntime } from "effect";
import { loadProjectEnvironment } from "./environment.ts";
import { readAgentCredentials } from "../agent/agent-credentials.ts";
import { readAgentSettings } from "../agent/agent-settings.ts";
import type { ThinkingLevel } from "@eta/core/agent/protocol";
import type { DesktopLibrary } from "../bridge.ts";
import { CredentialService } from "@eta/core/service/credentials/index";
import { CustomProviderService } from "@eta/core/service/models/custom-store";
import type {
  CustomProviderSaveInput,
  CustomProviderTestInput,
} from "@eta/core/shared/custom-providers";
import { CatalogService } from "@eta/core/service/catalog/index";
import { readJson, writeJson } from "@eta/core/service/json-file";
import { desktopServices } from "./service/layer.ts";
import { ModelCatalogService } from "./service/models/index.ts";
import { ProjectService } from "@eta/core/service/projects/index";
import { DesktopSettingsService } from "./service/settings/index.ts";
import type { DesktopSettings } from "../shared/settings.ts";
import { RunSupervisorService } from "@eta/core/service/runs/index";
import { ScheduleService } from "@eta/core/service/schedules/index";
import type {
  ScheduleWriteInput,
  ScheduleProposeInput,
  ScheduleDecisionInput,
  ScheduleRunInput,
} from "@eta/core/service/schedules/management";
import { ScheduleDispatcherService } from "@eta/core/service/schedules/dispatcher";
import { WorkspaceService } from "@eta/core/service/workspaces/index";
import { startDesktopScheduler } from "./schedules.ts";
import { ThreadService } from "@eta/core/service/threads/index";
import { SkillsService } from "./service/skills/index.ts";
import { scanStorage, storageTargetPath } from "./storage/index.ts";
import { readReviewStats } from "@eta/core/service/runtime/review-log";
import { GitRepositoryService } from "@eta/core/service/git/index";
import { WorkspaceDiffService } from "@eta/core/service/git/diff";
import { FileChangeService } from "@eta/core/service/file-changes/index";
import type {
  WorkspaceChangesInput,
  WorkspaceFileDiffInput,
  FileChangeDiffInput,
} from "@eta/core/shared/diff";
import { GitHubRepositoryService } from "@eta/core/service/git/github";
import type { GitHubQuery } from "@eta/core/shared/github";
import { WorktreeService } from "@eta/core/service/git/worktrees";
import type { CreateWorktreeInput } from "@eta/core/service/git/worktrees";
import { WebSearchService } from "@eta/core/service/websearch/index";
import {
  webSearchCredentialKey,
  type WebSearchKeyedProviderId,
  type WebSearchProviderId,
} from "@eta/core/shared/web-search";
import { makeAppPaths } from "@eta/core/platform/app-paths";
import type { StorageTarget } from "../shared/storage.ts";
import type { DesktopComputer } from "./computer/capability.ts";
import type { CoreEnvironment } from "@eta/core/service/environment";
import type { ComputerPermission, ComputerStatus } from "../shared/computer.ts";
import type { WorkspaceFilePreviewInput } from "../shared/workspace-files.ts";
import type {
  PrepareAttachmentInput,
  WorkspaceFileSearchInput,
  WorkspaceFileSearchResult,
} from "../shared/composer-context.ts";
import { readWorkspaceFilePreview, resolveWorkspaceFilePath } from "./platform/workspace-file.ts";
import { searchWorkspaceFiles as searchLocalWorkspaceFiles } from "./platform/workspace-search.ts";
import { prepareComposerAttachment } from "./platform/attachments.ts";
import type { ResolvedTerminalContext } from "./terminal/registry.ts";

async function createLocalDesktopApplication(
  root: string,
  cwd: string,
  dataRoot: string,
  openExternal: (url: string) => Promise<void> = async () => {
    throw new LocalizedError("errors:bootstrap.theBrowserIsUnavailable");
  },
  processImage?: ImageProcessor,
  revealPath: (path: string) => void = () => {
    throw new LocalizedError("errors:bootstrap.theFileManagerIsUnavailable");
  },
  openDirectory: (path: string) => Promise<void> = async () => {
    throw new LocalizedError("errors:bootstrap.theFileManagerIsUnavailable");
  },
  computer?: DesktopComputer,
  browser?: CoreEnvironment["browser"],
) {
  registerBundledOAuthFlows();
  await loadProjectEnvironment(root);
  const compute = new ComputeManager({ dataRoot });
  const sshConnect = new SshConnectManager();
  const plugins = new DesktopPluginManager({ root, dataRoot });
  const harnesses = new ExternalHarnessRegistry({
    dataRoot,
    piExtensionPaths: () => plugins.enabledPiExtensionPaths(),
  });
  // 创建并持有 desktop 后台服务的 Effect 运行时
  const runtime = ManagedRuntime.make(
    // undefined 为使用 默认的 layer 服务
    desktopServices(
      dataRoot,
      undefined,
      processImage,
      undefined,
      computer,
      { manager: compute },
      harnesses,
      {
        extensions: () => plugins.activeExtensions(),
        subscribe: (listener) => plugins.subscribe(listener),
      },
      browser,
    ),
  );
  try {
    const projects = await runtime.runPromise(ProjectService);
    const threads = await runtime.runPromise(ThreadService);
    const settings = await runtime.runPromise(DesktopSettingsService);
    const credentials = await runtime.runPromise(CredentialService);
    const customProviders = await runtime.runPromise(CustomProviderService);
    const models = await runtime.runPromise(ModelCatalogService);
    const git = await runtime.runPromise(GitRepositoryService);
    const workspaceDiff = await runtime.runPromise(WorkspaceDiffService);
    const fileChanges = await runtime.runPromise(FileChangeService);
    const github = await runtime.runPromise(GitHubRepositoryService);
    const worktrees = await runtime.runPromise(WorktreeService);
    const catalog = await runtime.runPromise(CatalogService);
    const skills = await runtime.runPromise(SkillsService);
    const webSearch = await runtime.runPromise(WebSearchService);
    const installationPath = join(dataRoot, "installation.json");
    const installation = await readJson(installationPath);
    const deviceId =
      installation === undefined
        ? randomUUID()
        : Schema.decodeUnknownSync(Schema.Struct({ id: Schema.NonEmptyString }))(installation).id;
    if (installation === undefined) await writeJson(installationPath, { id: deviceId });
    // Explicit login records a new connection; runtime token refresh keeps its identity.
    const loginModels = createModels({ credentials: credentials.loginStore });
    for (const provider of models.models.getProviders()) loginModels.setProvider(provider);
    const authentication = new DesktopAuthentication(
      models.models,
      credentials.store,
      openExternal,
      deviceId,
      loginModels,
    );
    const quotas = createSubscriptionQuotaService({
      models: models.models,
      credentials: credentials.store,
      connections: () => runtime.runPromise(credentials.accountConnections),
      isCurrent: (providerId, connectionId) =>
        credentials.isAccountConnection(providerId, connectionId),
      externalQuotas: {
        list: () => harnesses.quotaConnections(),
        isCurrent: (providerId, connectionId) =>
          harnesses.isQuotaConnection(providerId, connectionId),
        query: (providerId, signal) => harnesses.readQuota(providerId, signal),
      },
    });
    const stopQuotaInvalidation = credentials.subscribe(quotas.invalidate);
    if ((await readJson(join(dataRoot, "credentials.json"))) === undefined)
      await runtime.runPromise(credentials.importOnce(await readAgentCredentials()));
    if ((await readJson(join(dataRoot, "settings.json"))) === undefined) {
      const legacy = await readAgentSettings();
      await runtime.runPromise(
        settings.update({ ...legacy, defaultThinkingLevel: legacy.defaultThinkingLevel ?? "off" }),
      );
    }
    if (!(await runtime.runPromise(projects.list())).length)
      await runtime.runPromise(projects.register({ rootPath: cwd }));
    const cwdDefault = cwd;
    const run = <A, E>(effect: Effect.Effect<A, E>) => runtime.runPromise(effect);
    const workspaces = await runtime.runPromise(WorkspaceService);
    const schedules = await runtime.runPromise(ScheduleService);
    const runs = await runtime.runPromise(RunSupervisorService);
    const stopScheduler = await startDesktopScheduler({
      threads,
      workspaces,
      dispatcher: await runtime.runPromise(ScheduleDispatcherService),
      runs,
      run,
    });
    const gateway = await startMobileGateway({
      dataRoot,
      hostId: deviceId,
      route: mobileRoutes({
        run,
        threads,
        catalog,
        credentials,
        customProviders,
        settings,
        models,
        runs,
      }),
    });
    const workspaceCwdFor = async (workspaceId?: string) =>
      workspaceId ? (await run(workspaces.get(workspaceId))).cwd : undefined;
    let closing: Promise<void> | undefined;
    const sshSnapshot = async (configPath?: string): Promise<SshDiscoverySnapshot> => {
      const current = await run(settings.read);
      const effectivePath = configPath ?? current.sshConfigPath ?? undefined;
      return scanSshConfigHosts(effectivePath ? { configPath: effectivePath } : undefined);
    };
    const selectThread = async (action: ReturnType<typeof threads.open>) => {
      const opened = await run(action);
      await run(settings.update({ activeThreadId: opened.id }));
      return opened;
    };
    return {
      mobile: gateway.command,
      scheduleSnapshot: () => run(schedules.snapshot),
      writeSchedule: (input: ScheduleWriteInput) =>
        run(schedules.write(input, threads.stop(input.threadId))),
      proposeSchedule: (input: ScheduleProposeInput) => run(schedules.propose(input)),
      decideSchedule: (input: ScheduleDecisionInput, approved: boolean) =>
        run(schedules.decide(input, approved)),
      runSchedule: (input: ScheduleRunInput) =>
        run(
          schedules.runNow(
            input,
            Effect.gen(function* () {
              const recovery = yield* threads.recovery(input.threadId);
              if (!recovery.required && !recovery.blockedTasks.length) return false;
              yield* threads.stop(input.threadId);
              return true;
            }),
          ),
        ),
      scheduleRuns: (scheduleId: string) => run(schedules.runs(scheduleId)),
      scheduleRequest: (_threadId: string, requestId: string) => run(schedules.request(requestId)),
      subscribeSchedules: (listener: () => void) => schedules.subscribe(listener),
      subscribeCompute: (listener: () => void) => compute.subscribe(listener),
      computeSnapshot: () => compute.snapshot(),
      computeRefresh: (accountId?: string) => compute.refresh(accountId),
      computePreviewSwitch: (toAccountId: string) => compute.previewAccountSwitch(toAccountId),
      computeAddAccount: (input: AddComputeAccountInput) => compute.addAccount(input),
      computeUpdateAccount: (input: UpdateComputeAccountInput) => compute.updateAccount(input),
      computeRemoveAccount: (accountId: string) => compute.removeAccount(accountId),
      computeSelectAccount: (accountId: string) => compute.selectAccount(accountId),
      computeUpdateCostGuard: (accountId: string, patch: Partial<ComputeCostGuardPolicy>) =>
        compute.updateCostGuard(accountId, patch),
      computeCheckCostGuard: (accountId?: string) => compute.checkCostGuard(accountId),
      computeCreateSession: (input: CreateComputeSessionInput) => compute.createSession(input),
      computeStartSession: (accountId: string, sessionName: string) =>
        compute.startSession(accountId, sessionName),
      computeStopSession: (accountId: string, sessionName: string) =>
        compute.stopSession(accountId, sessionName),
      computeRestartKernel: (accountId: string, sessionName: string) =>
        compute.restartKernel(accountId, sessionName),
      computeSessionUrl: (accountId: string, sessionName: string) =>
        compute.getSessionUrl(accountId, sessionName),
      computeInspectHardware: (accountId: string, sessionName: string) =>
        compute.inspectSessionHardware(accountId, sessionName),
      computeExec: (input: ComputeExecInput) => compute.execCode(input),
      computeUploadFile: (input: ComputeFileTransferInput) => compute.uploadFile(input),
      computeDownloadFile: (input: ComputeFileTransferInput) => compute.downloadFile(input),
      computeStartTunnel: (input: CreateComputeTunnelInput) => compute.startTunnel(input),
      computeStopTunnel: (tunnelId: string) => compute.stopTunnel(tunnelId),
      computeRunPlugin: (input: RunComputePluginInput) => compute.runPlugin(input),
      computeSaveCustomPlugin: (input: SaveCustomPluginInput) => compute.saveCustomPlugin(input),
      computeRemoveCustomPlugin: (pluginId: string) => compute.removeCustomPlugin(pluginId),
      sshSnapshot,
      sshProbe: (binding: SshBinding) => probeSshTarget(binding),
      sshConnectStart: (binding: SshBinding) => sshConnect.start(binding),
      sshConnectState: (id: string) => sshConnect.read(id) ?? null,
      sshConnectAnswer: (id: string, promptId: string, value: string) =>
        sshConnect.answer(id, promptId, value),
      sshConnectCancel: (id: string) => sshConnect.cancel(id) ?? null,
      sshListDirs: (binding: SshBinding, path?: string) => listSshRemoteDirectories(binding, path),
      subscribePlugins: (listener: () => void) => plugins.subscribe(listener),
      pluginsSnapshot: () => plugins.snapshot(),
      pluginsRefresh: () => plugins.refresh(),
      pluginsSetEnabled: (pluginId: string, enabled: boolean) =>
        plugins.setEnabled(pluginId, enabled),
      pluginsSetupRuntime: (pluginId: string) => plugins.setupRuntime(pluginId),
      pluginsCancelSetup: async (pluginId: string) => plugins.cancelSetup(pluginId),
      pluginsUninstall: (pluginId: string) => plugins.uninstall(pluginId),
      pluginsCheckHealth: (pluginId: string) => plugins.checkHealth(pluginId),
      pluginsOpenFolder: async (pluginId: string) => {
        revealPath(plugins.pluginDirectory(pluginId));
      },
      subagent: (id: string, command: SubagentCommand, requestId: string) =>
        run(threads.subagent(id, command, requestId)),
      skills: (cwd?: string) => run(skills.catalog(cwd)),
      openSkillsDirectory: async (path: string, cwd?: string) =>
        openDirectory(await run(skills.prepareDirectory(path, cwd))),
      unloadSkill: (id: string, name: string) => run(threads.unloadSkill(id, name)),
      subscribeLibrary: (listener: (reason?: "credentials") => void) => {
        const catalogOff = catalog.subscribe(listener);
        const runsOff = runs.subscribe(listener);
        const credentialsOff = credentials.subscribe(() => listener("credentials"));
        const customProvidersOff = customProviders.subscribe(() => listener("credentials"));
        return () => {
          catalogOff();
          runsOff();
          credentialsOff();
          customProvidersOff();
        };
      },
      storage: async () => scanStorage(dataRoot, await run(catalog.read)),
      agentCommands: (provider: string) => harnesses.commands(provider),
      reviewStats: () => readReviewStats(makeAppPaths(dataRoot).reviewLogPath),
      workspaceChanges: (input: WorkspaceChangesInput) =>
        run(workspaceDiff.workspaceChanges(input)),
      workspaceFileDiff: (input: WorkspaceFileDiffInput) =>
        run(workspaceDiff.workspaceFileDiff(input)),
      fileChangeDiff: (input: FileChangeDiffInput) => run(fileChanges.fileChangeDiff(input)),
      gitRepository: (workspaceId: string) => run(git.repository(workspaceId)),
      githubIdentity: (_projectId: string) => run(github.identity()),
      githubQuery: (input: GitHubQuery) => run(github.query(input)),
      gitBranches: (workspaceId: string) => run(git.branches(workspaceId)),
      selectGitHubRemote: (projectId: string, remoteName: string | null, requestId?: string) =>
        run(git.selectGitHubRemote(projectId, remoteName, requestId)),
      listWorktrees: (projectId: string) => run(worktrees.list(projectId)),
      reconcileWorktrees: (projectId: string) => run(worktrees.reconcile(projectId)),
      createWorktree: (input: CreateWorktreeInput) => run(worktrees.create(input)),
      removeWorktree: (workspaceId: string, requestId: string) =>
        run(worktrees.remove(workspaceId, requestId)),
      revealStorage: async (target: StorageTarget) =>
        revealPath(await storageTargetPath(dataRoot, target)),
      prepareImage: async (
        source: ImageSource,
        cwd?: string,
        provider?: string,
        modelId?: string,
      ) => {
        if (!processImage)
          throw new LocalizedError("errors:bootstrap.imageProcessingIsUnavailable");
        let bytes: Uint8Array;
        let name: string;
        if ("path" in source) {
          const path = resolve(
            cwd ?? cwdDefault,
            source.path.startsWith("~/")
              ? join(process.env.HOME ?? "", source.path.slice(2))
              : source.path,
          );
          if ((await stat(path)).size > 32 * 1024 * 1024)
            throw new LocalizedError("errors:bootstrap.theImageFileExceeds32Mib");
          bytes = await readFile(path);
          name = basename(path);
        } else {
          bytes = Buffer.from(source.data, "base64");
          name = source.name;
        }
        if (bytes.length > 32 * 1024 * 1024)
          throw new LocalizedError("errors:bootstrap.theImageFileExceeds32Mib");
        const model = provider && modelId ? models.models.getModel(provider, modelId) : undefined;
        const preserveNativeMedia = supportsNativeMedia(provider);
        return processImage(bytes, name, {
          ...model?.inputLimits?.images?.resize,
          ...(preserveNativeMedia ? { preserveNativeMedia: true } : {}),
        });
      },
      library: async (): Promise<DesktopLibrary> => {
        const state = await run(catalog.read);
        const active = runs.runningSessionIds();
        const availableModels = await run(models.list);
        const custom = await run(customProviders.list);
        return {
          ...state,
          runningThreadIds: state.threads
            .filter((thread) => active.has(thread.sessionRef.metadata.id))
            .map((thread) => thread.id),
          settings: await run(settings.read),
          models: availableModels,
          credentials: await run(credentials.list),
          providers: [
            ...authentication.providers(),
            ...custom.map((provider) => ({
              id: provider.id,
              name: provider.name,
              methods: [] as LoginMethod[],
            })),
          ],
          customProviders: custom,
          quotaConnections: await quotas.list(),
        };
      },
      runningSessionCount: () => runs.runningSessionIds().size,
      registerProject: (rootPath: string, name?: string) =>
        run(projects.register({ rootPath, ...(name === undefined ? {} : { name }) })),
      createThread: (
        workspaceId: string | null,
        requestId?: string,
        configuration?: CreateThreadConfiguration,
      ) => selectThread(threads.create(workspaceId, requestId, configuration)),
      forkThread: (input: ForkThreadInput) => selectThread(threads.fork(input)),
      openThread: (id: string) => selectThread(threads.open(id)),
      operation: (id: string, operationId: string) => run(threads.operation(id, operationId)),
      threadFile: async (id: string) => {
        const thread = await run(threads.get(id));
        return join(
          await storageTargetPath(dataRoot, { kind: "session", id: thread.sessionRef.metadata.id }),
          "main.jsonl",
        );
      },
      readWorkspaceFile: async (input: WorkspaceFilePreviewInput) =>
        readWorkspaceFilePreview(input.path, await workspaceCwdFor(input.workspaceId)),
      searchWorkspaceFiles: async (
        input: WorkspaceFileSearchInput,
      ): Promise<WorkspaceFileSearchResult> => {
        let targetCwd: string | undefined;
        if (input.threadId) {
          let thread;
          try {
            thread = await run(threads.get(input.threadId));
          } catch {
            return { status: "unavailable", reason: "missing" };
          }
          if (thread.ssh) {
            return { status: "unavailable", reason: "ssh-unsupported" };
          }
          try {
            targetCwd = (await run(workspaces.get(thread.workspaceId))).cwd;
          } catch {
            return { status: "unavailable", reason: "missing" };
          }
        } else if (input.workspaceId) {
          try {
            targetCwd = (await run(workspaces.get(input.workspaceId))).cwd;
          } catch {
            return { status: "unavailable", reason: "missing" };
          }
        }
        if (!targetCwd) {
          return { status: "unavailable", reason: "missing" };
        }
        return searchLocalWorkspaceFiles(targetCwd, input.query, {
          limit: input.limit,
          includeDirs: input.includeDirs,
        });
      },
      prepareAttachment: async (input: PrepareAttachmentInput) => {
        const workspaceCwd = input.workspaceId
          ? await workspaceCwdFor(input.workspaceId).catch(() => input.cwd)
          : input.cwd;
        const model =
          input.provider && input.modelId
            ? models.models.getModel(input.provider, input.modelId)
            : undefined;
        return prepareComposerAttachment({
          ...input,
          workspaceCwd,
          processImage,
          imageResize: model?.inputLimits?.images?.resize,
          preserveNativeMedia: supportsNativeMedia(input.provider),
        });
      },
      resolveWorkspaceFilePath: async (path: string, workspaceId?: string) =>
        resolveWorkspaceFilePath(path, await workspaceCwdFor(workspaceId)),
      resolveTerminalContext: async (input: {
        threadId?: string;
        workspaceId?: string;
      }): Promise<ResolvedTerminalContext> => {
        if (input.threadId) {
          const thread = await run(threads.get(input.threadId));
          if (thread.ssh) {
            return { kind: "ssh", binding: thread.ssh };
          }
          const workspace = await run(workspaces.get(thread.workspaceId));
          return { kind: "local", cwd: workspace.cwd };
        }
        if (input.workspaceId) {
          const workspace = await run(workspaces.get(input.workspaceId));
          return { kind: "local", cwd: workspace.cwd };
        }
        return { kind: "local", cwd: homedir() };
      },
      moveThread: (id: string, projectId: string | null) => run(threads.move(id, projectId)),
      deleteThread: (id: string) => run(threads.remove(id)),
      renameThread: (id: string, title: string) => run(threads.rename(id, title)),
      archiveThread: (id: string, archived: boolean) => run(threads.archive(id, archived)),
      configureThread: (id: string, provider: string, modelId: string, level: ThinkingLevel) =>
        selectThread(threads.configure(id, provider, modelId, level)),
      configureSandbox: (id: string, mode: import("@eta/core/shared/sandbox").SandboxMode) =>
        selectThread(threads.configureSandbox(id, mode)),
      decideApproval: (id: string, requestId: string, approved: boolean, reuse?: "call" | "run") =>
        selectThread(threads.decideApproval(id, requestId, approved, reuse)),
      answerQuestion: (
        id: string,
        requestId: string,
        answers: readonly import("@eta/core/shared/questions").UserAnswer[] | null,
      ) => selectThread(threads.answerQuestion(id, requestId, answers)),
      submit: (
        id: string,
        prompt: string,
        requestId?: string,
        images?: readonly ImageAttachment[],
        whenBusy?: import("@eta/core/agent/protocol").InputMode,
      ) => run(threads.submit(id, prompt, requestId, images, whenBusy)),
      withdrawInput: (id: string, operationId: string) =>
        run(threads.withdrawInput(id, operationId)),
      stop: (id: string) => run(threads.stop(id)),
      resume: (id: string) => run(threads.resume(id)),
      compact: (id: string) => run(threads.compact(id)),
      subscribeSettings: (listener: (settings: DesktopSettings) => void) =>
        settings.subscribe(listener),
      updateSettings: (patch: Partial<DesktopSettings>) => run(settings.update(patch)),
      webSearchStatus: () => webSearch.status(),
      setWebSearchKey: async (providerId: WebSearchKeyedProviderId, apiKey: string) => {
        await run(credentials.setApiKey(webSearchCredentialKey(providerId), apiKey));
        webSearch.invalidateCache();
        return webSearch.status();
      },
      removeWebSearchKey: async (providerId: WebSearchKeyedProviderId) => {
        await run(credentials.remove(webSearchCredentialKey(providerId)));
        webSearch.invalidateCache();
        return webSearch.status();
      },
      testWebSearch: (providerId: WebSearchProviderId) => webSearch.testProvider(providerId),
      computerStatus: async (): Promise<ComputerStatus> =>
        computer?.status() ?? { status: "unsupported" },
      openComputerPermissions: async (permission: ComputerPermission) => {
        if (!computer) throw new Error("当前平台不支持桌面控制");
        await computer.openPermissions(permission);
      },
      subscriptionQuota: (providerId: string, connectionId: string, refresh = false) =>
        closing ? Promise.resolve(null) : quotas.query(providerId, connectionId, refresh),
      exportBotCredentials: () => run(credentials.export),
      startLogin: (provider: string, method: LoginMethod) => authentication.start(provider, method),
      loginState: (id: string) => authentication.read(id),
      answerLogin: (id: string, promptId: string, value: string) =>
        authentication.answer(id, promptId, value),
      cancelLogin: (id: string) => authentication.cancel(id),
      openLoginLink: (id: string, url: string) => authentication.openLink(id, url),
      removeCredential: (provider: string, method: LoginMethod) =>
        authentication.remove(provider, method),
      saveCustomProvider: (input: CustomProviderSaveInput) => run(customProviders.save(input)),
      deleteCustomProvider: (id: string) => run(customProviders.remove(id)),
      testCustomProvider: (input: CustomProviderTestInput) => run(customProviders.test(input)),
      refreshCustomProvider: (id: string) => run(customProviders.refresh(id)),
      subscribe: (
        id: string,
        onSnapshot: Parameters<ThreadService["Service"]["subscribe"]>[1],
        onError: (message: string) => void,
        path?: string,
      ) => run(threads.subscribe(id, onSnapshot, onError, path)),
      close: () =>
        (closing ??= (async () => {
          await gateway.close();
          await plugins.dispose();
          await sshConnect.dispose();
          compute.dispose();
          stopQuotaInvalidation();
          quotas.close();
          try {
            await stopScheduler();
          } finally {
            try {
              await authentication.close();
            } finally {
              try {
                await runtime.dispose();
              } finally {
                await harnesses.dispose();
              }
            }
          }
        })()),
    };
  } catch (error) {
    await plugins.dispose();
    await sshConnect.dispose();
    compute.dispose();
    try {
      await runtime.dispose();
    } finally {
      await harnesses.dispose();
    }
    throw error;
  }
}

export type LocalDesktopApplication = Awaited<ReturnType<typeof createLocalDesktopApplication>>;

/**
 * desktop 服务和 bot 服务的 组合初始化入口
 * @param args
 * @returns
 */
export async function createDesktopApplication(
  // 获取该函数类型并推导形参为元组类型并做单一完全展开，单一唯一起源原则
  ...args: Parameters<typeof createLocalDesktopApplication>
) {
  const local = await createLocalDesktopApplication(...args);
  const bot = new DesktopBot(args[2]);
  try {
    await bot.initialize();
    return withBot(local, bot);
  } catch (error) {
    bot.close();
    await local.close();
    throw error;
  }
}

export type DesktopApplication = Awaited<ReturnType<typeof createDesktopApplication>>;
