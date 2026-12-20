/** Compute platforms with a registered adapter; add an entry here when adding a new adapter. */
export const COMPUTE_PROVIDERS = ["colab"] as const;

export type ComputeProviderId = (typeof COMPUTE_PROVIDERS)[number];

export type ComputeAuthStrategy = "oauth2" | "adc";

export type ComputeGpuVariant = "T4" | "L4" | "G4" | "A100" | "H100";

export type ComputeTpuVariant = "V5E1" | "V6E1";

export const COLAB_GPU_VARIANTS: readonly ComputeGpuVariant[] = [
  "T4",
  "L4",
  "G4",
  "A100",
  "H100",
] as const;

export const COLAB_TPU_VARIANTS: readonly ComputeTpuVariant[] = ["V5E1", "V6E1"] as const;

export const COLAB_PAY_URL = "https://colab.research.google.com/signup";

/** Read an own property safely from an ID-keyed dictionary (prevents prototype lookups). */
export function getOwn<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string | null | undefined,
): T | undefined {
  if (!record || !key) return undefined;
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/** Create a prototype-free dictionary suitable for arbitrary external IDs. */
export function createDictionary<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

export interface ComputeAccelerator {
  kind: "cpu" | "gpu" | "tpu";
  variant?: string;
  highMem?: boolean;
}

export interface ComputeHardwareInfo {
  gpuName?: string;
  vramTotalGb?: number;
  vramUsedGb?: number;
  gpuUtilizationPct?: number;
  ramTotalGb?: number;
  diskFreeGb?: number;
  inspectedAt: number;
}

export interface ComputeCostGuardPolicy {
  enabled: boolean;
  pollIntervalSec: number;
  balanceFloorCu: number | null;
  sessionSpendCapCu: number | null;
  maxRuntimeMinutes: number | null;
  idleStopMinutes: number | null;
}

export const DEFAULT_COST_GUARD_POLICY: ComputeCostGuardPolicy = {
  enabled: false,
  pollIntervalSec: 60,
  balanceFloorCu: 5,
  sessionSpendCapCu: null,
  maxRuntimeMinutes: 240,
  idleStopMinutes: 45,
};

export interface ComputeGuardEvent {
  id: string;
  accountId: string;
  sessionName?: string;
  severity: "info" | "warning" | "action";
  rule: "balance_floor" | "spend_cap" | "max_runtime" | "idle_stop" | "check";
  message: string;
  timestamp: number;
}

export interface ComputeAccount {
  id: string;
  provider: ComputeProviderId;
  label: string;
  authStrategy: ComputeAuthStrategy;
  configPath: string;
  oauthConfigPath?: string;
  connected: boolean;
  lastCheckedAt?: number;
  lastError?: string;
  costGuard: ComputeCostGuardPolicy;
}

export interface ComputeUsage {
  balance: number | null;
  burnRatePerHour: number | null;
  estimatedHoursRemaining: number | null;
  baselineBalance: number | null;
  spentSinceBaseline: number | null;
  currencyLabel: string;
  rawText?: string;
  checkedAt: number;
}

export type ComputeSessionStatus = "running" | "starting" | "stopping" | "stopped" | "unknown";

export interface ComputeSession {
  id: string;
  /** Canonical CLI session name accepted by `colab -s <name>` and tool calls. */
  name: string;
  /** Underlying Colab backend endpoint ID when reported by CLI (e.g. gpu-l4-s-...). */
  endpoint?: string;
  provider: ComputeProviderId;
  accountId: string;
  status: ComputeSessionStatus;
  accelerator: ComputeAccelerator;
  machineShape?: string;
  url?: string;
  startedAt?: number;
  lastActivityAt?: number;
  hardware?: ComputeHardwareInfo;
  provisionAttempts?: number;
  rawText?: string;
}

export interface ComputeTunnel {
  id: string;
  accountId: string;
  sessionName: string;
  localHost: string;
  localPort: number;
  remotePort: number;
  status: "starting" | "active" | "stopped" | "error";
  url: string;
  startedAt: number;
  lastError?: string;
  logs: readonly string[];
}

export interface ComputePluginParameter {
  key: string;
  label: string;
  description?: string;
  type: "string" | "number" | "boolean" | "select";
  required?: boolean;
  defaultValue?: string | number | boolean;
  placeholder?: string;
  options?: readonly string[];
}

export interface ComputePluginManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  category: "model-serving" | "workspace" | "diagnostics" | "custom";
  builtin: boolean;
  parameters: readonly ComputePluginParameter[];
  defaultRemotePort?: number;
  scriptTemplate?: string;
}

export interface ComputePluginRun {
  id: string;
  pluginId: string;
  pluginName: string;
  accountId: string;
  sessionName: string;
  status: "running" | "succeeded" | "failed";
  startedAt: number;
  finishedAt?: number;
  output: string;
  error?: string;
  forwardedUrl?: string;
  tunnelId?: string;
}

