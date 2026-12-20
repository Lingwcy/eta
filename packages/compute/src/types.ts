/** Compute platforms with a registered adapter; add an entry here when adding a new adapter. */
export const COMPUTE_PROVIDERS = ["colab", "autodl", "runpod", "vast"] as const;

export type ComputeProviderId = (typeof COMPUTE_PROVIDERS)[number];

export type ComputeAuthStrategy = "oauth2" | "adc" | "token";

export type ComputeGpuVariant = "T4" | "L4" | "G4" | "A100" | "H100";

export type ComputeTpuVariant = "V5E1" | "V6E1";

export interface ComputeGpuOption {
  readonly value: string;
  readonly label: string;
}

export const COLAB_GPU_VARIANTS: readonly ComputeGpuVariant[] = [
  "T4",
  "L4",
  "G4",
  "A100",
  "H100",
] as const;

export const COLAB_TPU_VARIANTS: readonly ComputeTpuVariant[] = ["V5E1", "V6E1"] as const;

/** GPU spec UUIDs from AutoDL's Container Instance Pro API appendix. */
export const AUTODL_GPU_SPECS: readonly ComputeGpuOption[] = [
  { value: "v-48g", label: "RTX 4090 (48G)" },
  { value: "4090D", label: "RTX 4090D" },
  { value: "5090-p", label: "RTX 5090 (32G)" },
  { value: "v-48g-350w", label: "RTX 3090 (48G)" },
  { value: "v-32g-p", label: "RTX 4080(S) (32G)" },
  { value: "pro6000-p", label: "PRO 6000 (96G)" },
  { value: "h800", label: "H800 (80G)" },
] as const;

/** RunPod REST API v2 GPU type identifiers (`GET /v2/catalog/gpus`). */
export const RUNPOD_GPU_OPTIONS: readonly ComputeGpuOption[] = [
  { value: "NVIDIA GeForce RTX 4090", label: "RTX 4090" },
  { value: "NVIDIA L4", label: "L4" },
  { value: "NVIDIA L40S", label: "L40S" },
  { value: "NVIDIA A100 80GB PCIe", label: "A100 80G" },
  { value: "NVIDIA A100-SXM4-80GB", label: "A100 SXM 80G" },
  { value: "NVIDIA H100 80GB HBM3", label: "H100 SXM 80G" },
  { value: "NVIDIA H100 PCIe", label: "H100 PCIe" },
  { value: "NVIDIA H200", label: "H200" },
] as const;

/** Vast.ai marketplace GPU model names (`POST /api/v0/bundles`). */
export const VAST_GPU_OPTIONS: readonly ComputeGpuOption[] = [
  { value: "RTX 4090", label: "RTX 4090" },
  { value: "RTX 3090", label: "RTX 3090" },
  { value: "RTX 5090", label: "RTX 5090" },
  { value: "L40S", label: "L40S" },
  { value: "A100 SXM4", label: "A100 SXM4" },
  { value: "A100 PCIE", label: "A100 PCIe" },
  { value: "H100 SXM", label: "H100 SXM" },
  { value: "H100 PCIE", label: "H100 PCIe" },
] as const;

export const COLAB_PAY_URL = "https://colab.research.google.com/signup";
export const AUTODL_BILLING_URL = "https://www.autodl.com/console/account/wallet";
export const RUNPOD_BILLING_URL = "https://www.runpod.io/console/user/billing";
export const VAST_BILLING_URL = "https://cloud.vast.ai/billing/";

export const AUTODL_API_BASE_URL = "https://api.autodl.com";
export const RUNPOD_API_BASE_URL = "https://api.runpod.io/v2";
export const VAST_API_BASE_URL = "https://console.vast.ai/api/v0";

export interface ComputeProviderCapabilities {
  /** Whether the provider talks through a local CLI binary or an HTTP API. */
  readonly kind: "cli" | "api";
  /** Billing or quota unit label shown next to balances (e.g. "CU", "CNY", "USD"). */
  readonly currencyLabel: string;
  /** External billing / balance management URL. */
  readonly billingUrl: string;
  /** Default HTTP API host for API-based providers. */
  readonly defaultBaseUrl?: string;
  /** Supports powering a stopped instance back on. */
  readonly supportsStart: boolean;
  /** Supports restarting a kernel or container in place. */
  readonly supportsRestart: boolean;
  /** Supports remote code execution directly through the adapter. */
  readonly supportsExec: boolean;
  /** Supports direct file upload/download through the adapter. */
  readonly supportsFileTransfer: boolean;
  /** Supports opening local SSH port forwards through the adapter. */
  readonly supportsTunnels: boolean;
  /** Supports TPU runtimes. */
  readonly supportsTpu: boolean;
}

