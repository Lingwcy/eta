import { InputsDoc, inputRecords, withdrawInput } from "../runs/inputs.ts";
import type { ForkThreadInput, InputMode, WithdrawnInput } from "../../agent/protocol.ts";
import { SystemEntry } from "@eta/agent";
import type { ContextEdit, Cursor, EntryDraft, EntryId, EntryRecord } from "@eta/agent";
import { SubagentEventEntry } from "../../agent/extension/subagent/index.ts";
import { SandboxDoc } from "../runtime/sandbox.ts";
import { AgentModeDoc } from "../runtime/codemode.ts";
import { canGenerateTitle, applyInputTitle, applyManualTitle } from "../titles/policy.ts";
import type { SubagentCommand, SubagentSummary } from "../../shared/subagents.ts";
import type { CreateThreadConfiguration, SnapshotResponse } from "../../agent/protocol.ts";
import type { ThreadRuntime } from "../runtime/index.ts";
import type { ImageAttachment } from "../../images/types.ts";
import { randomUUID } from "node:crypto";
import { realpath, rm } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { AppPathsService } from "../../platform/app-paths.ts";
import { WorkspaceOwnershipService } from "../workspaces/ownership.ts";
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { Context, DateTime, Effect, Layer, Semaphore } from "effect";
import type { OperationAdmission, SessionResponse, ThinkingLevel } from "../../agent/protocol.ts";
import { ScheduleLifecycleService } from "../schedules/lifecycle.ts";
import { CoreEnvironmentService } from "../environment.ts";
import { CatalogService } from "../catalog/index.ts";
import type { CatalogError } from "../catalog/json-store.ts";
import { ConversationService } from "../conversations/index.ts";
import { adapter, CoreError } from "../errors.ts";
import { ModelCatalogService } from "../models/index.ts";
import { ObservationService } from "../observation/index.ts";
import { AgentResourcesService } from "../resources/index.ts";
import { RunSupervisorService } from "../runs/index.ts";
import { RuntimeRegistryService } from "../runtime/index.ts";
import { SessionRepositoryService } from "../sessions/index.ts";
import { RuntimeSettingsService } from "../settings/index.ts";
import { WorkspaceService } from "../workspaces/index.ts";
import type { ThreadMetadata } from "../../shared/threads.ts";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { startTitle } from "./title.ts";
import { SkillsDoc } from "../skills/extension.ts";
import type { OperationResult, RecoveryState } from "../../agent/protocol.ts";
import { readOperation, readRecovery } from "./operations.ts";
import type { JsonValue } from "@earendil-works/chord/json";
import { enqueueTask, readTask } from "./tasks.ts";
import { SandboxModeSchema } from "../../shared/sandbox.ts";
import type { UserAnswer } from "../../shared/questions.ts";
import type { SandboxMode } from "../../shared/sandbox.ts";
import { SshBindingSchema, sshBindingEquals, type SshBinding } from "../../shared/ssh.ts";
import { Schema } from "effect";

export type ThreadError = CoreError | CatalogError;
export interface OpenThread extends SessionResponse {
  thread: ThreadMetadata;
}

