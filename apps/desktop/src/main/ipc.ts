import { UserAnswersSchema } from "@eta/core/shared/questions";
import { ComputeError } from "@eta/compute";
import {
  ComputeCommandSchemas,
  dispatchComputeCommand,
  isComputeCommand,
} from "./compute-schema.ts";
import { BotConnectionSchema } from "./bot-schema.ts";
import { BotRequestError } from "../shared/bot-request-error.ts";
import { SubagentCommandSchema, SubagentSettingsSchema } from "@eta/core/shared/subagent-schema";
import { builtinToolNames } from "@eta/core/tools";
import {
  WebSearchKeyedProviderIdSchema,
  WebSearchProviderIdSchema,
} from "@eta/core/shared/web-search";
import {
  CustomProviderSaveInputSchema,
  CustomProviderTestInputSchema,
} from "@eta/core/shared/custom-providers";
import { agentThinkingVariants, seasonalThemes, themePreferences } from "../appearance.ts";
import { Schema } from "effect";
import type { DesktopApplication } from "./bootstrap.ts";
import type { CommandReply } from "../bridge.ts";
import { CoreError } from "@eta/core/service/errors";
import { ProjectError } from "@eta/core/service/projects/index";
import { CatalogStorageError } from "@eta/core/service/catalog/json-store";
import { CatalogValidationError } from "@eta/core/service/catalog/schema";
import { RuntimeSettingsSchema, TitleModelSchema } from "@eta/core/shared/runtime-settings";
import { SandboxModeSchema } from "@eta/core/shared/sandbox";
import { SshBindingSchema } from "@eta/core/shared/ssh";
import { SettingsSchema } from "../shared/settings-schema.ts";
import { LocalizedError } from "../shared/i18n/messages.ts";

import {
  ScheduleWriteInputSchema,
  ScheduleProposeInputSchema,
  ScheduleDecisionInputSchema,
  ScheduleRunInputSchema,
} from "@eta/core/service/schedules/management";