export const COMPUTE_PROVIDER_CAPABILITIES: Record<ComputeProviderId, ComputeProviderCapabilities> =
  {
    colab: {
      kind: "cli",
      currencyLabel: "CU",
      billingUrl: COLAB_PAY_URL,
      supportsStart: false,
      supportsRestart: true,
      supportsExec: true,
      supportsFileTransfer: true,
      supportsTunnels: true,
      supportsTpu: true,
    },
    autodl: {
      kind: "api",
      currencyLabel: "CNY",
      billingUrl: AUTODL_BILLING_URL,
      defaultBaseUrl: AUTODL_API_BASE_URL,
      supportsStart: true,
      supportsRestart: false,
      supportsExec: false,
      supportsFileTransfer: false,
      supportsTunnels: true,
      supportsTpu: false,
    },
    runpod: {
      kind: "api",
      currencyLabel: "USD",
      billingUrl: RUNPOD_BILLING_URL,
      defaultBaseUrl: RUNPOD_API_BASE_URL,
      supportsStart: true,
      supportsRestart: true,
      supportsExec: true,
      supportsFileTransfer: false,
      supportsTunnels: true,
      supportsTpu: false,
    },
    vast: {
      kind: "api",
      currencyLabel: "USD",
      billingUrl: VAST_BILLING_URL,
      defaultBaseUrl: VAST_API_BASE_URL,
      supportsStart: true,
      supportsRestart: false,
      supportsExec: false,
      supportsFileTransfer: false,
      supportsTunnels: true,
      supportsTpu: false,
    },
  };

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

export function isComputeProviderId(value: unknown): value is ComputeProviderId {
  return typeof value === "string" && (COMPUTE_PROVIDERS as readonly string[]).includes(value);
}

export interface ComputeAccelerator {
  kind: "cpu" | "gpu" | "tpu";
  variant?: string;
  gpuCount?: number;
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
  /** True when an API key/token is persisted for this account (the secret itself is never exposed in snapshots). */
  hasApiKey?: boolean;
  apiBaseUrl?: string;
  defaultImage?: string;
  defaultRegion?: string;
  connected: boolean;
  lastCheckedAt?: number;
  lastError?: string;
  costGuard: ComputeCostGuardPolicy;
}

/** Internal account record including the persisted API token/key. Never return directly from snapshot(). */
export interface StoredComputeAccount extends ComputeAccount {
  apiKey?: string;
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
  /** Canonical session identifier accepted by the provider adapter and tool calls. */
  name: string;
  /** Underlying provider endpoint/instance ID when distinct from `name`. */
  endpoint?: string;
  provider: ComputeProviderId;
  accountId: string;
  status: ComputeSessionStatus;
  accelerator: ComputeAccelerator;
  machineShape?: string;
  region?: string;
  hourlyCost?: number;
  costCurrency?: string;
  sshCommand?: string;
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
  apiKey?: string;
  apiBaseUrl?: string;
  defaultImage?: string;
  defaultRegion?: string;
}

export interface UpdateComputeAccountInput {
  accountId: string;
  label?: string;
  authStrategy?: ComputeAuthStrategy;
  configPath?: string;
  oauthConfigPath?: string | null;
  apiKey?: string | null;
  apiBaseUrl?: string | null;
  defaultImage?: string | null;
  defaultRegion?: string | null;
}

export interface CreateComputeSessionInput {
  accountId?: string;
  name?: string;
  /** Provider-specific GPU variant/spec ID (e.g. "L4", "v-48g", "NVIDIA GeForce RTX 4090", "RTX 4090"). */
  gpu?: string;
  tpu?: ComputeTpuVariant;
  highMem?: boolean;
  /** Number of GPUs for multi-GPU cloud providers (defaults to 1). */
  gpuCount?: number;
  /** Container image tag or provider image UUID (e.g. AutoDL `image_uuid`). */
  image?: string;
  /** Container disk size or system disk expansion in GB. */
  diskGb?: number;
  /** Preferred region or datacenter identifier. */
  region?: string;
  /** Minimum GPU VRAM in GB. */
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
  providerStatuses?: Record<string, ComputeCliStatus>;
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
  readonly capabilities: ComputeProviderCapabilities;
  readonly binaryPath: string;
  probe(): Promise<ComputeCliStatus>;
  getUsage(account: StoredComputeAccount, signal?: AbortSignal): Promise<ComputeUsage>;
  listSessions(account: StoredComputeAccount, signal?: AbortSignal): Promise<ComputeSession[]>;
  createSession(
    account: StoredComputeAccount,
    input: CreateComputeSessionInput,
    signal?: AbortSignal,
  ): Promise<ComputeSession>;
  startSession?(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void>;
  stopSession(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void>;
  restartKernel(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void>;
  getSessionUrl(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<string>;
  execCode(
    account: StoredComputeAccount,
    sessionName: string,
    code: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<ComputeExecResult>;
  uploadFile(
    account: StoredComputeAccount,
    sessionName: string,
    localPath: string,
    remotePath: string,
    signal?: AbortSignal,
  ): Promise<void>;
  downloadFile(
    account: StoredComputeAccount,
    sessionName: string,
    remotePath: string,
    localPath: string,
    signal?: AbortSignal,
  ): Promise<void>;
  inspectHardware(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<ComputeHardwareInfo>;
  buildSshProxyCommand?(account: StoredComputeAccount, sessionName: string): string;
  /** Optional provider-specific argv for `ssh` when forwarding a local port to a remote port. */
  buildSshTunnelArgs?(
    account: StoredComputeAccount,
    sessionName: string,
    localPort: number,
    remotePort: number,
  ): string[];
}