export class ThreadService extends Context.Service<
  ThreadService,
  {
    subagent(
      id: string,
      command: SubagentCommand,
      requestId: string,
    ): Effect.Effect<readonly SubagentSummary[], ThreadError>;
    openSubagent(id: string, path: string): Effect.Effect<SnapshotResponse, ThreadError>;
    list(
      workspaceId?: string,
      includeArchived?: boolean,
    ): Effect.Effect<ReadonlyArray<ThreadMetadata>>;
    get(id: string): Effect.Effect<ThreadMetadata, CoreError>;
    create(
      workspaceId: string | null,
      requestId?: string,
      configuration?: CreateThreadConfiguration,
    ): Effect.Effect<OpenThread, ThreadError>;
    fork(input: ForkThreadInput): Effect.Effect<OpenThread, ThreadError>;
    open(id: string): Effect.Effect<OpenThread, ThreadError>;
    configureSandbox(id: string, mode: SandboxMode): Effect.Effect<OpenThread, ThreadError>;
    decideApproval(
      id: string,
      requestId: string,
      approved: boolean,
      reuse?: "call" | "run",
    ): Effect.Effect<OpenThread, ThreadError>;
    /** `null` skips the questions. */
    answerQuestion(
      id: string,
      requestId: string,
      answers: readonly UserAnswer[] | null,
    ): Effect.Effect<OpenThread, ThreadError>;
    operation(id: string, operationId: string): Effect.Effect<OperationResult, ThreadError>;
    operationByRequest(
      id: string,
      requestId: string,
    ): Effect.Effect<OperationResult | undefined, ThreadError>;
    recovery(id: string): Effect.Effect<RecoveryState, ThreadError>;
    enqueueTask(
      id: string,
      kind: string,
      input: JsonValue,
      requestId: string,
    ): Effect.Effect<Awaited<ReturnType<typeof enqueueTask>>, ThreadError>;
    task(
      id: string,
      taskId: string,
    ): Effect.Effect<Awaited<ReturnType<typeof readTask>>, ThreadError>;
    move(id: string, projectId: string | null): Effect.Effect<ThreadMetadata, ThreadError>;
    remove(id: string): Effect.Effect<void, ThreadError>;
    rename(id: string, title: string): Effect.Effect<ThreadMetadata, ThreadError>;
    archive(id: string, archived: boolean): Effect.Effect<ThreadMetadata, ThreadError>;
    submit(
      id: string,
      prompt: string,
      requestId?: string,
      images?: readonly ImageAttachment[],
      whenBusy?: InputMode,
    ): Effect.Effect<OperationAdmission, ThreadError>;
    withdrawInput(id: string, operationId: string): Effect.Effect<WithdrawnInput, ThreadError>;
    stop(id: string): Effect.Effect<void, ThreadError>;
    resume(id: string): Effect.Effect<void, ThreadError>;
    compact(id: string): Effect.Effect<void, ThreadError>;
    unloadSkill(id: string, name: string): Effect.Effect<void, ThreadError>;
    configure(
      id: string,
      provider: string,
      modelId: string,
      thinkingLevel: ThinkingLevel,
    ): Effect.Effect<OpenThread, ThreadError>;
    subscribe(
      id: string,
      onSnapshot: Parameters<ObservationService["Service"]["subscribe"]>[1],
      onError: (message: string) => void,
      path?: string,
    ): Effect.Effect<() => void, ThreadError>;
  }