export interface ComputeSwitchImpact {
  fromAccountId: string | null;
  toAccountId: string;
  activeSessionCount: number;
  activeTunnelCount: number;
  runningPluginCount: number;
  costGuardEnabled: boolean;
  affectedSessions: readonly string[];
}

export interface AddComputeAccountInput {
  provider: ComputeProviderId;
  label: string;
  authStrategy?: ComputeAuthStrategy;
  configPath?: string;
  oauthConfigPath?: string;
}

export interface UpdateComputeAccountInput {
  accountId: string;
  label?: string;
  authStrategy?: ComputeAuthStrategy;
  configPath?: string;
  oauthConfigPath?: string | null;
}

export interface CreateComputeSessionInput {
  accountId?: string;
  name?: string;
  gpu?: ComputeGpuVariant;
  tpu?: ComputeTpuVariant;
  highMem?: boolean;
  /** Minimum GPU VRAM in GB. If allocated GPU is smaller, release and retry. */
  minVramGb?: number;
  /** Maximum allocation retries when hardware does not meet minVramGb. Defaults to 3. */
  maxRetries?: number;
}

export interface ComputeExecInput {
  accountId?: string;
  /** Optional when exactly one active session exists on the account. */
  sessionName?: string;
  code: string;
  timeoutMs?: number;
}

export interface ComputeExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface ComputeFileTransferInput {
  accountId?: string;
  /** Optional when exactly one active session exists on the account. */
  sessionName?: string;
  localPath: string;
  remotePath: string;
}

export interface CreateComputeTunnelInput {
  accountId?: string;
  /** Optional when exactly one active session exists on the account. */
  sessionName?: string;
  localPort: number;
  remotePort: number;
}

export interface RunComputePluginInput {
  accountId?: string;
  /** Optional when exactly one active session exists on the account. */
  sessionName?: string;
  pluginId: string;
  params: Record<string, string | number | boolean>;
  autoForwardPort?: boolean;
  localPort?: number;
}

export interface SaveCustomPluginInput {
  id?: string;
  name: string;
  description: string;
  category?: "model-serving" | "workspace" | "diagnostics" | "custom";
  defaultRemotePort?: number;
  scriptTemplate: string;
  parameters?: readonly ComputePluginParameter[];
}

export interface ComputeCliStatus {
  available: boolean;
  path?: string;
  version?: string;
  error?: string;
}

export interface ComputeSnapshot {
  cli: ComputeCliStatus;
  accounts: readonly ComputeAccount[];
  activeAccountId: string | null;
  usage: Record<string, ComputeUsage>;
  sessions: Record<string, ComputeSession[]>;
  tunnels: readonly ComputeTunnel[];
  plugins: readonly ComputePluginManifest[];
  pluginRuns: readonly ComputePluginRun[];
  guardEvents: readonly ComputeGuardEvent[];
  errors: Record<string, string>;
  updatedAt: number;
}

export type ComputeErrorCode =
  | "CliUnavailable"
  | "InvalidInput"
  | "AccountNotFound"
  | "SessionNotFound"
  | "HardwareMismatch"
  | "TunnelFailed"
  | "PluginNotFound"
  | "CommandFailed"
  | "Timeout"
  | "StorageCorrupt";

export class ComputeError extends Error {
  readonly code: ComputeErrorCode;
  readonly diagnostic?: string;

  constructor(code: ComputeErrorCode, message: string, diagnostic?: string) {
    super(message);
    this.name = "ComputeError";
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

export interface ComputeProviderAdapter {
  readonly provider: ComputeProviderId;
  readonly binaryPath: string;
  probe(): Promise<ComputeCliStatus>;
  getUsage(account: ComputeAccount, signal?: AbortSignal): Promise<ComputeUsage>;
  listSessions(account: ComputeAccount, signal?: AbortSignal): Promise<ComputeSession[]>;
  createSession(
    account: ComputeAccount,
    input: CreateComputeSessionInput,
    signal?: AbortSignal,
  ): Promise<ComputeSession>;
  stopSession(account: ComputeAccount, sessionName: string, signal?: AbortSignal): Promise<void>;
  restartKernel(account: ComputeAccount, sessionName: string, signal?: AbortSignal): Promise<void>;
  getSessionUrl(
    account: ComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<string>;
  execCode(
    account: ComputeAccount,
    sessionName: string,
    code: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<ComputeExecResult>;
  uploadFile(
    account: ComputeAccount,
    sessionName: string,
    localPath: string,
    remotePath: string,
    signal?: AbortSignal,
  ): Promise<void>;
  downloadFile(
    account: ComputeAccount,
    sessionName: string,
    remotePath: string,
    localPath: string,
    signal?: AbortSignal,
  ): Promise<void>;
  inspectHardware(
    account: ComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<ComputeHardwareInfo>;
  buildSshProxyCommand(account: ComputeAccount, sessionName: string): string;
}