const Id = Schema.NonEmptyString;
const Method = Schema.Literals(["oauth", "api_key"]);
const DiffScope = Schema.Literals(["all", "staged", "unstaged"]);
const Command = Schema.Union([
  Schema.Struct({ type: Schema.Literal("schedule-snapshot") }),
  Schema.Struct({ type: Schema.Literal("plugins-snapshot") }),
  Schema.Struct({ type: Schema.Literal("plugins-refresh") }),
  Schema.Struct({
    type: Schema.Literal("plugins-set-enabled"),
    pluginId: Id,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("plugins-setup-runtime"), pluginId: Id }),
  Schema.Struct({ type: Schema.Literal("plugins-cancel-setup"), pluginId: Id }),
  Schema.Struct({ type: Schema.Literal("plugins-uninstall"), pluginId: Id }),
  Schema.Struct({ type: Schema.Literal("plugins-check-health"), pluginId: Id }),
  Schema.Struct({ type: Schema.Literal("plugins-open-folder"), pluginId: Id }),
  ...ComputeCommandSchemas,
  Schema.Struct({ type: Schema.Literal("schedule-write"), input: ScheduleWriteInputSchema }),
  Schema.Struct({ type: Schema.Literal("schedule-propose"), input: ScheduleProposeInputSchema }),
  Schema.Struct({
    type: Schema.Literal("schedule-decide"),
    input: ScheduleDecisionInputSchema,
    approved: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("schedule-run"), input: ScheduleRunInputSchema }),
  Schema.Struct({ type: Schema.Literal("schedule-runs"), scheduleId: Id }),
  Schema.Struct({ type: Schema.Literal("schedule-request"), threadId: Id, requestId: Id }),
  Schema.Struct({ type: Schema.Literal("bot-import-credentials") }),
  Schema.Struct({ type: Schema.Literal("bot-remove-credential"), providerId: Id }),
  Schema.Struct({ type: Schema.Literal("bot-connect"), connection: BotConnectionSchema }),
  Schema.Struct({ type: Schema.Literal("bot-disconnect") }),
  Schema.Struct({
    type: Schema.Literal("mobile"),
    command: Schema.Union([
      Schema.Struct({ action: Schema.Literals(["status", "pair"]) }),
      Schema.Struct({ action: Schema.Literal("enable"), address: Id }),
      Schema.Struct({ action: Schema.Literal("disable"), address: Schema.optionalKey(Id) }),
      Schema.Struct({ action: Schema.Literals(["revoke", "cancel-pair"]), id: Id }),
    ]),
  }),
  Schema.Struct({ type: Schema.Literal("bot-reconnect") }),
  Schema.Struct({
    type: Schema.Literal("subagent"),
    id: Id,
    requestId: Id,
    command: SubagentCommandSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("skills"),
    cwd: Schema.optional(Id),
    workspaceId: Schema.optional(Id),
  }),
  Schema.Struct({
    type: Schema.Literal("open-skills-directory"),
    path: Id,
    cwd: Schema.optional(Id),
  }),
  Schema.Struct({ type: Schema.Literal("unload-skill"), id: Id, name: Id }),
  Schema.Struct({ type: Schema.Literal("storage") }),
  Schema.Struct({
    type: Schema.Literal("reveal-storage"),
    target: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("sessions") }),
      Schema.Struct({ kind: Schema.Literals(["configuration", "session"]), id: Id }),
    ]),
  }),
  Schema.Struct({
    type: Schema.Literal("ssh-snapshot"),
    configPath: Schema.optionalKey(Id),
  }),
  Schema.Struct({
    type: Schema.Literal("ssh-probe"),
    binding: SshBindingSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("ssh-connect-start"),
    binding: SshBindingSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("ssh-connect-state"),
    id: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("ssh-connect-answer"),
    id: Id,
    promptId: Id,
    value: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("ssh-connect-cancel"),
    id: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("ssh-list-dirs"),
    binding: SshBindingSchema,
    path: Schema.optionalKey(Id),
  }),
  Schema.Struct({ type: Schema.Literal("library") }),
  Schema.Struct({ type: Schema.Literal("create-cloud-project"), name: Id, requestId: Id }),
  Schema.Struct({ type: Schema.Literal("register-project"), rootPath: Id, name: Id }),
  Schema.Struct({
    type: Schema.Literal("create"),
    workspaceId: Schema.NullOr(Id),
    requestId: Id,
    environment: Schema.optionalKey(Schema.Literals(["local", "cloud", "ssh"])),
    configuration: Schema.optional(
      Schema.Struct({
        provider: Id,
        modelId: Id,
        sandboxMode: Schema.optionalKey(SandboxModeSchema),
        ssh: Schema.optionalKey(SshBindingSchema),
        thinkingLevel: Schema.Literals(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("fork-thread"),
    input: Schema.Struct({
      threadId: Id,
      atEntryId: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
      workspaceId: Schema.optionalKey(Id),
      requestId: Schema.optionalKey(Id),
    }),
  }),
  Schema.Struct({ type: Schema.Literal("open"), id: Id }),
  Schema.Struct({ type: Schema.Literal("operation"), id: Id, operationId: Id }),
  Schema.Struct({ type: Schema.Literal("withdraw-input"), id: Id, operationId: Id }),
  Schema.Struct({ type: Schema.Literal("configure-sandbox"), id: Id, mode: SandboxModeSchema }),
  Schema.Struct({
    type: Schema.Literal("decide-approval"),
    id: Id,
    requestId: Id,
    approved: Schema.Boolean,
    reuse: Schema.optionalKey(Schema.Literals(["call", "run"])),
  }),
  Schema.Struct({
    type: Schema.Literal("answer-question"),
    id: Id,
    requestId: Id,
    answers: Schema.NullOr(UserAnswersSchema),
  }),
  Schema.Struct({ type: Schema.Literal("agent-commands"), provider: Id }),
  Schema.Struct({ type: Schema.Literal("review-stats") }),
  Schema.Struct({ type: Schema.Literal("computer-status") }),
  Schema.Struct({
    type: Schema.Literal("computer-permission"),
    permission: Schema.Literals(["screen", "accessibility"]),
  }),
  Schema.Struct({ type: Schema.Literal("github-identity"), projectId: Id }),
  Schema.Struct({
    type: Schema.Literal("github-query"),
    input: Schema.Struct({
      projectId: Id,
      kind: Schema.Literals(["pulls", "issues"]),
      state: Schema.Literals(["open", "closed", "all"]),
      cursor: Schema.optionalKey(Id),
      refresh: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  Schema.Struct({ type: Schema.Literal("git-repository"), workspaceId: Id }),
  Schema.Struct({ type: Schema.Literal("git-branches"), workspaceId: Id }),
  Schema.Struct({
    type: Schema.Literal("workspace-changes"),
    input: Schema.Struct({ workspaceId: Id, scope: DiffScope }),
  }),
  Schema.Struct({
    type: Schema.Literal("workspace-file-diff"),
    input: Schema.Struct({ workspaceId: Id, scope: DiffScope, entryId: Id, expectedRevision: Id }),
  }),
  Schema.Struct({
    type: Schema.Literal("file-change-diff"),
    input: Schema.Struct({ threadId: Id, changeId: Id }),
  }),
  Schema.Struct({
    type: Schema.Literal("read-workspace-file"),
    input: Schema.Struct({ workspaceId: Schema.optional(Id), path: Id }),
  }),
  Schema.Struct({
    type: Schema.Literal("search-workspace-files"),
    input: Schema.Struct({
      workspaceId: Schema.optional(Id),
      threadId: Schema.optional(Id),
      query: Schema.String,
      limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
      includeDirs: Schema.optional(Schema.Boolean),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("prepare-attachment"),
    input: Schema.Struct({
      source: Schema.Union([
        Schema.Struct({ path: Id }),
        Schema.Struct({
          data: Schema.String,
          name: Id,
          mimeType: Schema.optional(Schema.String),
        }),
      ]),
      workspaceId: Schema.optional(Id),
      cwd: Schema.optional(Id),
      provider: Schema.optional(Id),
      modelId: Schema.optional(Id),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("select-github-remote"),
    projectId: Id,
    remoteName: Schema.NullOr(Id),
    requestId: Schema.optionalKey(Id),
  }),
  Schema.Struct({ type: Schema.Literal("list-worktrees"), projectId: Id }),
  Schema.Struct({ type: Schema.Literal("reconcile-worktrees"), projectId: Id }),
  Schema.Struct({
    type: Schema.Literal("create-worktree"),
    input: Schema.Struct({
      projectId: Id,
      baseWorkspaceId: Id,
      branch: Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("new"),
          name: Id,
          baseRef: Schema.optionalKey(Id),
        }),
        Schema.Struct({ kind: Schema.Literal("existing"), name: Id }),
      ]),
      requestId: Id,
      continuesWorkspaceId: Schema.optionalKey(Id),
    }),
  }),
  Schema.Struct({ type: Schema.Literal("remove-worktree"), workspaceId: Id, requestId: Id }),
  Schema.Struct({ type: Schema.Literal("move-thread"), id: Id, projectId: Schema.NullOr(Id) }),
  Schema.Struct({ type: Schema.Literal("delete-thread"), id: Id }),
  Schema.Struct({ type: Schema.Literal("rename"), id: Id, title: Id }),
  Schema.Struct({ type: Schema.Literal("archive"), id: Id, archived: Schema.Boolean }),
  Schema.Struct({
    type: Schema.Literal("submit"),
    whenBusy: Schema.optionalKey(Schema.Literals(["reject", "steer", "followUp"])),
    id: Id,
    prompt: Schema.String,
    requestId: Id,
    images: Schema.optional(
      Schema.Array(
        Schema.Struct({
          type: Schema.Literal("image"),
          data: Id,
          mimeType: Id,
          name: Schema.optional(Id),
          note: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("prepare-image"),
    source: Schema.Union([Schema.Struct({ path: Id }), Schema.Struct({ data: Id, name: Id })]),
    cwd: Schema.optional(Id),
    provider: Schema.optional(Id),
    modelId: Schema.optional(Id),
  }),
  Schema.Struct({ type: Schema.Literal("stop"), id: Id }),
  Schema.Struct({ type: Schema.Literal("resume"), id: Id }),
  Schema.Struct({ type: Schema.Literal("compact"), id: Id }),
  Schema.Struct({
    type: Schema.Literal("configure"),
    id: Id,
    provider: Id,
    modelId: Id,
    sandboxMode: Schema.optionalKey(SandboxModeSchema),
    thinkingLevel: Schema.Literals(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
  }),
  Schema.Struct({
    type: Schema.Literal("settings"),
    patch: Schema.Struct({
      locale: SettingsSchema.fields.locale,
      defaultSandboxMode: Schema.optionalKey(SandboxModeSchema),
      subagents: Schema.optionalKey(SubagentSettingsSchema),
      defaultProvider: Schema.optionalKey(Id),
      defaultModel: Schema.optionalKey(Id),
      titleModel: Schema.optionalKey(TitleModelSchema),
      approvalReviewer: RuntimeSettingsSchema.fields.approvalReviewer,
      agentMode: RuntimeSettingsSchema.fields.agentMode,
      defaultThinkingLevel: Schema.optionalKey(
        Schema.Literals(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
      ),
      activeThreadId: Schema.optionalKey(Id),
      disabledTools: Schema.optionalKey(Schema.Array(Schema.Literals(builtinToolNames))),
      webSearch: RuntimeSettingsSchema.fields.webSearch,
      skillsEnabled: Schema.optionalKey(Schema.Boolean),
      skillDirectories: Schema.optionalKey(Schema.Array(Id)),
      disabledSkills: Schema.optionalKey(Schema.Array(Id)),
      blockImages: Schema.optionalKey(Schema.Boolean),
      computerUse: RuntimeSettingsSchema.fields.computerUse,
      theme: Schema.optionalKey(Schema.Literals(themePreferences)),
      agentThinkingVariant: Schema.optionalKey(Schema.Literals(agentThinkingVariants)),
      seasonalTheme: Schema.optionalKey(Schema.Literals(seasonalThemes)),
      backgroundOnClose: Schema.optionalKey(Schema.Boolean),
      autoCheckUpdates: Schema.optionalKey(Schema.Boolean),
      desktopNotifications: Schema.optionalKey(Schema.Boolean),
      desktopNotificationSound: Schema.optionalKey(Schema.Boolean),
      confirmQuitWhileRunning: Schema.optionalKey(Schema.Boolean),
      sshConfigPath: Schema.optionalKey(Schema.NullOr(Id)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("subscription-quota"),
    providerId: Id,
    connectionId: Id,
    refresh: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ type: Schema.Literal("login-start"), provider: Id, method: Method }),
  Schema.Struct({ type: Schema.Literal("login-state"), id: Id }),
  Schema.Struct({
    type: Schema.Literal("login-answer"),
    id: Id,
    promptId: Id,
    value: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("login-cancel"), id: Id }),
  Schema.Struct({ type: Schema.Literal("login-open"), id: Id, url: Id }),
  Schema.Struct({ type: Schema.Literal("logout"), provider: Id, method: Method }),
  Schema.Struct({
    type: Schema.Literal("custom-provider-save"),
    input: CustomProviderSaveInputSchema,
  }),
  Schema.Struct({ type: Schema.Literal("custom-provider-delete"), id: Id }),
  Schema.Struct({
    type: Schema.Literal("custom-provider-test"),
    input: CustomProviderTestInputSchema,
  }),
  Schema.Struct({ type: Schema.Literal("custom-provider-refresh"), id: Id }),
  Schema.Struct({ type: Schema.Literal("web-search-status") }),
  Schema.Struct({
    type: Schema.Literal("web-search-set-key"),
    providerId: WebSearchKeyedProviderIdSchema,
    apiKey: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("web-search-remove-key"),
    providerId: WebSearchKeyedProviderIdSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("web-search-test"),
    providerId: WebSearchProviderIdSchema,
  }),
]);
const decode = Schema.decodeUnknownSync(Command, { onExcessProperty: "error" });

/** Validate unknown renderer payloads once, before any filesystem or runtime operation. */
export async function dispatchCommand(application: DesktopApplication, raw: unknown) {
  let command: typeof Command.Type;
  try {
    command = decode(raw);
  } catch {
    throw new CoreError({ code: "InvalidInput", message: "请求参数无效" });
  }
  if (isComputeCommand(command)) {
    return dispatchComputeCommand(application, command);
  }
  switch (command.type) {
    case "schedule-snapshot":
      return application.scheduleSnapshot();
    case "plugins-snapshot":
      return application.pluginsSnapshot();
    case "plugins-refresh":
      return application.pluginsRefresh();
    case "plugins-set-enabled":
      return application.pluginsSetEnabled(command.pluginId, command.enabled);
    case "plugins-setup-runtime":
      return application.pluginsSetupRuntime(command.pluginId);
    case "plugins-cancel-setup":
      return application.pluginsCancelSetup(command.pluginId);
    case "plugins-uninstall":
      return application.pluginsUninstall(command.pluginId);
    case "plugins-check-health":
      return application.pluginsCheckHealth(command.pluginId);
    case "plugins-open-folder":
      return application.pluginsOpenFolder(command.pluginId);
    case "schedule-write":
      return application.writeSchedule(command.input);
    case "schedule-propose":
      return application.proposeSchedule(command.input);
    case "schedule-decide":
      return application.decideSchedule(command.input, command.approved);
    case "schedule-run":
      return application.runSchedule(command.input);
    case "schedule-runs":
      return application.scheduleRuns(command.scheduleId);
    case "schedule-request":
      return application.scheduleRequest(command.threadId, command.requestId);
    case "bot-import-credentials":
      return application.importBotCredentials();
    case "bot-remove-credential":
      return application.removeBotCredential(command.providerId);
    case "bot-connect":
      return application.connectBot(command.connection);
    case "bot-disconnect":
      return application.disconnectBot();
    case "mobile":
      return application.mobile(command.command);
    case "bot-reconnect":
      return application.reconnectBot();
    case "subagent":
      return application.subagent(command.id, command.command, command.requestId);
    case "skills":
      return application.skills(command.cwd, command.workspaceId);
    case "open-skills-directory":
      return application.openSkillsDirectory(command.path, command.cwd);
    case "unload-skill":
      return application.unloadSkill(command.id, command.name);
    case "storage":
      return application.storage();
    case "reveal-storage":
      return application.revealStorage(command.target);
    case "prepare-image":
      return application.prepareImage(
        command.source,
        command.cwd,
        command.provider,
        command.modelId,
      );
    case "ssh-snapshot":
      return application.sshSnapshot(command.configPath);
    case "ssh-probe":
      return application.sshProbe(command.binding);
    case "ssh-connect-start":
      return application.sshConnectStart(command.binding);
    case "ssh-connect-state":
      return application.sshConnectState(command.id);
    case "ssh-connect-answer":
      return application.sshConnectAnswer(command.id, command.promptId, command.value);
    case "ssh-connect-cancel":
      return application.sshConnectCancel(command.id);
    case "ssh-list-dirs":
      return application.sshListDirs(command.binding, command.path);
    case "library":
      return application.library();
    case "create-cloud-project":
      return application.createCloudProject(command.name, command.requestId);
    case "register-project":
      return application.registerProject(command.rootPath, command.name);
    case "create":
      return application.createThread(
        command.workspaceId,
        command.requestId,
        command.configuration,
        command.environment,
      );
    case "fork-thread":
      return application.forkThread(command.input);
    case "open":
      return application.openThread(command.id);
    case "operation":
      return application.operation(command.id, command.operationId);
    case "configure-sandbox":
      return application.configureSandbox(command.id, command.mode);
    case "decide-approval":
      return application.decideApproval(
        command.id,
        command.requestId,
        command.approved,
        command.reuse,
      );
    case "answer-question":
      return application.answerQuestion(command.id, command.requestId, command.answers);
    case "agent-commands":
      return application.agentCommands(command.provider);
    case "review-stats":
      return application.reviewStats();
    case "github-identity":
      return application.githubIdentity(command.projectId);
    case "github-query":
      return application.githubQuery(command.input);
    case "git-repository":
      return application.gitRepository(command.workspaceId);
    case "git-branches":
      return application.gitBranches(command.workspaceId);
    case "workspace-changes":
      return application.workspaceChanges(command.input);
    case "workspace-file-diff":
      return application.workspaceFileDiff(command.input);
    case "file-change-diff":
      return application.fileChangeDiff(command.input);
    case "read-workspace-file":
      return application.readWorkspaceFile(command.input);
    case "search-workspace-files":
      return application.searchWorkspaceFiles(command.input);
    case "prepare-attachment":
      return application.prepareAttachment(command.input);
    case "select-github-remote":
      return application.selectGitHubRemote(
        command.projectId,
        command.remoteName,
        command.requestId,
      );
    case "list-worktrees":
      return application.listWorktrees(command.projectId);
    case "reconcile-worktrees":
      return application.reconcileWorktrees(command.projectId);
    case "create-worktree":
      return application.createWorktree(command.input);
    case "remove-worktree":
      return application.removeWorktree(command.workspaceId, command.requestId);
    case "move-thread":
      return application.moveThread(command.id, command.projectId);
    case "delete-thread":
      return application.deleteThread(command.id);
    case "rename":
      return application.renameThread(command.id, command.title);
    case "archive":
      return application.archiveThread(command.id, command.archived);
    case "submit":
      return application.submit(
        command.id,
        command.prompt,
        command.requestId,
        command.images,
        command.whenBusy,
      );
    case "withdraw-input":
      return application.withdrawInput(command.id, command.operationId);
    case "stop":
      return application.stop(command.id);
    case "resume":
      return application.resume(command.id);
    case "compact":
      return application.compact(command.id);
    case "configure":
      return application.configureThread(
        command.id,
        command.provider,
        command.modelId,
        command.thinkingLevel,
      );
    case "computer-status":
      return application.computerStatus();
    case "computer-permission":
      return application.openComputerPermissions(command.permission);
    case "settings":
      return application.updateSettings(command.patch);
    case "subscription-quota":
      return application.subscriptionQuota(
        command.providerId,
        command.connectionId,
        command.refresh,
      );
    case "login-start":
      return application.startLogin(command.provider, command.method);
    case "login-state":
      return application.loginState(command.id);
    case "login-answer":
      return application.answerLogin(command.id, command.promptId, command.value);
    case "login-cancel":
      return application.cancelLogin(command.id);
    case "login-open":
      return application.openLoginLink(command.id, command.url);
    case "logout":
      return application.removeCredential(command.provider, command.method);
    case "custom-provider-save":
      return application.saveCustomProvider(command.input);
    case "custom-provider-delete":
      return application.deleteCustomProvider(command.id);
    case "custom-provider-test":
      return application.testCustomProvider(command.input);
    case "custom-provider-refresh":
      return application.refreshCustomProvider(command.id);
    case "web-search-status":
      return application.webSearchStatus();
    case "web-search-set-key":
      return application.setWebSearchKey(command.providerId, command.apiKey);
    case "web-search-remove-key":
      return application.removeWebSearchKey(command.providerId);
    case "web-search-test":
      return application.testWebSearch(command.providerId);
  }
}

export async function commandReply<A>(action: () => Promise<A>): Promise<CommandReply<A>> {
  try {
    return { ok: true, value: await action() };
  } catch (error) {
    const code =
      error instanceof CoreError ||
      error instanceof BotRequestError ||
      error instanceof ComputeError
        ? error.code
        : error instanceof ProjectError
          ? error.reason
          : error instanceof CatalogStorageError
            ? "StorageUnavailable"
            : error instanceof CatalogValidationError
              ? "StorageCorrupt"
              : "InternalError";
    return {
      ok: false,
      error: {
        code,
        message: error instanceof Error ? error.message : "操作失败",
        retryable:
          error instanceof BotRequestError
            ? error.retryable
            : [
                "Busy",
                "ModelUnavailable",
                "WorkspaceUnavailable",
                "SandboxUnavailable",
                "StorageUnavailable",
                "RuntimeClosing",
              ].includes(code),
        ...(error instanceof LocalizedError ? { localization: error.reference } : {}),
      },
    };
  }
}