>()("eta/core/service/threads/ThreadService") {
  static readonly layer = Layer.effect(
    ThreadService,
    Effect.gen(function* () {
      const catalog = yield* CatalogService;
      const environment = yield* CoreEnvironmentService;
      const paths = yield* AppPathsService;
      const ownership = yield* WorkspaceOwnershipService;
      const schedules = yield* ScheduleLifecycleService;
      const workspaces = yield* WorkspaceService;
      const repository = yield* SessionRepositoryService;
      const registry = yield* RuntimeRegistryService;
      const models = yield* ModelCatalogService;
      const settings = yield* RuntimeSettingsService;
      const resources = yield* AgentResourcesService;
      const conversations = yield* ConversationService;
      const observations = yield* ObservationService;
      const runs = yield* RunSupervisorService;
      const createLock = yield* Semaphore.make(1);
      const threadLocks = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();
      // Lock order is strictly `lockedCreate` -> `lockedThread(id)`, never the reverse.
      const lockedCreate = <A, E>(action: Effect.Effect<A, E>) =>
        createLock.withPermit(action).pipe(Effect.uninterruptible);
      const lockedThread = <A, E>(id: string, action: Effect.Effect<A, E>) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            let entry = threadLocks.get(id);
            if (!entry) {
              entry = { semaphore: Semaphore.makeUnsafe(1), users: 0 };
              threadLocks.set(id, entry);
            }
            entry.users++;
            return entry;
          }),
          (entry) => entry.semaphore.withPermit(action),
          (entry) =>
            Effect.sync(() => {
              if (--entry.users === 0 && threadLocks.get(id) === entry) threadLocks.delete(id);
            }),
        ).pipe(Effect.uninterruptible);
      const get = Effect.fn("ThreadService.get")(function* (id: string) {
        const thread = (yield* catalog.read).threads.find((value) => value.id === id);
        if (!thread) return yield* new CoreError({ code: "NotFound", message: "会话不存在" });
        return thread;
      });
      const runtimeFor = Effect.fn("ThreadService.runtime")(function* (
        id: string,
        execution = false,
      ) {
        const thread = yield* get(id);
        if (execution && thread.archivedAt !== undefined)
          return yield* new CoreError({
            code: "InvalidInput",
            message: "归档会话需要先恢复，才能继续执行",
          });
        if (execution) yield* workspaces.validate(thread.workspaceId);
        return yield* registry.acquire(thread.sessionRef, undefined, undefined, thread.ssh);
      });
      const childRuntime = async (runtime: ThreadRuntime, path: string): Promise<ThreadRuntime> => {
        const child = (await runtime.subagents.list()).find((child) => child.path === path);
        if (!child) throw new CoreError({ code: "NotFound", message: "子智能体不存在" });
        const record = await runtime.storage.conversation(
          child.conversationId as typeof runtime.conversation.id,
          BACKGROUND_CONTEXT,
        );
        const conversation =
          record && (await runtime.harness.conversation(record.id, BACKGROUND_CONTEXT));
        if (!conversation) throw new CoreError({ code: "NotFound", message: "子智能体会话不存在" });
        return {
          ...runtime,
          conversation,
          error: undefined,
          get disposed() {
            return runtime.disposed;
          },
          get recoveryRequired() {
            return runtime.recoveryRequired;
          },
          get blockedReason() {
            return runtime.blockedReason;
          },
        };
      };
      const open = Effect.fn("ThreadService.open")(function* (id: string) {
        const thread = yield* get(id);
        const runtime = yield* registry.acquire(
          thread.sessionRef,
          undefined,
          undefined,
          thread.ssh,
        );
        const blocked = yield* runs.blockedReason(runtime);
        runtime.blockedReason =
          thread.archivedAt !== undefined ? "此会话已归档，请先恢复" : blocked;
        const observation = yield* observations.snapshot(runtime);
        return {
          id,
          workspaceId: thread.workspaceId,
          thread,
          model: yield* conversations.model(runtime),
          ...observation,
        };
      });
      const change = Effect.fn("ThreadService.change")(function* (
        id: string,
        transform: (thread: ThreadMetadata) => ThreadMetadata,
      ) {
        yield* get(id);
        const state = yield* catalog.update((state) => ({
          ...state,
          threads: state.threads.map((thread) => (thread.id === id ? transform(thread) : thread)),
        }));
        return state.threads.find((thread) => thread.id === id)!;
      });
      const captureScheduledResults = Effect.fn("ThreadService.captureScheduledResults")(function* (
        id: string,
      ) {
        const admitted = yield* schedules.admitted(id);
        if (admitted.length === 0) return;
        const thread = yield* get(id);
        const runtime = yield* registry.acquire(
          thread.sessionRef,
          undefined,
          undefined,
          thread.ssh,
        );
        if (
          runtime.running ||
          runtime.recoveryRequired ||
          (yield* adapter("无法检查任务", runtime.hasWork))
        )
          return yield* new CoreError({ code: "Busy", message: "请先处理未完成的定时任务" });
        const results = yield* adapter("无法保存定时任务执行结果", () =>
          Promise.all(
            admitted.map((occurrence) => readOperation(runtime, occurrence.operationId!)),
          ),
        );
        yield* schedules.recordResults(id, results);
      });
      return ThreadService.of({
        decideApproval: (id, requestId, approved, reuse) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              const runtime = yield* runtimeFor(id, true);
              if (runtime.recoveryRequired)
                return yield* new CoreError({
                  code: "RecoveryRequired",
                  message: "请先恢复或停止未完成任务",
                });
              const request = (yield* adapter("无法读取审批", runtime.approvals.list)).find(
                (request) => request.id === requestId,
              );
              if (!request)
                return yield* new CoreError({
                  code: "NotFound",
                  message: "审批请求不存在或已失效",
                });
              yield* adapter("无法处理审批", () =>
                runtime.approvals.decide(
                  Number(request.conversationId) as typeof runtime.conversation.id,
                  requestId,
                  approved,
                  reuse,
                ),
              );
              return yield* open(id);
            }),
          ),
        answerQuestion: (id, requestId, answers) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              const runtime = yield* runtimeFor(id, true);
              yield* adapter("无法提交回答", async () =>
                runtime.questions.answer(requestId, answers),
              );
              return yield* open(id);
            }),
          ),
        subagent: (id, input, requestId) => {
          const command = { ...input };
          const execute = Effect.gen(function* () {
            const runtime = yield* runtimeFor(id, command.action !== "list");
            if (runtime.recoveryRequired && command.action !== "list" && command.action !== "stop")
              return yield* new CoreError({
                code: "RecoveryRequired",
                message: "请先恢复或停止未完成任务",
              });
            if (command.action === "spawn" || command.action === "send")
              yield* adapter("无法更新工具", runtime.refreshTools);
            yield* adapter("无法管理子智能体", async (signal) => {
              const actor =
                command.parent && command.parent !== "/root"
                  ? (await childRuntime(runtime, command.parent)).conversation.id
                  : runtime.conversation.id;
              await runtime.subagents.execute(
                command,
                actor,
                requestId,
                command.action === "wait"
                  ? { ...BACKGROUND_CONTEXT, abortSignal: signal }
                  : BACKGROUND_CONTEXT,
              );
              if (command.action === "wait") signal.throwIfAborted();
              if (command.action !== "list") runtime.harness.resume();
            });
            return yield* adapter("无法读取子智能体", runtime.subagents.list);
          });
          // A read wait must yield both the mutation lock and its fiber when Core closes.
          return command.action === "wait" ? execute : lockedThread(id, execute);
        },
        openSubagent: (id, path) =>
          Effect.gen(function* () {
            const runtime = yield* runtimeFor(id);
            const child = yield* adapter("无法打开子智能体", () => childRuntime(runtime, path));
            return yield* observations.snapshot(child);
          }),
        unloadSkill: (id, name) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              const runtime = yield* runtimeFor(id);
              if (
                runtime.running ||
                runtime.recoveryRequired ||
                (yield* adapter("无法检查任务", runtime.hasWork))
              )
                return yield* new CoreError({
                  code: "Busy",
                  message: "请先停止或完成当前任务，再移除技能",
                });
              yield* adapter("无法移除技能", () =>
                runtime.conversation.commit(async (tx) => {
                  const state = await tx.doc(SkillsDoc, runtime.conversation.id);
                  state.active = state.active.filter((skill) => skill.name !== name);
                }, BACKGROUND_CONTEXT),
              );
              for (const notify of runtime.changes) notify();
            }),
          ),
        get,
        list: (workspaceId, includeArchived = false) =>
          catalog.read.pipe(
            Effect.map((state) =>
              state.threads.filter(
                (thread) =>
                  (!workspaceId || thread.workspaceId === workspaceId) &&
                  (includeArchived || thread.archivedAt === undefined),
              ),
            ),
          ),
        open: (id) => lockedThread(id, open(id)),
        configureSandbox: (id, mode) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              const selected = yield* adapter(
                "无效沙盒模式",
                async () => Schema.decodeUnknownSync(SandboxModeSchema)(mode),
                "InvalidInput",
              );
              const runtime = yield* runtimeFor(id);
              yield* adapter("无法切换沙盒模式", () => runtime.configureSandbox(selected));
              return yield* open(id);
            }),
          ),
        operation: (id, operationId) =>
          Effect.gen(function* () {
            const runtime = yield* runtimeFor(id);
            return yield* adapter("无法读取执行记录", () => readOperation(runtime, operationId));
          }),
        operationByRequest: (id, requestId) =>
          Effect.gen(function* () {
            const runtime = yield* runtimeFor(id);
            return yield* adapter("无法读取请求记录", async () => {
              const receipt = await runtime.storage.submissionByRequest(
                runtime.conversation.id,
                requestId,
                BACKGROUND_CONTEXT,
              );
              return receipt?.type === "input"
                ? readOperation(runtime, String(receipt.id))
                : undefined;
            });
          }),
        recovery: (id) =>
          Effect.gen(function* () {
            const runtime = yield* runtimeFor(id);
            return yield* adapter("无法检查恢复状态", () => readRecovery(runtime));
          }),
        enqueueTask: (id, kind, input, requestId) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              const runtime = yield* runtimeFor(id, true);
              return yield* adapter("无法接收宿主任务", () =>
                enqueueTask(runtime, kind, input, requestId),
              );
            }),
          ),
        task: (id, taskId) =>
          Effect.gen(function* () {
            const runtime = yield* runtimeFor(id);
            return yield* adapter("无法读取宿主任务", () => readTask(runtime, taskId));
          }),
        create: (workspaceId, requestId, configuration) =>
          lockedCreate(
            Effect.gen(function* () {
              const ssh: SshBinding | undefined =
                configuration?.ssh !== undefined
                  ? yield* adapter(
                      "无效的 SSH 连接配置",
                      async () => Schema.decodeUnknownSync(SshBindingSchema)(configuration.ssh),
                      "InvalidInput",
                    )
                  : undefined;
              const effectiveWorkspaceId = ssh ? null : workspaceId;
              if (requestId) {
                const existing = (yield* catalog.read).threads.find(
                  (thread) => thread.requestId === requestId,
                );
                if (existing) {
                  const bound = (yield* catalog.read).workspaces.find(
                    (value) => value.id === existing.workspaceId,
                  );
                  if (
                    (effectiveWorkspaceId === null
                      ? bound?.kind !== "temporary"
                      : existing.workspaceId !== effectiveWorkspaceId) ||
                    !sshBindingEquals(existing.ssh, ssh)
                  )
                    return yield* new CoreError({
                      code: "InvalidInput",
                      message: "此创建请求已经绑定到另一个工作区",
                    });
                  return yield* lockedThread(existing.id, open(existing.id));
                }
              }
              const selectedWorkspace =
                effectiveWorkspaceId === null
                  ? undefined
                  : yield* workspaces.validate(effectiveWorkspaceId);
              const defaults = yield* settings.read;
              const model = yield* models.select(
                configuration
                  ? {
                      ...defaults,
                      defaultProvider: configuration.provider,
                      defaultModel: configuration.modelId,
                    }
                  : defaults,
              );
              const selected = models.models.getModel(model.provider, model.id);
              if (!selected)
                return yield* new CoreError({
                  code: "ModelUnavailable",
                  message: "模型不可用",
                });
              const thinkingLevel = clampThinkingLevel(
                selected,
                configuration?.thinkingLevel ?? defaults.defaultThinkingLevel,
              );
              const workspace =
                selectedWorkspace ??
                (yield* workspaces.validate((yield* workspaces.temporary(requestId)).id));
              const instructions = yield* resources.instructions(workspace.cwd);
              const ref = yield* repository.create(workspace.cwd);
              const thread: ThreadMetadata = {
                id: randomUUID(),
                workspaceId: workspace.id,
                sessionRef: ref,
                title: "新会话",
                titleSource: "temporary",
                createdAt: DateTime.toEpochMillis(yield* DateTime.now),
                ...(requestId ? { requestId } : {}),
                ...(ssh ? { ssh } : {}),
              };
              return yield* lockedThread(
                thread.id,
                Effect.gen(function* () {
                  yield* Effect.gen(function* () {
                    yield* registry.acquire(
                      ref,
                      {
                        model: { provider: model.provider, modelId: model.id },
                        thinkingLevel: thinkingLevel === "off" ? null : thinkingLevel,
                        cwd: workspace.cwd,
                        instructions,
                      },
                      configuration?.sandboxMode,
                      ssh,
                    );
                    yield* catalog.update((state) => ({
                      ...state,
                      threads: [...state.threads, thread],
                    }));
                  }).pipe(
                    Effect.catch((error) =>
                      Effect.gen(function* () {
                        yield* registry
                          .close(ref)
                          .pipe(Effect.catch((cleanup) => Effect.logError(cleanup.message)));
                        yield* repository
                          .quarantine(ref)
                          .pipe(Effect.catch((cleanup) => Effect.logError(cleanup.message)));
                        return yield* Effect.fail(error);
                      }),
                    ),
                  );
                  return yield* open(thread.id);
                }),
              );
            }),
          ),
        fork: (input) =>
          lockedCreate(
            Effect.gen(function* () {
              if (
                input.atEntryId !== undefined &&
                (!Number.isSafeInteger(input.atEntryId) || input.atEntryId <= 0)
              ) {
                return yield* new CoreError({
                  code: "InvalidInput",
                  message: "分支位置参数无效",
                });
              }
              const source = yield* get(input.threadId);
              if (
                source.ssh &&
                input.workspaceId !== undefined &&
                input.workspaceId !== source.workspaceId
              ) {
                return yield* new CoreError({
                  code: "InvalidInput",
                  message: "SSH 会话仅支持在当前目录创建分支",
                });
              }
              const targetWorkspaceId = input.workspaceId ?? source.workspaceId;
              if (input.requestId) {
                const existing = (yield* catalog.read).threads.find(
                  (thread) => thread.requestId === input.requestId,
                );
                if (existing) {
                  if (
                    existing.workspaceId !== targetWorkspaceId ||
                    !sshBindingEquals(existing.ssh, source.ssh)
                  ) {
                    return yield* new CoreError({
                      code: "InvalidInput",
                      message: "此分支创建请求已经绑定到另一个工作区",
                    });
                  }
                  return yield* lockedThread(existing.id, open(existing.id));
                }
              }
              const targetWorkspace = yield* workspaces.validate(targetWorkspaceId);
              const copied = yield* lockedThread(
                source.id,
                Effect.gen(function* () {
                  const sourceRuntime = yield* registry.acquire(
                    source.sessionRef,
                    undefined,
                    undefined,
                    source.ssh,
                  );
                  return yield* adapter("无法读取原会话历史", async () => {
                    const [sourceAgent, sourceSandbox, sourceAgentMode, sourceInputs] =
                      await Promise.all([
                        sourceRuntime.conversation.agent(BACKGROUND_CONTEXT),
                        sourceRuntime.harness.snapshot(SandboxDoc, BACKGROUND_CONTEXT),
                        sourceRuntime.harness.snapshot(
                          AgentModeDoc,
                          sourceRuntime.conversation.id,
                          BACKGROUND_CONTEXT,
                        ),
                        inputRecords(sourceRuntime),
                      ]);
                    const allEntries: EntryRecord[] = [];
                    let cursor: Cursor | undefined;
                    do {
                      const page = await sourceRuntime.conversation.entries(
                        {},
                        200,
                        cursor,
                        BACKGROUND_CONTEXT,
                      );
                      allEntries.push(...page.items);
                      cursor = page.next;
                    } while (cursor !== undefined);
                    allEntries.sort((a, b) => a.id - b.id);
                    if (
                      input.atEntryId !== undefined &&
                      !allEntries.some((entry) => entry.id === input.atEntryId)
                    ) {
                      throw new CoreError({
                        code: "NotFound",
                        message: "指定的分支消息不存在",
                      });
                    }
                    const cutoff = input.atEntryId;
                    const entries = allEntries.filter(
                      (entry) =>
                        (cutoff === undefined || entry.id <= cutoff) &&
                        !SystemEntry.is(entry) &&
                        !SubagentEventEntry.is(entry),
                    );
                    return {
                      sourceAgent,
                      sandboxMode: sourceSandbox?.mode,
                      agentMode: sourceAgentMode?.mode,
                      sourceInputs,
                      entries,
                    };
                  });
                }),
              );
              const defaults = yield* settings.read;
              const preferredModel =
                copied.sourceAgent.model &&
                models.models.getModel(
                  copied.sourceAgent.model.provider,
                  copied.sourceAgent.model.modelId,
                )
                  ? {
                      provider: copied.sourceAgent.model.provider,
                      id: copied.sourceAgent.model.modelId,
                    }
                  : yield* models.select(defaults);
              const selected = models.models.getModel(preferredModel.provider, preferredModel.id);
              if (!selected) {
                return yield* new CoreError({
                  code: "ModelUnavailable",
                  message: "模型不可用",
                });
              }
              const thinkingLevel = clampThinkingLevel(
                selected,
                copied.sourceAgent.thinkingLevel ?? defaults.defaultThinkingLevel,
              );
              const instructions = yield* resources.instructions(targetWorkspace.cwd);
              const ref = yield* repository.create(targetWorkspace.cwd);
              const now = DateTime.toEpochMillis(yield* DateTime.now);
              const baseTitle = source.title.trim();
              const hasRealTitle = Boolean(baseTitle) && source.titleSource !== "temporary";
              const title = hasRealTitle
                ? baseTitle.endsWith("(Fork)")
                  ? baseTitle
                  : `${baseTitle} (Fork)`
                : "新会话";
              const inheritProjectId =
                targetWorkspace.projectId === null &&
                targetWorkspace.id === source.workspaceId &&
                source.projectId !== undefined
                  ? { projectId: source.projectId }
                  : {};
              const thread: ThreadMetadata = {
                id: randomUUID(),
                workspaceId: targetWorkspace.id,
                ...inheritProjectId,
                sessionRef: ref,
                title,
                titleSource: hasRealTitle ? "manual" : "temporary",
                createdAt: now,
                ...(input.requestId ? { requestId: input.requestId } : {}),
                ...(source.ssh ? { ssh: source.ssh } : {}),
              };
              return yield* lockedThread(
                thread.id,
                Effect.gen(function* () {
                  yield* Effect.gen(function* () {
                    const runtime = yield* registry.acquire(
                      ref,
                      {
                        model: { provider: preferredModel.provider, modelId: preferredModel.id },
                        thinkingLevel: thinkingLevel === "off" ? null : thinkingLevel,
                        cwd: targetWorkspace.cwd,
                        instructions,
                      },
                      copied.sandboxMode,
                      source.ssh,
                    );
                    if (copied.entries.length > 0 || copied.agentMode) {
                      yield* adapter("无法复制分支会话历史", async () => {
                        await runtime.conversation.commit(async (tx) => {
                          const idMap = new Map<EntryId, EntryId>();
                          for (const entry of copied.entries) {
                            let remappedHead: EntryId | "self" | undefined;
                            if (entry.head !== undefined) {
                              if (entry.head === entry.id) {
                                remappedHead = "self";
                              } else {
                                const direct = idMap.get(entry.head);
                                if (direct !== undefined) {
                                  remappedHead = direct;
                                } else {
                                  const nextKept = [...idMap.entries()].find(
                                    ([oldId]) => oldId >= entry.head!,
                                  );
                                  remappedHead = nextKept ? nextKept[1] : "self";
                                }
                              }
                            }
                            let remappedEdits: ContextEdit[] | undefined;
                            if (entry.edits?.length) {
                              const mapped: ContextEdit[] = [];
                              for (const edit of entry.edits) {
                                const target = idMap.get(edit.target);
                                if (target !== undefined) mapped.push({ ...edit, target });
                              }
                              if (mapped.length > 0) remappedEdits = mapped;
                            }
                            const draft: EntryDraft = {
                              kind: entry.kind,
                              ...(entry.model !== undefined ? { model: entry.model } : {}),
                              ...(entry.data !== undefined ? { data: entry.data } : {}),
                              ...(remappedHead !== undefined ? { head: remappedHead } : {}),
                              ...(remappedEdits !== undefined ? { edits: remappedEdits } : {}),
                            };
                            const written = await tx.appendEntry(runtime.conversation.id, draft);
                            idMap.set(entry.id, written.id);
                          }
                          if (copied.agentMode) {
                            const modeDoc = await tx.doc(AgentModeDoc, runtime.conversation.id);
                            modeDoc.mode = copied.agentMode;
                          }
                          const inputsDoc = await tx.doc(InputsDoc, runtime.conversation.id);
                          for (const record of copied.sourceInputs) {
                            if (
                              record.answerEntryId === undefined ||
                              record.completedAt === undefined
                            )
                              continue;
                            const mappedAnswer = idMap.get(record.answerEntryId as EntryId);
                            if (mappedAnswer === undefined) continue;
                            const mappedPlaced =
                              record.placedEntryId !== undefined
                                ? idMap.get(record.placedEntryId as EntryId)
                                : undefined;
                            inputsDoc.records.push({
                              requestId: `fork:${randomUUID()}`,
                              fingerprint: record.fingerprint,
                              ...(record.canonicalFingerprint
                                ? { canonicalFingerprint: record.canonicalFingerprint }
                                : {}),
                              submittedAt: record.submittedAt,
                              mode: record.mode,
                              images: record.images,
                              ...(mappedPlaced !== undefined
                                ? { placedEntryId: mappedPlaced }
                                : {}),
                              completedAt: record.completedAt,
                              answerEntryId: mappedAnswer,
                            });
                          }
                        }, BACKGROUND_CONTEXT);
                      });
                    }
                    yield* catalog.update((state) => ({
                      ...state,
                      threads: [...state.threads, thread],
                    }));
                  }).pipe(
                    Effect.catch((error) =>
                      Effect.gen(function* () {
                        yield* registry
                          .close(ref)
                          .pipe(Effect.catch((cleanup) => Effect.logError(cleanup.message)));
                        yield* repository
                          .quarantine(ref)
                          .pipe(Effect.catch((cleanup) => Effect.logError(cleanup.message)));
                        return yield* Effect.fail(error);
                      }),
                    ),
                  );
                  return yield* open(thread.id);
                }),
              );
            }),
          ),
        move: (id, projectId) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              if (
                projectId !== null &&
                !(yield* catalog.read).projects.some((project) => project.id === projectId)
              )
                return yield* new CoreError({ code: "NotFound", message: "项目不存在" });
              return yield* change(id, (thread) => ({ ...thread, projectId }));
            }),
          ),
        remove: (id) =>
          schedules.coordinate(
            id,
            "delete",
            lockedThread(
              id,
              Effect.gen(function* () {
                const thread = yield* get(id);
                if (yield* registry.busy(thread.sessionRef))
                  yield* runs.stop(
                    yield* registry.acquire(thread.sessionRef, undefined, undefined, thread.ssh),
                  );
                yield* captureScheduledResults(id);
                yield* registry.close(thread.sessionRef);
                const removal = yield* repository.stageRemoval(thread.sessionRef);
                yield* catalog
                  .update((state) => ({
                    ...state,
                    threads: state.threads.filter((thread) => thread.id !== id),
                  }))
                  .pipe(
                    Effect.catch((error) =>
                      Effect.gen(function* () {
                        yield* removal.rollback;
                        return yield* Effect.fail(error);
                      }),
                    ),
                  );
                yield* removal.commit;
                if (environment.harnesses) {
                  yield* Effect.promise(() =>
                    environment
                      .harnesses!.deleteThread(thread.sessionRef.metadata.id)
                      .catch(() => {}),
                  );
                }
                yield* ownership.coordinate(
                  Effect.gen(function* () {
                    const current = yield* catalog.read;
                    const workspace = current.workspaces.find(
                      (value) => value.id === thread.workspaceId,
                    );
                    if (
                      workspace?.kind === "temporary" &&
                      !current.threads.some((value) => value.workspaceId === workspace.id)
                    ) {
                      // A user can adopt this directory (or a child) as a project.
                      const adopted = current.workspaces.some(
                        (value) =>
                          value.id !== workspace.id &&
                          (value.cwd === workspace.cwd ||
                            value.cwd.startsWith(`${workspace.cwd}${sep}`)),
                      );
                      if (!adopted)
                        yield* adapter("无法清理临时工作区", async () => {
                          const root = await realpath(paths.temporaryWorkspacesRoot).catch(
                            (error: NodeJS.ErrnoException) => {
                              if (error.code !== "ENOENT") throw error;
                              return undefined;
                            },
                          );
                          if (dirname(workspace.cwd) === root)
                            await rm(workspace.cwd, { recursive: true, force: true });
                        });
                      yield* catalog.update((state) => ({
                        ...state,
                        workspaces: state.workspaces.filter((value) => value.id !== workspace.id),
                      }));
                    }
                  }),
                );
              }),
            ),
          ),
        rename: (id, title) =>
          !title.trim()
            ? Effect.fail(new CoreError({ code: "InvalidInput", message: "标题不能为空" }))
            : lockedThread(
                id,
                change(id, (thread) => applyManualTitle(thread, title)),
              ),
        archive: (id, archived) =>
          schedules.coordinate(
            id,
            archived ? "archive" : "restore",
            lockedThread(
              id,
              Effect.gen(function* () {
                const existing = yield* get(id);
                const runtime = yield* registry.peek(existing.sessionRef);
                if (archived && (yield* registry.busy(existing.sessionRef)))
                  return yield* new CoreError({
                    code: "Busy",
                    message: "请先停止未完成的任务，再归档",
                  });
                if (archived) yield* captureScheduledResults(id);
                const now = DateTime.toEpochMillis(yield* DateTime.now);
                const thread = yield* change(id, (thread) => {
                  const { archivedAt: _archivedAt, ...rest } = thread;
                  return archived ? { ...rest, archivedAt: now } : rest;
                });
                if (runtime) {
                  runtime.blockedReason = archived
                    ? "此会话已归档，请先恢复"
                    : yield* runs.blockedReason(runtime);
                  for (const notify of runtime.changes) notify();
                }
                return thread;
              }),
            ),
          ),
        submit: (id, prompt, requestId, images, whenBusy) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              const runtime = yield* runtimeFor(id, true);
              const current = yield* get(id);
              const automatic = canGenerateTitle(current);
              const titleModel = automatic
                ? ((yield* settings.read).titleModel ??
                  (yield* Effect.promise(() => runtime.conversation.agent(BACKGROUND_CONTEXT)))
                    .model)
                : undefined;
              const admission = yield* runs.submit(runtime, prompt, requestId, images, whenBusy);
              if (whenBusy === "steer") runtime.questions.supersede();
              yield* change(id, (thread) => ({
                ...applyInputTitle(
                  thread,
                  prompt.trim() || images?.[0]?.name || "图片会话",
                  automatic,
                ),
                sessionRef: {
                  ...thread.sessionRef,
                  metadata: { ...thread.sessionRef.metadata, modifiedAt: admission.startedAt },
                },
              })).pipe(Effect.catch((error) => Effect.logError(error.message)));
              if (titleModel) {
                yield* Effect.tryPromise({
                  try: () => startTitle(runtime, titleModel, admission.operationId),
                  catch: (error) => error,
                }).pipe(Effect.catch((error) => Effect.logError(error)));
              }
              return admission;
            }),
          ),
        withdrawInput: (id, operationId) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              const runtime = yield* runtimeFor(id);
              return yield* adapter("无法撤回消息", () => withdrawInput(runtime, operationId));
            }),
          ),
        stop: (id) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              yield* runs.stop(yield* runtimeFor(id));
            }),
          ),
        resume: (id) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              yield* runs.resume(yield* runtimeFor(id, true));
            }),
          ),
        compact: (id) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              yield* runs.compact(yield* runtimeFor(id, true));
            }),
          ),
        configure: (id, provider, modelId, level) =>
          lockedThread(
            id,
            Effect.gen(function* () {
              yield* conversations.configure(yield* runtimeFor(id, true), provider, modelId, level);
              return yield* open(id);
            }),
          ),
        subscribe: (id, onSnapshot, onError, path) =>
          Effect.gen(function* () {
            const runtime = yield* runtimeFor(id);
            const target = path
              ? yield* adapter("无法订阅子智能体", () => childRuntime(runtime, path))
              : runtime;
            return yield* observations.subscribe(target, onSnapshot, onError);
          }),
      });
    }),
  );
}
