import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSubagentsExtension, SubagentsDoc } from "../../agent/extension/subagent/index.ts";
import { RuntimeSettingsService } from "../settings/index.ts";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineExtension, Harness, ProviderDoc, ROOT_CONVERSATION_ID, section } from "@eta/agent";
import { validateSshBinding } from "@eta/ssh";
import { sshBindingEquals, type SshBinding } from "../../shared/ssh.ts";
import type {
  AgentChange,
  Conversation,
  ConversationWatch,
  Registry,
  Storage,
  ToolRegistration,
} from "@eta/agent";
import type { ExecutionEnv } from "@eta/agent/env";
import { CoreEnvironmentService } from "../environment.ts";
import { Context, Effect, Layer } from "effect";
import { adapter, CoreError } from "../errors.ts";
import { ModelCatalogService } from "../models/index.ts";
import { AgentResourcesService } from "../resources/index.ts";
import { SessionRepositoryService } from "../sessions/index.ts";
import { normalizeThinkingLevel } from "../conversations/thinking.ts";
import type { EtaSessionMetadata } from "../../shared/sessions.ts";
import { ThreadTitleService } from "../titles/index.ts";
import { CatalogService } from "../catalog/index.ts";
import { ScheduleService } from "../schedules/index.ts";
import { createScheduleExtension } from "../schedules/extension.ts";
import { createRuntimeTools } from "./tools.ts";
import { recoverRuntime, hasForegroundWork, hasPersistedWork } from "./recovery.ts";
import { createTitleTask, TitleDoc } from "../../agent/extension/title/task.ts";
import { SkillsService } from "../skills/index.ts";
import { SkillsDoc } from "../skills/extension.ts";
import { SandboxDoc } from "./sandbox.ts";
import { AppPathsService } from "../../platform/app-paths.ts";
import { defaultSandboxMode } from "../../shared/sandbox.ts";
import type { SandboxMode, SandboxStatus } from "../../shared/sandbox.ts";
import { sandboxStatus } from "../../platform/sandbox/backend.ts";
import { createSandboxApprovals, ApprovalsDoc } from "./approvals.ts";
import { createUserQuestions } from "./questions.ts";
import { SandboxedExecutionEnv } from "../../platform/sandbox/environment.ts";
import { gitReadRoots } from "../git/metadata.ts";
import {
  configureAgentMode,
  deriveCodemodeNamespaces,
  inheritAgentMode,
  runtimeCodemode,
  RuntimeCodemodeSandbox,
} from "./codemode.ts";
import { defaultAgentMode, defaultApprovalReviewerMode } from "../../shared/runtime-settings.ts";
import { pathToFileURL } from "node:url";
import { createComputerRuntime } from "../../computer/runtime.ts";
import { createBrowserRuntime } from "../../browser/runtime.ts";
import { createComputeExtension } from "../../compute/extension.ts";
import { FileChangeService } from "../file-changes/index.ts";
import { WebSearchService } from "../websearch/index.ts";
import { WebFetchService } from "../webfetch/index.ts";
import { createWebToolsExtension } from "../../agent/extension/websearch/index.ts";

export interface ThreadRuntime {
  readonly hasWork: () => Promise<boolean>;
  readonly subagents: ReturnType<typeof createSubagentsExtension>;
  readonly refreshTools: () => Promise<void>;
  readonly prepareSkills: (prompt: string) => Promise<void>;
  readonly prepareMode: () => Promise<void>;
  readonly harness: Harness;
  readonly registry: Registry;
  readonly storage: Storage;
  readonly conversation: Conversation;
  readonly titleTask: ReturnType<typeof createTitleTask>;
  readonly ref: EtaSessionMetadata;
  readonly ssh?: SshBinding;
  readonly watches: Set<ConversationWatch>;
  recoveryRequired: boolean;
  running: boolean;
  disposed: boolean;
  error?: string;
  blockedReason?: string;
  readonly changes: Set<() => void>;
  readonly sandbox: () => Promise<SandboxStatus>;
  readonly configureSandbox: (mode: SandboxMode) => Promise<void>;
  readonly approvals: ReturnType<typeof createSandboxApprovals>;
  readonly questions: ReturnType<typeof createUserQuestions>;
  readonly revokeSandboxGrants: () => Promise<void>;
}

export class RuntimeRegistryService extends Context.Service<
  RuntimeRegistryService,
  {
    acquire(
      ref: EtaSessionMetadata,
      initial?: AgentChange,
      sandboxMode?: SandboxMode,
      ssh?: SshBinding,
    ): Effect.Effect<ThreadRuntime, CoreError>;
    peek(ref: EtaSessionMetadata): Effect.Effect<ThreadRuntime | undefined, CoreError>;
    busy(ref: EtaSessionMetadata): Effect.Effect<boolean, CoreError>;
    close(ref: EtaSessionMetadata): Effect.Effect<void, CoreError>;
    readonly shutdown: Effect.Effect<void, CoreError>;
  }
