import type { SubagentSummary } from "../shared/subagents.ts";
import type {
  Api,
  AssistantMessage,
  Message,
  Model,
  ThinkingLevel as ModelThinkingLevel,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import type { ImageAttachment } from "../images/types.ts";
import type { ActiveSkill } from "../skills/types.ts";
import type { QuestionRequest } from "../shared/questions.ts";
import type { SandboxApproval, SandboxMode, SandboxStatus } from "../shared/sandbox.ts";
import type { AgentMode } from "../shared/runtime-settings.ts";
import type { SshBinding } from "../shared/ssh.ts";

export type ThinkingLevel = ModelThinkingLevel | "off";

export interface CreateThreadConfiguration {
  sandboxMode?: SandboxMode;
  ssh?: SshBinding;
  provider: string;
  modelId: string;
  thinkingLevel: ThinkingLevel;
}

export interface ForkThreadInput {
  readonly threadId: string;
  readonly atEntryId?: number;
  readonly workspaceId?: string;
  readonly requestId?: string;
}

export type AgentModel = Pick<Model<Api>, "id" | "provider" | "name" | "contextWindow"> &
  Partial<Pick<Model<Api>, "input" | "inputLimits">> & {
    readonly thinkingLevels: readonly ThinkingLevel[];
  };

/** Application transport contract, independent of the provider's runtime handles. */
export type InputMode = "reject" | "steer" | "followUp";

export interface QueuedInput {
  requestId?: string;
  operationId: string;
  mode: InputMode;
  submittedAt: number;
  prompt: string;
  images: readonly { name?: string; mimeType: string }[];
  status: "queued" | "cancelled" | "failed";
  /** True when the user explicitly withdrew this queued input. */
  withdrawn?: boolean;
}

export interface WithdrawnInput {
  status: "withdrawn" | "already_placed" | "settled";
  prompt?: string;
  images?: readonly ImageAttachment[];
}

export interface OperationAdmission {
  status?: "queued" | "running" | "paused" | "completed" | "failed" | "aborted";
  operationId: string;
  kind: "run";
  startedAt: number;
  /** Stable user-message identity in the observed transcript, derived from the durable receipt. */
  inputEntryId?: string;
}

export interface OperationResult extends OperationAdmission {
  /** Original input owning an autonomous subagent follow-up, when durable records prove its lineage. */
  originOperationId?: string;
  status: "queued" | "running" | "paused" | "completed" | "failed" | "aborted";
  messages: readonly Message[];
  endedAt?: number;
  error?: string;
}

export interface RecoveryState {
  required: boolean;
  pending: boolean;
  /** Only queued submissions remain; no foreground task or placed input is executing them. */
  queuedOnly: boolean;
  /** The idle root turn failed while follow-up inputs remain queued. */
  failedTurn?: boolean;
  unsafeTool: boolean;
  blockedTasks: readonly { taskId: string; kind: string; reason: string }[];
}

export interface SnapshotTool {
  status: "generating" | "pending" | "running" | "waiting" | "settled" | "stopped" | "incomplete";
  description?: string;
  toolCallId: string;
  taskId?: string;
  parentToolCallId?: string;
  parentTaskId?: string;
  toolName: string;
  args: Record<string, unknown>;
  result?: { content: ToolResultMessage["content"]; details?: unknown };
  isError?: boolean;
}

export interface AgentSnapshot {
  /** Authoritative pending inputs and retained unexecuted inputs, without image bodies. */
  queuedInputs?: readonly QueuedInput[];
  inputQueueSupported?: boolean;
  /** Display summaries resolved against each call's admitted tool declaration. */
  toolIntents?: Record<string, string>;
  sandbox?: SandboxStatus;
  approvals?: readonly SandboxApproval[];
  /** Questions agents are waiting on, oldest first. */
  questions?: readonly QuestionRequest[];
  /** Recent automatic and reused approvals, oldest first. */
  approvalHistory?: readonly SandboxApproval[];
  subagents?: readonly SubagentSummary[];
  activeSkills?: readonly ActiveSkill[];
  configuration: {
    model: { provider: string; modelId: string };
    thinkingLevel: ThinkingLevel;
    agentMode?: AgentMode;
  };
  transcript: {
    id: string;
    type: "message";
    message: Message;
    requestId?: string;
    toolStatus?: "stopped";
    /** Elapsed wall-clock duration of the user turn that ended with this assistant message. */
    durationMs?: number;
    /** Completion timestamp (epoch ms) of the turn that ended with this assistant message. */
    completedAt?: number;
  }[];
  operation:
    | (Omit<OperationAdmission, "operationId" | "status"> & {
        id: string;
        status: "running" | "aborting";
        fromTipId: null;
        runningTools: SnapshotTool[];
        streamingMessage?: AssistantMessage;
        retry?: { attempt: number; maxAttempts: number };
        deferred?: { pollAt: number };
        waitingForSubagents?: boolean;
        /** The run waits for the user: an approval or an answer. */
        waitingForApproval?: boolean;
      })
    | null;
  lastResult:
    | (Omit<OperationAdmission, "status"> & {
        status: "completed" | "failed" | "aborted";
        fromTipId: null;
        tipId: null;
        endedAt: number;
        error?: { message: string };
      })
    | null;
  faulted: boolean;
  /** Opening history never resumes unfinished work implicitly. */
  recoveryRequired?: boolean;
  blockedReason?: string;
  compacting?: boolean;
}

export interface SnapshotResponse {
  snapshot: AgentSnapshot;
  contextTokens: number;
}

export interface SessionResponse extends SnapshotResponse {
  id: string;
  workspaceId?: string;
  model: AgentModel;
}
