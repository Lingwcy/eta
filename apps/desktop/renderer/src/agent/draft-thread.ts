import { LocalizedError } from "../../../src/shared/i18n/messages.ts";
import type { CreateThreadConfiguration, ThinkingLevel } from "@eta/core/agent/protocol";
import type { SandboxMode } from "@eta/core/shared/sandbox";
import type { ImageAttachment } from "@eta/core/images/types";
import type { DesktopBridge } from "../../../src/bridge.ts";
import type { CreateWorktreeInput } from "@eta/core/service/git/worktrees";
import {
  admissionUncertain,
  submissionIdentity,
  submitMessage,
  type UncertainSubmission,
} from "../../../src/shared/message-request.ts";

type DraftBridge = Pick<DesktopBridge, "submit" | "submitReply"> &
  Partial<Pick<DesktopBridge, "configureThread" | "configureSandbox" | "createWorktree">> & {
    createThread(
      workspaceId: string | null,
      requestId: string,
      configuration?: CreateThreadConfiguration,
      environment?: "local" | "cloud" | "ssh",
    ): Promise<{ id: string; workspaceId?: string }>;
  };

/** A draft has no session until its first submit; retries reuse the persisted binding. */
export class DraftThread {
  private threadId?: string;
  private workspaceId?: string;
  private selection?: string | null;
  private pending?: Promise<string>;
  private worktree?: { key: string; requestId: string; workspaceId?: string };
  private uncertainSubmission?: UncertainSubmission;
  /** Creation already applies the requested configuration; only later changes need another call. */
  private applied?: {
    provider: string;
    modelId: string;
    thinkingLevel: ThinkingLevel;
    sandboxMode?: SandboxMode;
  };

  constructor(
    readonly requestId: string,
    private readonly bridge: DraftBridge,
    /** A created thread is visible and stoppable before the first admission settles. */
    private readonly onCreated?: (
      id: string,
      workspaceId: string | undefined,
      projectless: boolean,
    ) => void,
  ) {}

  submit(
    workspaceId: string | null,
    prompt: string,
    images?: readonly ImageAttachment[],
    configuration?: CreateThreadConfiguration,
    worktree?: Omit<CreateWorktreeInput, "requestId">,
    environment?: "local" | "cloud" | "ssh",
    requestId = this.messageIdentity(prompt, images),
  ) {
    if (this.pending) return this.pending;
    if (!prompt.trim() && !images?.length)
      return Promise.reject(new LocalizedError("chat:draftThread.enterAMessage"));
    if (
      this.threadId &&
      this.selection !== workspaceId &&
      this.workspaceId !== workspaceId &&
      (!worktree ||
        this.worktree?.key !== JSON.stringify(worktree) ||
        this.worktree.workspaceId !== this.workspaceId)
    )
      return Promise.reject(
        new LocalizedError("chat:draftThread.anExistingChatCannotSwitchProjects"),
      );
    this.pending = this.send(
      workspaceId,
      prompt.trim(),
      images,
      configuration,
      worktree,
      environment,
      requestId,
    ).finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  /** The identity the next submit of this message uses, so a view can show it before admission. */
  messageIdentity(prompt: string, images?: readonly ImageAttachment[]) {
    return submissionIdentity(this.uncertainSubmission, prompt.trim(), images);
  }

  private async send(
    workspaceId: string | null,
    prompt: string,
    images: readonly ImageAttachment[] | undefined,
    configuration: CreateThreadConfiguration | undefined,
    worktree: Omit<CreateWorktreeInput, "requestId"> | undefined,
    environment: "local" | "cloud" | "ssh" | undefined,
    requestId: string,
  ) {
    const selection = workspaceId;
    if (worktree && !this.threadId) {
      if (!this.bridge.createWorktree)
        throw new LocalizedError("chat:draftThread.thisEnvironmentDoesNotSupportWorktrees");
      const key = JSON.stringify(worktree);
      if (this.worktree?.key !== key) this.worktree = { key, requestId: crypto.randomUUID() };
      const receipt = this.worktree;
      if (!receipt.workspaceId) {
        const created = await this.bridge.createWorktree({
          ...worktree,
          requestId: receipt.requestId,
        });
        if (!created.workspaceId)
          throw new LocalizedError("chat:draftThread.theWorktreeIsNotReadyTryAgain");
        receipt.workspaceId = created.workspaceId;
      }
      workspaceId = receipt.workspaceId;
    }
    if (this.threadId && this.workspaceId) workspaceId = this.workspaceId;
    if (!this.threadId) {
      const created =
        (environment === "cloud" && workspaceId === null) || environment === "ssh"
          ? await this.bridge.createThread(
              environment === "ssh" ? null : workspaceId,
              this.requestId,
              configuration,
              environment,
            )
          : await this.bridge.createThread(
              workspaceId,
              this.requestId,
              ...(configuration ? [configuration] : []),
            );
      this.threadId = created.id;
      this.selection = selection;
      this.workspaceId = created.workspaceId ?? workspaceId ?? undefined;
      this.applied = configuration ? { ...configuration } : undefined;
      this.onCreated?.(created.id, this.workspaceId, selection === null);
    }
    if (configuration) {
      const applied = this.applied;
      const modelChanged =
        !applied ||
        applied.provider !== configuration.provider ||
        applied.modelId !== configuration.modelId ||
        applied.thinkingLevel !== configuration.thinkingLevel;
      if (modelChanged)
        await this.bridge.configureThread?.(
          this.threadId,
          configuration.provider,
          configuration.modelId,
          configuration.thinkingLevel,
        );
      const sandboxChanged =
        Boolean(configuration.sandboxMode) && applied?.sandboxMode !== configuration.sandboxMode;
      if (sandboxChanged && configuration.sandboxMode)
        await this.bridge.configureSandbox?.(this.threadId, configuration.sandboxMode);
      this.applied = {
        provider: configuration.provider,
        modelId: configuration.modelId,
        thinkingLevel: configuration.thinkingLevel,
        ...(configuration.sandboxMode
          ? { sandboxMode: configuration.sandboxMode }
          : applied?.sandboxMode
            ? { sandboxMode: applied.sandboxMode }
            : {}),
      };
    }
    try {
      await submitMessage(this.bridge, this.threadId, prompt, images, requestId);
      this.uncertainSubmission = undefined;
    } catch (error) {
      this.uncertainSubmission = admissionUncertain(error)
        ? { requestId, prompt, images }
        : undefined;
      throw error;
    }
    return this.threadId;
  }

  get persistedId() {
    return this.threadId;
  }

  get persistedWorkspaceId() {
    return this.workspaceId;
  }
}