>()("eta/core/service/runtime/RuntimeRegistryService") {
  static readonly layer = Layer.effect(
    RuntimeRegistryService,
    Effect.gen(function* () {
      const repository = yield* SessionRepositoryService;
      const { models } = yield* ModelCatalogService;
      const preferences = yield* RuntimeSettingsService;
      const skillsService = yield* SkillsService;
      const resources = yield* AgentResourcesService;
      const fileChanges = yield* FileChangeService;
      const titles = yield* ThreadTitleService;
      const environment = yield* CoreEnvironmentService;
      const paths = yield* AppPathsService;
      const catalog = yield* CatalogService;
      const schedules = yield* ScheduleService;
      const webSearch = yield* WebSearchService;
      const webFetch = yield* WebFetchService;
      const serviceContext = yield* Effect.context<never>();
      const run = Effect.runPromiseWith(serviceContext);
      const opening = new Map<string, Promise<ThreadRuntime>>();
      const settled = new Map<string, ThreadRuntime>();
      const lastUsed = new Map<string, { readonly at: number; readonly epoch: number }>();
      const releasing = new Map<string, Promise<void>>();
      const evicting = new Map<string, Promise<void>>();
      const maxOpenRuntimes = environment.maxOpenRuntimes ?? 16;
      const idleEvictMs = environment.idleEvictMs ?? 30_000;
      let touchSequence = 0;
      let closing = false;
      const key = (ref: EtaSessionMetadata) => ref.metadata.id;
      const touch = (id: string) => {
        lastUsed.set(id, { at: Date.now(), epoch: ++touchSequence });
      };
      const open = async (
        ref: EtaSessionMetadata,
        initial?: AgentChange,
        requestedSandboxMode?: SandboxMode,
        ssh?: SshBinding,
      ): Promise<ThreadRuntime> => {
        const validatedSsh = ssh ? validateSshBinding(ssh) : undefined;
        const storage = await Effect.runPromise(repository.open(ref, initial !== undefined));
        const scratchRoot = await mkdtemp(join(tmpdir(), "eta-thread-sandbox-"));
        const environments = new Set<ExecutionEnv>();
        const sandboxEnvironments = new Map<string, Promise<ExecutionEnv>>();
        let harness: Harness | undefined;
        let runtimeRecord: ThreadRuntime | undefined;
        let computer: Awaited<ReturnType<typeof createComputerRuntime>> | undefined;
        let browser: Awaited<ReturnType<typeof createBrowserRuntime>> | undefined;
        let unregisterHarnessThread: (() => void) | undefined;
        let settingsDelivery = Promise.resolve();
        let unsubscribeSettings: (() => void) | undefined;
        let unsubscribePlugins: (() => void) | undefined;
        let environmentScope = { active: true, retiring: 0 };
        const adoptEnvironment = async (env: ExecutionEnv, scope: typeof environmentScope) => {
          if (runtimeRecord?.disposed || !scope.active) {
            await env.cleanup(BACKGROUND_CONTEXT);
            throw new CoreError({
              code: runtimeRecord?.disposed ? "RuntimeClosing" : "SandboxUnavailable",
              message: runtimeRecord?.disposed ? "会话运行资源已关闭" : "沙盒策略已变更，请重试",
            });
          }
          environments.add(env);
          return env;
        };
        // Keep admissions retired until every overlapping policy mutation settles, including failure.
        const retireEnvironments = async (run: (current: ExecutionEnv[]) => Promise<void>) => {
          const scope = environmentScope;
          scope.active = false;
          scope.retiring++;
          sandboxEnvironments.clear();
          try {
            await run([...environments]);
          } finally {
            if (--scope.retiring === 0) {
              sandboxEnvironments.clear();
              environmentScope = { active: true, retiring: 0 };
            }
          }
        };
        const cleanEnvironments = async (current: ExecutionEnv[]) => {
          await closeAll(current.map((env) => () => env.cleanup(BACKGROUND_CONTEXT)));
          for (const env of current) environments.delete(env);
        };
        const codemode = new RuntimeCodemodeSandbox(
          environment.codemodeAssets
            ? {
                workerUrl: pathToFileURL(environment.codemodeAssets.worker),
                wasmPath: environment.codemodeAssets.wasm,
              }
            : undefined,
        );
        try {
          const registry = resources.registry(models, fileChanges.recorder(ref));
          registry.install(
            runtimeCodemode(codemode, () => deriveCodemodeNamespaces(registry.snapshot())),
          );
          // A worktree's shared Git metadata is readable without approval so status, log and diff work.
          const gitReadable = gitReadRoots(ref.metadata.cwd).catch(() => []);
          const notifyRuntime = () => {
            if (runtimeRecord && !runtimeRecord.disposed)
              for (const notify of runtimeRecord.changes) notify();
          };
          const questions = createUserQuestions(() => harness!, notifyRuntime);
          if (environment.questions) registry.install(questions.extension);
          const approvals = createSandboxApprovals(
            () => harness!,
            ref.metadata.cwd,
            async (taskId) => {
              const key = `tool:${taskId}`;
              const pending = sandboxEnvironments.get(key);
              sandboxEnvironments.delete(key);
              if (pending) {
                const env = await pending;
                await env.cleanup(BACKGROUND_CONTEXT);
                environments.delete(env);
              }
            },
            [paths.dataRoot],
            {
              reviewer: async () =>
                (await Effect.runPromise(preferences.read)).approvalReviewer ?? undefined,
              available: async (model) =>
                (await models.getAvailable(model.provider)).some(
                  (value) => value.id === model.modelId,
                ),
              record: (entry) => appendFile(paths.reviewLogPath, `${JSON.stringify(entry)}\n`),
              tools: {
                root: ref.metadata.cwd,
                readableRoots: () => gitReadable,
                // A fresh read-only sandbox per review: no network, no grants, its own scratch.
                open: async () =>
                  environment.executionEnvironment(ref.metadata.cwd, {
                    mode: "read-only",
                    workspaceRoot: ref.metadata.cwd,
                    deniedRoots: [paths.dataRoot],
                    networkAccess: false,
                    commandAccess: true,
                    readableRoots: await gitReadable,
                  }),
              },
            },
            notifyRuntime,
          );
          // SSH threads execute remotely with no local sandbox root; local path approvals would
          // mis-resolve remote POSIX paths against the empty temporary workspace and local $HOME.
          if (!validatedSsh) registry.install(approvals.extension);
          const initialSandboxMode = initial
            ? (requestedSandboxMode ??
              (await Effect.runPromise(preferences.read)).defaultSandboxMode ??
              defaultSandboxMode)
            : defaultSandboxMode;
          if (initial && !environment.allowedSandboxModes.includes(initialSandboxMode))
            throw new CoreError({ code: "InvalidInput", message: "此执行环境不允许所选沙盒模式" });
          const titleTask = createTitleTask(
            async () => Boolean((await Effect.runPromise(preferences.read)).blockImages),
            resources.processImage,
          );
          registry.install({ name: "desktop-thread-title", tasks: [titleTask] });
          const scheduled = createScheduleExtension({ ref, catalog, schedules, environment, run });
          registry.install(scheduled.extension);
          const webTools = createWebToolsExtension({
            sessionId: ref.metadata.id,
            webSearch,
            webFetch,
            models,
            processImage: resources.processImage,
          });
          registry.install(webTools.extension);
          const excludedChildTools: ToolRegistration[] = [scheduled.tool, questions.tool];
          const orchestratorTools: ToolRegistration[] = environment.questions
            ? [questions.tool]
            : [];
          const subagents = createSubagentsExtension({
            inheritExecution: inheritAgentMode,
            excludedTools: excludedChildTools,
            orchestratorTools,
            invalid: (message) => {
              throw new CoreError({ code: "InvalidInput", message });
            },
            harness: () => harness!,
            ready: () => runtimeRecord !== undefined && !runtimeRecord.recoveryRequired,
            settings: async () => (await Effect.runPromise(preferences.read)).subagents,
            available: async (provider, modelId) =>
              (await models.getAvailable(provider)).some((model) => model.id === modelId),
            clamp: (ref, level) => {
              const model = models.getModel(ref.provider, ref.modelId);
              if (!model) throw new Error("模型不可用");
              return clampThinkingLevel(model, level);
            },
            maximumImages: (ref) =>
              models.getModel(ref.provider, ref.modelId)?.inputLimits?.images?.maxPerMessage,
            instructions: () => Effect.runPromise(resources.instructions(ref.metadata.cwd)),
          });
          registry.install(subagents.extension);
          const tools = createRuntimeTools({
            storage,
            registry,
            harness: () => harness,
            subagents,
            schedule: scheduled.tool,
            direct: environment.questions ? [questions.tool] : [],
            readSettings: () => Effect.runPromise(preferences.read),
            skillCatalog: () => Effect.runPromise(skillsService.catalog(ref.metadata.cwd)),
            plugins: environment.plugins,
          });
          const refreshTools = tools.refresh;
          await refreshTools();
          for (const extension of await environment.extensions(ref, models))
            registry.install(extension);
          if (validatedSsh) {
            const sshDetails = [
              `Target: ${validatedSsh.target}`,
              ...(validatedSsh.label && validatedSsh.label !== validatedSsh.target
                ? [`Label: ${validatedSsh.label}`]
                : []),
              ...(validatedSsh.host ? [`Host: ${validatedSsh.host}`] : []),
              ...(validatedSsh.user ? [`User: ${validatedSsh.user}`] : []),
              ...(validatedSsh.port !== undefined ? [`Port: ${validatedSsh.port}`] : []),
              `Remote working directory: ${validatedSsh.remoteCwd ?? "~"}`,
            ].join("\n");
            registry.install(
              defineExtension({
                name: "ssh-environment",
                sections: [
                  section("ssh-environment", () =>
                    [
                      "Remote SSH execution environment is active. All shell commands and file tools operate on this remote SSH host rather than the local desktop machine. Use relative paths or remote POSIX paths (such as `~` or absolute paths on the remote host).",
                      sshDetails,
                    ].join("\n"),
                  ),
                ],
              }),
            );
          }
          harness = await Harness.open(
            storage,
            {
              models,
              settings: {
                afterFailedRun: "withdraw",
                delegatesTurn: (model) => environment.harnesses?.ownsTurn(model) ?? false,
                stream: {
                  idleTimeoutMs: 120_000,
                  headers: {
                    // Keep routing and prompt caching stable across requests and desktop restarts.
                    "x-opencode-session": ref.metadata.id,
                    "User-Agent": environment.userAgent,
                  },
                },
              },
              registry,
              conversationCreated: async (tx, conversation) => {
                const sandbox = await tx.doc(SandboxDoc);
                await tx.doc(ApprovalsDoc);
                if (conversation.id === ROOT_CONVERSATION_ID && initial)
                  sandbox.mode = initialSandboxMode;
                await tx.doc(SubagentsDoc);
                await tx.doc(TitleDoc, conversation.id);
                await tx.doc(SkillsDoc, conversation.id);
              },
              env: async ({ cwd, read, taskId, taskKind }, context) => {
                const scope = environmentScope;
                if (validatedSsh) {
                  const remoteCwd =
                    cwd !== undefined && cwd !== ref.metadata.cwd
                      ? cwd
                      : (validatedSsh.remoteCwd ?? "~");
                  const sshKey = `ssh:${remoteCwd}`;
                  let pendingSsh = sandboxEnvironments.get(sshKey);
                  if (!pendingSsh) {
                    pendingSsh = Promise.resolve(
                      environment.sshExecutionEnvironment(validatedSsh, remoteCwd),
                    ).then((env) => adoptEnvironment(env, scope));
                    sandboxEnvironments.set(sshKey, pendingSsh);
                    void pendingSsh.catch(() => {
                      if (sandboxEnvironments.get(sshKey) === pendingSsh)
                        sandboxEnvironments.delete(sshKey);
                    });
                  }
                  return pendingSsh;
                }
                const state = await read.snapshot(SandboxDoc, context);
                const mode = state?.mode ?? defaultSandboxMode;
                if (!environment.allowedSandboxModes.includes(mode))
                  throw new Error("此执行环境不允许当前沙盒模式，请选择允许的模式");
                const requests = await read.snapshot(ApprovalsDoc, context);
                const grant = requests?.requests.findLast(
                  (request) =>
                    request.toolTaskId === String(taskId) &&
                    request.status === "approved" &&
                    request.revision === state?.revision,
                );
                const key =
                  taskKind === "pi.tool"
                    ? `tool:${taskId}`
                    : `${mode}:${state?.revision ?? 0}:${cwd ?? ref.metadata.cwd}`;
                const gitRoots = await gitReadable;
                let opening = sandboxEnvironments.get(key);
                if (!opening) {
                  opening = Promise.resolve(
                    environment.executionEnvironment(cwd ?? ref.metadata.cwd, {
                      mode,
                      workspaceRoot: ref.metadata.cwd,
                      deniedRoots: [paths.dataRoot],
                      scratchRoot,
                      readableRoots: [...gitRoots, ...(grant?.readableRoots ?? [])],
                      ...(grant
                        ? {
                            commandAccess: grant.tool === "bash",
                            writableRoots: grant.writableRoots,
                            networkAccess: mode === "workspace-write" || grant.networkAccess,
                          }
                        : {}),
                    }),
                  )
                    .then((env) => adoptEnvironment(env, scope))
                    .then((env) => {
                      if (taskKind === "pi.tool") {
                        const abort = () => {
                          void env.cleanup(BACKGROUND_CONTEXT).catch(() => {});
                        };
                        if (context.abortSignal?.aborted) abort();
                        else context.abortSignal?.addEventListener("abort", abort, { once: true });
                      }
                      return env;
                    });
                  sandboxEnvironments.set(key, opening);
                  void opening.catch(() => {
                    if (sandboxEnvironments.get(key) === opening) sandboxEnvironments.delete(key);
                  });
                }
                return opening;
              },
            },
            BACKGROUND_CONTEXT,
          );
          const conversation = initial
            ? await harness.root(BACKGROUND_CONTEXT, { agent: initial })
            : await harness.conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT);
          if (!conversation)
            throw new CoreError({
              code: "StorageCorrupt",
              message: "持久会话缺少根 conversation",
            });
          if (environment.harnesses) {
            const activeHarness = harness;
            unregisterHarnessThread = environment.harnesses.registerThread(ref.metadata.id, {
              cwd: ref.metadata.cwd,
              requestPermission: async (tool, signal, agentName) => {
                const scope = environmentScope;
                const state = await activeHarness.snapshot(SandboxDoc, BACKGROUND_CONTEXT);
                if (!scope.active || !runtimeRecord || runtimeRecord.disposed || !state)
                  return false;
                return approvals.requestExternal(
                  agentName,
                  tool,
                  signal,
                  state.mode,
                  state.revision,
                );
              },
              ...(environment.questions
                ? {
                    askUser: async (items, signal, agent) => {
                      const outcome = await questions
                        .ask({ agent, questions: items }, signal)
                        .catch(() => undefined);
                      return outcome?.type === "answered" ? outcome.answers : undefined;
                    },
                  }
                : {}),
              getSandboxMode: async () => {
                const state = await activeHarness.snapshot(SandboxDoc, BACKGROUND_CONTEXT);
                return state?.mode ?? defaultSandboxMode;
              },
              getRootSessionId: async () => {
                const provider = await activeHarness.snapshot(
                  ProviderDoc,
                  ROOT_CONVERSATION_ID,
                  BACKGROUND_CONTEXT,
                );
                return provider?.sessionId;
              },
              ...(validatedSsh ? { sshTarget: validatedSsh.target } : {}),
            });
          }
          if (environment.computer) {
            const capability = environment.computer;
            computer = await createComputerRuntime({
              harness,
              service: capability.service,
              approvals: !validatedSsh,
              allowed: async () => {
                const settings = await Effect.runPromise(preferences.read);
                return (
                  capability.enabled() && settings.computerUse === true && !settings.blockImages
                );
              },
            });
            await computer.refresh();
            registry.install(computer.extension);
            excludedChildTools.push(...(computer.extension.tools ?? []));
            orchestratorTools.push(...(computer.extension.tools ?? []));
          }
          // A remote thread has no approval flow, and its localhost is not this machine's.
          if (environment.browser && !validatedSsh) {
            browser = await createBrowserRuntime({
              harness,
              service: environment.browser,
              cwd: ref.metadata.cwd,
              directory: join(scratchRoot, "browser"),
              automaticReview: async () =>
                ((await Effect.runPromise(preferences.read)).approvalReviewer?.mode ??
                  defaultApprovalReviewerMode) === "auto",
              images: async () => !(await Effect.runPromise(preferences.read)).blockImages,
            });
            registry.install(browser.extension);
            excludedChildTools.push(...(browser.extension.tools ?? []));
            orchestratorTools.push(...(browser.extension.tools ?? []));
          }
          if (environment.compute) {
            const computeExtension = createComputeExtension(environment.compute.manager);
            registry.install(computeExtension);
            orchestratorTools.push(...(computeExtension.tools ?? []));
          }
          const { inspection, recoveryRequired } = await recoverRuntime(harness, subagents);
          // Idle history can contain levels saved before the picker respected model capabilities.
          // Pending work retains its pinned request configuration until it is resumed or stopped.
          if (!recoveryRequired) await normalizeThinkingLevel(conversation, models);
          const record: ThreadRuntime = {
            harness,
            registry,
            approvals,
            questions,
            subagents,
            hasWork: async () => {
              const inspection = await harness!.inspect(BACKGROUND_CONTEXT);
              return hasForegroundWork(inspection);
            },
            refreshTools,
            prepareSkills: (prompt) => tools.prepareSkills(conversation, prompt),
            prepareMode: async () => {
              const settings = await Effect.runPromise(preferences.read);
              await conversation.commit(
                (tx) =>
                  configureAgentMode(
                    tx,
                    conversation.id,
                    settings.agentMode ?? defaultAgentMode,
                    environment.questions ? [questions.tool.name] : [],
                  ),
                BACKGROUND_CONTEXT,
              );
            },
            conversation,
            titleTask,
            storage,
            ref,
            ...(validatedSsh ? { ssh: validatedSsh } : {}),
            watches: new Set(),
            changes: new Set(),
            sandbox: async () => {
              const scope = environmentScope;
              const state = await harness!.snapshot(SandboxDoc, BACKGROUND_CONTEXT);
              const mode = state?.mode ?? defaultSandboxMode;
              if (validatedSsh) {
                return {
                  mode,
                  backend: "none",
                  available: true,
                  allowedModes: environment.allowedSandboxModes,
                };
              }
              if (!environment.allowedSandboxModes.includes(mode))
                return {
                  mode,
                  backend: "unavailable",
                  available: false,
                  reason: "此执行环境不允许当前沙盒模式",
                  allowedModes: environment.allowedSandboxModes,
                };
              const status = await sandboxStatus({ mode, workspaceRoot: ref.metadata.cwd });
              const key = `${mode}:${state?.revision ?? 0}:${ref.metadata.cwd}`;
              try {
                let pending = sandboxEnvironments.get(key);
                if (!pending) {
                  pending = Promise.resolve(
                    environment.executionEnvironment(ref.metadata.cwd, {
                      mode,
                      workspaceRoot: ref.metadata.cwd,
                      deniedRoots: [paths.dataRoot],
                      scratchRoot,
                    }),
                  ).then((env) => adoptEnvironment(env, scope));
                  sandboxEnvironments.set(key, pending);
                  void pending.catch(() => {
                    if (sandboxEnvironments.get(key) === pending) sandboxEnvironments.delete(key);
                  });
                }
                const env = await pending;
                return {
                  ...(env instanceof SandboxedExecutionEnv ? env.status : status),
                  allowedModes: environment.allowedSandboxModes,
                };
              } catch (error) {
                return {
                  ...status,
                  available: false,
                  allowedModes: environment.allowedSandboxModes,
                  reason: error instanceof Error ? error.message : "沙盒执行环境无法启动",
                };
              }
            },
            configureSandbox: async (mode) => {
              if (!environment.allowedSandboxModes.includes(mode))
                throw new CoreError({
                  code: "InvalidInput",
                  message: "此执行环境不允许所选沙盒模式",
                });
              const state = await harness!.snapshot(SandboxDoc, BACKGROUND_CONTEXT);
              if (state?.mode === mode) return;
              if (record.running || record.recoveryRequired || (await record.hasWork()))
                throw new CoreError({
                  code: "Busy",
                  message: "请先停止线程及子智能体，再切换沙盒模式",
                });
              await retireEnvironments(async (current) => {
                await cleanEnvironments(current);
                await conversation.commit(async (tx) => {
                  const sandbox = await tx.doc(SandboxDoc);
                  sandbox.mode = mode;
                  sandbox.revision++;
                }, BACKGROUND_CONTEXT);
              });
              for (const notify of record.changes) notify();
            },
            revokeSandboxGrants: async () => {
              await retireEnvironments(async (current) => {
                approvals.cancelExternal();
                await conversation.commit(async (tx) => {
                  const sandbox = await tx.doc(SandboxDoc);
                  sandbox.revision++;
                  const approvals = await tx.doc(ApprovalsDoc);
                  for (const request of approvals.requests)
                    if (request.status === "pending" || request.status === "approved")
                      request.status = "cancelled";
                }, BACKGROUND_CONTEXT);
                await cleanEnvironments(current);
              });
            },
            recoveryRequired,
            running: false,
            disposed: false,
          };
          // Older sessions acquire the application document when first opened after this upgrade.
          runtimeRecord = record;
          await conversation.commit(async (tx) => {
            await tx.doc(SubagentsDoc);
            await tx.doc(TitleDoc, conversation.id);
            await tx.doc(SkillsDoc, conversation.id);
            await tx.doc(SandboxDoc);
            await tx.doc(ApprovalsDoc);
          }, BACKGROUND_CONTEXT);
          await approvals.invalidate(conversation.id);
          if (!recoveryRequired) await subagents.wake();
          await refreshTools();
          unsubscribeSettings = preferences.subscribe(() => {
            settingsDelivery = settingsDelivery
              .then(async () => {
                if (record.disposed) return;
                await computer?.refresh();
                await approvals.withdrawAutoRunGrants(conversation.id);
                await refreshTools();
                await conversation.commit(async (tx) => {
                  const doc = await tx.doc(SubagentsDoc);
                  doc.revision = (doc.revision ?? 0) + 1;
                }, BACKGROUND_CONTEXT);
              })
              .catch((error: unknown) => {
                if (!record.disposed) {
                  record.error = error instanceof Error ? error.message : "无法应用设置";
                  for (const notify of record.changes) notify();
                }
              });
          });
          unsubscribePlugins = environment.plugins?.subscribe(() => {
            settingsDelivery = settingsDelivery
              .then(async () => {
                if (record.disposed) return;
                await refreshTools();
              })
              .catch((error: unknown) => {
                if (!record.disposed) {
                  record.error = error instanceof Error ? error.message : "无法应用插件变更";
                  for (const notify of record.changes) notify();
                }
              });
          });
          const subagentWatch = await harness.watchDoc(SubagentsDoc, BACKGROUND_CONTEXT);
          subagentWatch?.start(async () => {
            for (const notify of record.changes) notify();
          });
          const approvalWatch = await harness.watchDoc(ApprovalsDoc, BACKGROUND_CONTEXT);
          approvalWatch?.start(async () => {
            for (const notify of record.changes) notify();
          });
          const stopTitle = await Effect.runPromise(titles.watch(record));
          cleanups.set(record, async () => {
            record.disposed = true;
            approvals.cancelExternal();
            await closeAll([
              () => computer?.close(),
              () => browser?.close(),
              () => unsubscribeSettings?.(),
              () => unsubscribePlugins?.(),
              () => settingsDelivery,
              () => subagentWatch?.stop(),
              () => approvalWatch?.stop(),
              stopTitle,
              () => closeAll([...record.watches].map((watch) => () => watch.stop())),
              () => {
                record.watches.clear();
                record.changes.clear();
              },
              async () => {
                // Keep background delegates recoverable while preserving the root's normal stop-on-close behavior.
                if (record.running && environment.shutdown === "abortForeground")
                  await conversation.abort(BACKGROUND_CONTEXT);
              },
              () => harness!.close(BACKGROUND_CONTEXT),
              () => unregisterHarnessThread?.(),
              () => codemode.close(),
              () => closeAll([...environments].map((env) => () => env.cleanup(BACKGROUND_CONTEXT))),
              () => rm(scratchRoot, { recursive: true, force: true }),
              () => fileChanges.release(ref),
              () => webSearch.clearSession(ref.metadata.id),
            ]);
          });
          // Only the title task may resume silently; foreground work still requires explicit recovery.
          if (!recoveryRequired && inspection.tasks.length) harness.resume();
          return record;
        } catch (error) {
          if (runtimeRecord) runtimeRecord.disposed = true;
          await closeAll(
            [
              () => unsubscribeSettings?.(),
              () => unsubscribePlugins?.(),
              () => settingsDelivery,
              () => computer?.close(),
              () => browser?.close(),
              () =>
                harness ? harness.close(BACKGROUND_CONTEXT) : storage.close(BACKGROUND_CONTEXT),
              () => unregisterHarnessThread?.(),
              () => codemode.close(),
              () => closeAll([...environments].map((env) => () => env.cleanup(BACKGROUND_CONTEXT))),
              () => rm(scratchRoot, { recursive: true, force: true }),
              () => fileChanges.release(ref),
              () => webSearch.clearSession(ref.metadata.id),
            ],
            [error],
          );
          throw error;
        }
      };
      const cleanups = new WeakMap<ThreadRuntime, () => Promise<void>>();
      const inFlightAcquires = new Map<string, number>();
      let evictionTask: Promise<void> | undefined;
      let evictionPending = false;
      let evictionExcludeId: string | undefined;

      const evictIdle = async (excludeId?: string) => {
        if (closing || !Number.isFinite(maxOpenRuntimes) || maxOpenRuntimes < 1) return;
        while (!closing && settled.size > maxOpenRuntimes) {
          const now = Date.now();
          const candidates = [...settled.entries()]
            .flatMap(([id, record]) => {
              if (
                id === excludeId ||
                releasing.has(id) ||
                evicting.has(id) ||
                (inFlightAcquires.get(id) ?? 0) > 0 ||
                record.disposed ||
                record.watches.size > 0 ||
                record.running ||
                record.recoveryRequired
              ) {
                return [];
              }
              const usage = lastUsed.get(id);
              if (!usage || now - usage.at < idleEvictMs) return [];
              const pending = opening.get(id);
              if (!pending) return [];
              return [{ id, record, pending, epoch: usage.epoch }];
            })
            .sort((a, b) => a.epoch - b.epoch);
          if (candidates.length === 0) break;
          let evictedAny = false;
          for (const candidate of candidates) {
            if (closing || settled.size <= maxOpenRuntimes) break;
            let hasActiveWork = true;
            try {
              const inspection = await candidate.record.harness.inspect(BACKGROUND_CONTEXT);
              hasActiveWork = inspection.submissions.length > 0 || inspection.tasks.length > 0;
            } catch {
              hasActiveWork = true;
            }
            if (hasActiveWork) continue;
            // Re-validate exact runtime identity, recency epoch, and idle state across the await.
            if (
              closing ||
              releasing.has(candidate.id) ||
              evicting.has(candidate.id) ||
              (inFlightAcquires.get(candidate.id) ?? 0) > 0 ||
              opening.get(candidate.id) !== candidate.pending ||
              settled.get(candidate.id) !== candidate.record ||
              lastUsed.get(candidate.id)?.epoch !== candidate.epoch ||
              candidate.record.disposed ||
              candidate.record.watches.size > 0 ||
              candidate.record.running ||
              candidate.record.recoveryRequired
            ) {
              continue;
            }
            opening.delete(candidate.id);
            settled.delete(candidate.id);
            lastUsed.delete(candidate.id);
            const eviction = Promise.resolve()
              .then(() => cleanups.get(candidate.record)?.())
              .catch(() => {})
              .finally(() => {
                if (evicting.get(candidate.id) === eviction) evicting.delete(candidate.id);
              });
            evicting.set(candidate.id, eviction);
            await eviction;
            evictedAny = true;
          }
          if (!evictedAny) break;
        }
      };

      const scheduleEviction = (excludeId: string) => {
        if (closing || !Number.isFinite(maxOpenRuntimes) || maxOpenRuntimes < 1) return;
        if (settled.size <= maxOpenRuntimes) return;
        evictionExcludeId = excludeId;
        evictionPending = true;
        if (evictionTask) return;
        evictionTask = (async () => {
          while (evictionPending && !closing) {
            evictionPending = false;
            const currentExclude = evictionExcludeId;
            await evictIdle(currentExclude);
          }
        })().finally(() => {
          evictionTask = undefined;
          if (evictionPending && !closing && settled.size > maxOpenRuntimes) {
            scheduleEviction(evictionExcludeId ?? excludeId);
          }
        });
      };

      const closeOne = (ref: EtaSessionMetadata): Promise<void> => {
        const id = key(ref);
        const existing = releasing.get(id);
        if (existing) return existing;
        const pending = opening.get(id);
        if (!pending) return evicting.get(id) ?? Promise.resolve();
        const release = pending.then(async (record) => {
          try {
            await cleanups.get(record)?.();
          } finally {
            if (opening.get(id) === pending) opening.delete(id);
            if (settled.get(id) === record) settled.delete(id);
            lastUsed.delete(id);
          }
        });
        releasing.set(id, release);
        void release
          .finally(() => {
            if (releasing.get(id) === release) releasing.delete(id);
          })
          .catch(() => {});
        return release;
      };
      const shutdown = adapter("运行资源关闭失败", async () => {
        closing = true;
        await evictionTask;
        await Promise.allSettled(evicting.values());
        const records = await Promise.allSettled(opening.values());
        const closed = await Promise.allSettled(
          records.flatMap((result) =>
            result.status === "fulfilled" ? [closeOne(result.value.ref)] : [],
          ),
        );
        const failure = closed.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      });
      yield* Effect.addFinalizer(() =>
        shutdown.pipe(Effect.catch((error) => Effect.logError(error.message))),
      );
      return RuntimeRegistryService.of({
        acquire: (ref, initial, sandboxMode, ssh) =>
          adapter("无法打开持久会话", async () => {
            const id = key(ref);
            inFlightAcquires.set(id, (inFlightAcquires.get(id) ?? 0) + 1);
            try {
              while (evicting.has(id)) {
                await evicting.get(id);
              }
              if (closing) throw new CoreError({ code: "RuntimeClosing", message: "服务正在关闭" });
              if (releasing.has(id))
                throw new CoreError({
                  code: "RuntimeClosing",
                  message: "会话正在释放运行资源",
                });
              touch(id);
              let pending = opening.get(id);
              if (!pending) {
                const opened = open(ref, initial, sandboxMode, ssh);
                pending = opened;
                opening.set(id, opened);
                void opened.then(
                  (record) => {
                    if (opening.get(id) === opened && !record.disposed) {
                      settled.set(id, record);
                      touch(id);
                      scheduleEviction(id);
                    }
                  },
                  () => {
                    if (opening.get(id) === opened) {
                      opening.delete(id);
                      lastUsed.delete(id);
                    }
                  },
                );
              }
              const record = await pending;
              if (
                record.ref.metadata.cwd !== ref.metadata.cwd ||
                record.ref.metadata.path !== ref.metadata.path ||
                record.ref.metadata.storageVersion !== ref.metadata.storageVersion ||
                !sshBindingEquals(record.ssh, ssh)
              )
                throw new CoreError({
                  code: "StorageCorrupt",
                  message: "同一会话身份被绑定到不同存储位置",
                });
              if (opening.get(id) === pending && !record.disposed) {
                touch(id);
                scheduleEviction(id);
              }
              return record;
            } finally {
              const remaining = (inFlightAcquires.get(id) ?? 1) - 1;
              if (remaining <= 0) inFlightAcquires.delete(id);
              else inFlightAcquires.set(id, remaining);
            }
          }).pipe(Effect.uninterruptible),
        peek: (ref) => adapter("无法读取运行资源状态", async () => opening.get(key(ref))),
        busy: Effect.fn("RuntimeRegistryService.busy")(function* (ref: EtaSessionMetadata) {
          const id = key(ref);
          while (evicting.has(id)) {
            yield* adapter("无法读取运行资源状态", () => evicting.get(id)!);
          }
          const pending = opening.get(id);
          if (pending) {
            const record = yield* adapter("无法读取运行资源状态", () => pending);
            return (
              record.running ||
              record.recoveryRequired ||
              (yield* adapter("无法检查任务", record.hasWork))
            );
          }
          const storage = yield* repository.open(ref).pipe(
            // Unreadable histories must retain their existing maintenance escape hatch.
            Effect.catch((error) =>
              error.code === "StorageCorrupt" ? Effect.succeed(undefined) : Effect.fail(error),
            ),
          );
          if (!storage) return false;
          return yield* adapter("无法检查持久任务", async () => {
            try {
              return await hasPersistedWork(storage);
            } finally {
              await storage.close(BACKGROUND_CONTEXT);
            }
          });
        }),
        close: (ref) =>
          adapter("无法关闭会话运行资源", () => closeOne(ref)).pipe(Effect.uninterruptible),
        shutdown,
      });
    }),
  );
}

/** Attempt every owned cleanup, keeping an earlier startup failure primary when supplied. */
async function closeAll(actions: readonly (() => unknown)[], failures: unknown[] = []) {
  for (const action of actions) {
    try {
      await action();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw failures[0];
}
