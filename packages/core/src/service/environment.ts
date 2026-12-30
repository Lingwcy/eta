import { Context, Layer } from "effect";
import { SandboxedExecutionEnv } from "../platform/sandbox/environment.ts";
import type { SandboxMode, SandboxPolicy } from "../shared/sandbox.ts";
import { sandboxModes } from "../shared/sandbox.ts";
import type { ExecutionEnv } from "@eta/agent/env";
import type { Extension } from "@eta/agent";
import type { CredentialStore, Models } from "@earendil-works/pi-ai";
import type { EtaSessionMetadata } from "../shared/sessions.ts";
import type { GitHubAdapter } from "../platform/github.ts";
import type { ComputerService } from "@eta/computer-use/service";
import type { BrowserService } from "@eta/browser-use/service";
import type { ComputeManager } from "@eta/compute";
import type { ExternalHarnessRegistry } from "@eta/harness";
import { SshExecutionEnv, type SshBinding } from "@eta/ssh";

export interface CoreEnvironment {
  readonly computer?: {
    service: ComputerService;
    enabled: () => boolean;
  };
  /** Controls the host's own browser tabs; absent where there is no window to show them. */
  readonly browser?: BrowserService;
  /** Whether someone can answer an agent's questions here; without it agents cannot ask any. */
  readonly questions?: boolean;
  readonly compute?: {
    manager: ComputeManager;
  };
  readonly plugins?: {
    extensions: () => readonly Extension[] | Promise<readonly Extension[]>;
    subscribe: (listener: () => void) => () => void;
  };
  readonly harnesses?: ExternalHarnessRegistry;
  readonly credentials?: {
    readonly store: CredentialStore;
    readonly subscribe?: (listener: () => void) => () => void;
  };
  readonly github?: GitHubAdapter;
  readonly userAgent: string;
  readonly authorizeScheduleWorkspace: (workspaceId: string) => Promise<void>;
  readonly shutdown: "preserve" | "abortForeground";
  readonly executionEnvironment: (
    cwd: string,
    policy: SandboxPolicy,
  ) => ExecutionEnv | Promise<ExecutionEnv>;
  readonly sshExecutionEnvironment: (
    binding: SshBinding,
    cwd?: string,
  ) => ExecutionEnv | Promise<ExecutionEnv>;
  readonly allowedSandboxModes: readonly SandboxMode[];
  readonly sandboxWorkerPath?: string;
  readonly codemodeAssets?: { worker: string; wasm: string };
  /** Where Eta creates managed worktrees; defaults to a sibling `<dataRoot>-worktrees` directory. */
  readonly worktreeRoot?: string;
  /** Host-managed persistent chat directories, outside protected application data. */
  readonly temporaryWorkspacesRoot?: string;
  /** Soft cap on open idle thread runtimes before least-recently-used idle runtimes are evicted. */
  readonly maxOpenRuntimes?: number;
  /** Minimum idle duration in milliseconds before an unsubscribed idle runtime may be evicted. */
  readonly idleEvictMs?: number;
  readonly extensions: (
    ref: EtaSessionMetadata,
    models: Models,
  ) => readonly Extension[] | Promise<readonly Extension[]>;
}

/** Environment capabilities belong to one host instance, never process-global defaults. */
export class CoreEnvironmentService extends Context.Service<
  CoreEnvironmentService,
  CoreEnvironment
>()("eta/core/service/CoreEnvironmentService") {
  static readonly layer = (options: Partial<CoreEnvironment> = {}) =>
    Layer.succeed(CoreEnvironmentService, {
      userAgent: options.userAgent ?? "eta",
      authorizeScheduleWorkspace: options.authorizeScheduleWorkspace ?? (async () => {}),
      github: options.github,
      computer: options.computer,
      browser: options.browser,
      questions: options.questions,
      compute: options.compute,
      plugins: options.plugins,
      harnesses: options.harnesses,
      credentials: options.credentials,
      shutdown: options.shutdown ?? "preserve",
      allowedSandboxModes: options.allowedSandboxModes ?? sandboxModes,
      sandboxWorkerPath: options.sandboxWorkerPath,
      codemodeAssets: options.codemodeAssets,
      ...(options.worktreeRoot ? { worktreeRoot: options.worktreeRoot } : {}),
      ...(options.temporaryWorkspacesRoot
        ? { temporaryWorkspacesRoot: options.temporaryWorkspacesRoot }
        : {}),
      ...(options.maxOpenRuntimes !== undefined
        ? { maxOpenRuntimes: options.maxOpenRuntimes }
        : {}),
      ...(options.idleEvictMs !== undefined ? { idleEvictMs: options.idleEvictMs } : {}),
      executionEnvironment:
        options.executionEnvironment ??
        ((_cwd, policy) =>
          SandboxedExecutionEnv.open(policy, { workerPath: options.sandboxWorkerPath })),
      sshExecutionEnvironment:
        options.sshExecutionEnvironment ??
        ((binding, cwd) => new SshExecutionEnv({ binding, ...(cwd ? { cwd } : {}) })),
      extensions: options.extensions ?? (() => []),
    });
}
