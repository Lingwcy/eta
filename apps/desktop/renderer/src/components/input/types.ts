import type { ImageAttachment } from "@eta/core/images/types";
import type { InputMode, ThinkingLevel } from "@eta/core/agent/protocol";
import type { AgentModel } from "@eta/core/agent/protocol";
import type { AuthProvider } from "../../../../src/authentication.ts";
import type { ReactNode, Ref } from "react";
import type { SandboxMode } from "@eta/core/shared/sandbox";
import type { QuotaConnection } from "@eta/core/shared/subscription-quota";

export type InputModel = Pick<AgentModel, "id" | "provider" | "name" | "thinkingLevels"> &
  Pick<AgentModel, "input" | "inputLimits">;

export type InputProvider = Pick<AuthProvider, "id" | "name">;

export interface ComposerOpenFile {
  readonly path: string;
  readonly name: string;
}

export interface ContextIndicatorProps {
  readonly percentage?: number;
  readonly hideText?: boolean;
  readonly className?: string;
  readonly onClick?: () => void;
}

export interface PromptTextareaProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: (mode?: InputMode) => void;
  readonly textareaRef?: Ref<HTMLTextAreaElement>;
  readonly onCaretChange?: (caret: number) => void;
  readonly onBeforeKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean | void;
  readonly onKeyUp?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onBlur?: (event: React.FocusEvent<HTMLTextAreaElement>) => void;
  readonly allowFollowUp?: boolean;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  /** Keeps focus while a send is being admitted. */
  readonly readOnly?: boolean;
  readonly minRows?: number;
  readonly className?: string;
}

export interface ActionToolbarProps {
  readonly sandboxMode?: SandboxMode;
  readonly defaultSandboxMode?: SandboxMode;
  readonly allowedSandboxModes?: readonly SandboxMode[];
  readonly sandboxDisabled?: boolean;
  readonly sandboxDisabledReason?: string;
  readonly onSandboxChange?: (mode: SandboxMode) => void;
  readonly skillsControl?: ReactNode;
  readonly model?: InputModel;
  readonly models?: readonly InputModel[];
  readonly recentModels?: readonly { provider: string; modelId: string }[];
  readonly providers?: readonly InputProvider[];
  readonly quotaConnections?: readonly QuotaConnection[];
  readonly onModelChange?: (model: InputModel, thinkingLevel: ThinkingLevel) => void;
  readonly thinkingLevel?: ThinkingLevel;
  readonly contextTokens?: number;
  readonly contextWindow?: number;
  readonly onSubmit: () => void;
  readonly onStop?: () => void;
  readonly onAttach?: () => void;
  readonly onSettings?: () => void;
  readonly canSubmit: boolean;
  readonly hasContent?: boolean;
  readonly isRunning?: boolean;
  readonly allowSubmitWhileRunning?: boolean;
  readonly isStopping?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
}

export interface CompositeInputProps extends Omit<
  ActionToolbarProps,
  "onSubmit" | "canSubmit" | "hasContent"
> {
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onChange?: (value: string) => void;
  /** Resolves when the harness admits the prompt. Rejection preserves the draft. */
  readonly cwd?: string;
  readonly workspaceId?: string | null;
  readonly threadId?: string | null;
  readonly openFiles?: readonly ComposerOpenFile[];
  readonly diffAvailable?: boolean;
  readonly onOpenDiff?: () => void;
  readonly onToggleTerminal?: () => void;
  readonly readActiveTerminalOutput?: () => string;
  readonly onCompact?: () => void | Promise<void>;
  readonly onNewChat?: () => void;
  readonly onOpenSkills?: () => void;
  readonly onOpenFile?: (request: { path: string; line?: number; endLine?: number }) => void;
  readonly onSubmit?: (
    text: string,
    images?: readonly ImageAttachment[],
    whenBusy?: InputMode,
  ) => void | Promise<void>;
  readonly inputQueueSupported?: boolean;
  readonly submitDisabled?: boolean;
  readonly placeholder?: string;
}
