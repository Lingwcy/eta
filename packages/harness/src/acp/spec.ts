import type { ExternalHarnessId, HarnessModelSpec } from "../types.ts";
import type { AcpDialect } from "./dialects.ts";
import type { ChildSessionObserverFactory } from "./antigravity/support.ts";

/** The agent's own names for how much it may do without asking. */
export interface AcpModes {
  readonly plan?: string;
  readonly ask?: string;
  readonly edit?: string;
  /** Omitted when the agent has no such mode: Eta then approves each request itself. */
  readonly full?: string;
}

/** Everything needed to run one ACP agent. */
export interface AcpAgentSpec {
  readonly id: ExternalHarnessId;
  readonly name: string;
  readonly command: string;
  /** Install directories outside PATH, relative to the home directory. */
  readonly directories?: readonly string[];
  readonly args: (options: { full: boolean }) => readonly string[];
  /** `undefined` removes an inherited variable. */
  readonly env?: NodeJS.ProcessEnv;
  readonly minVersion?: string;
  readonly versionArgs?: readonly string[];
  /** What the user runs in a terminal to sign in. */
  readonly login: string;
  /** Only for agents whose `authenticate` never opens a browser. */
  readonly authMethod?: () => string;
  readonly modes?: AcpModes;
  /** Config options pinned for every turn, when the agent offers them. */
  readonly settings?: Readonly<Record<string, string>>;
  readonly dialect?: AcpDialect;
  /** Without one, models are read from a new session. */
  readonly listing?: {
    readonly args: readonly string[];
    readonly parse: (stdout: string) => HarnessModelSpec[];
  };
  readonly observeChildren?: ChildSessionObserverFactory;
  readonly supportsVideo?: boolean;
  /** Fail when a chosen effort or mode is not offered, instead of running without it. */
  readonly strict?: boolean;
}

/** Runs the agent on whatever model it is configured with. */
export const DEFAULT_MODEL_ID = "default";
