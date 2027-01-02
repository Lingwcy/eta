import {
  COMPUTE_PROVIDER_CAPABILITIES,
  ComputeError,
  VAST_API_BASE_URL,
  type ComputeCliStatus,
  type ComputeExecResult,
  type ComputeHardwareInfo,
  type ComputeProviderAdapter,
  type ComputeSession,
  type ComputeSessionStatus,
  type ComputeUsage,
  type CreateComputeSessionInput,
  type StoredComputeAccount,
} from "../types.ts";
import {
  asFiniteNumber,
  buildDirectSshTunnelArgs,
  nodeHttpTransport,
  normalizeApiBaseUrl,
  requestJson,
  round2,
  type HttpTransport,
} from "../http.ts";

export interface VastAdapterOptions {
  transport?: HttpTransport;
  timeoutMs?: number;
}

interface VastUserResponse {
  credit?: number;
  balance?: number;
  email?: string;
}

interface VastInstance {
  id?: number | string;
  label?: string | null;
  actual_status?: string | null;
  cur_state?: string | null;
  gpu_name?: string;
  num_gpus?: number;
  gpu_ram?: number;
  gpu_util?: number;
  cpu_ram?: number;
  disk_space?: number;
  disk_usage?: number;
  dph_total?: number;
  geolocation?: string | null;
  ssh_host?: string | null;
  ssh_port?: number | null;
  start_date?: number | null;
}

interface VastOffersResponse {
  offers?: Array<{ id?: number; gpu_name?: string; dph_total?: number }>;
}

interface VastCreateResponse {
  success?: boolean;
  new_contract?: number | string;
  msg?: string;
}

const DEFAULT_VAST_IMAGE = "pytorch/pytorch:2.4.0-cuda12.4-cudnn9-devel";

function mapVastStatus(raw: string | null | undefined): ComputeSessionStatus {
  const status = (raw ?? "").trim().toLowerCase();
  if (status === "running") return "running";
  if (
    status === "loading" ||
    status === "creating" ||
    status === "starting" ||
    status === "created"
  ) {
    return "starting";
  }
  if (status === "stopping") return "stopping";
  if (status === "exited" || status === "stopped" || status === "offline") return "stopped";
  return "unknown";
}

function parseHardwareFromInstance(instance: VastInstance): ComputeHardwareInfo {
  const vramMb = asFiniteNumber(instance.gpu_ram);
  const ramMb = asFiniteNumber(instance.cpu_ram);
  const util = asFiniteNumber(instance.gpu_util);
  const diskTotal = asFiniteNumber(instance.disk_space);
  const diskUsed = asFiniteNumber(instance.disk_usage);
  return {
    ...(instance.gpu_name ? { gpuName: instance.gpu_name } : {}),
    ...(vramMb !== undefined && vramMb > 0 ? { vramTotalGb: round2(vramMb / 1024) } : {}),
    ...(util !== undefined && util >= 0 ? { gpuUtilizationPct: round2(util) } : {}),
    ...(ramMb !== undefined && ramMb > 0 ? { ramTotalGb: round2(ramMb / 1024) } : {}),
    ...(diskTotal !== undefined
      ? { diskFreeGb: round2(Math.max(0, diskTotal - (diskUsed ?? 0))) }
      : {}),
    inspectedAt: Date.now(),
  };
}

export class VastAdapter implements ComputeProviderAdapter {
  readonly provider = "vast" as const;
  readonly capabilities = COMPUTE_PROVIDER_CAPABILITIES.vast;
  readonly binaryPath = "";
  private readonly transport: HttpTransport;
  private readonly timeoutMs: number;
  private readonly sshTargets = new Map<string, { host: string; port: number }>();

  constructor(options: VastAdapterOptions = {}) {
    this.transport = options.transport ?? nodeHttpTransport;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  private sshKey(accountId: string, instanceId: string): string {
    return `${accountId}\0${instanceId}`;
  }

  private requireAuth(account: StoredComputeAccount): { baseUrl: string; token: string } {
    const token = account.apiKey?.trim();
    if (!token) {
      throw new ComputeError(
        "InvalidInput",
        "Vast.ai API key is missing. Update the account and provide your key from the Vast.ai console.",
      );
    }
    return {
      baseUrl: normalizeApiBaseUrl(account.apiBaseUrl, VAST_API_BASE_URL),
      token,
    };
  }

  private call<T>(
    account: StoredComputeAccount,
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<T> {
    const { baseUrl, token } = this.requireAuth(account);
    return requestJson<T>(
      this.transport,
      {
        method,
        url: `${baseUrl}${path}`,
        headers: { Authorization: `Bearer ${token}` },
        body,
        timeoutMs: timeoutMs ?? this.timeoutMs,
        signal,
      },
      `Vast.ai ${path}`,
    );
  }

  private toSession(account: StoredComputeAccount, instance: VastInstance): ComputeSession {
    const id = String(instance.id);
    if (instance.ssh_host && asFiniteNumber(instance.ssh_port)) {
      this.sshTargets.set(this.sshKey(account.id, id), {
        host: instance.ssh_host,
        port: instance.ssh_port!,
      });
    }
    const status = mapVastStatus(instance.actual_status ?? instance.cur_state);
    const gpuCount = asFiniteNumber(instance.num_gpus) ?? 1;
    const cost = asFiniteNumber(instance.dph_total);
    const startedAt =
      asFiniteNumber(instance.start_date) !== undefined && instance.start_date! > 0
        ? Math.round(instance.start_date! * 1000)
        : undefined;
    const sshCommand =
      instance.ssh_host && asFiniteNumber(instance.ssh_port)
        ? `ssh -p ${instance.ssh_port} root@${instance.ssh_host}`
        : undefined;

    return {
      id: `${account.id}:${id}`,
      name: id,
      endpoint: id,
      provider: "vast",
      accountId: account.id,
      status,
      accelerator: instance.gpu_name
        ? { kind: "gpu", variant: instance.gpu_name, ...(gpuCount > 1 ? { gpuCount } : {}) }
        : { kind: "gpu", ...(gpuCount > 1 ? { gpuCount } : {}) },
      ...(instance.label?.trim() ? { machineShape: instance.label.trim() } : {}),
      ...(instance.geolocation?.trim() ? { region: instance.geolocation.trim() } : {}),
      ...(status === "running" && cost !== undefined && cost >= 0
        ? { hourlyCost: round2(cost), costCurrency: "USD" }
        : {}),
      ...(sshCommand ? { sshCommand } : {}),
      ...(startedAt ? { startedAt } : {}),
      hardware: parseHardwareFromInstance(instance),
    };
  }

  async probe(): Promise<ComputeCliStatus> {
    return { available: true, version: "REST API v0" };
  }

  async getUsage(account: StoredComputeAccount, signal?: AbortSignal): Promise<ComputeUsage> {
    const data = await this.call<VastUserResponse>(
      account,
      "GET",
      "/users/current/",
      undefined,
      signal,
    );
    const rawCredit = asFiniteNumber(data?.credit) ?? asFiniteNumber(data?.balance);
    const balance = rawCredit !== undefined ? round2(rawCredit) : null;
    return {
      balance,
      burnRatePerHour: null,
      estimatedHoursRemaining: null,
      baselineBalance: balance,
      spentSinceBaseline: null,
      currencyLabel: "USD",
      ...(data?.email ? { rawText: data.email } : {}),
      checkedAt: Date.now(),
    };
  }

  async listSessions(
    account: StoredComputeAccount,
    signal?: AbortSignal,
  ): Promise<ComputeSession[]> {
    const data = await this.call<{ instances?: VastInstance[] } | VastInstance[]>(
      account,
      "GET",
      "/instances/",
      undefined,
      signal,
    );
    const list = Array.isArray(data) ? data : Array.isArray(data?.instances) ? data.instances : [];
    return list
      .filter((item): item is VastInstance & { id: number | string } => item.id !== undefined)
      .map((item) => this.toSession(account, item));
  }

  async createSession(
    account: StoredComputeAccount,
    input: CreateComputeSessionInput,
    signal?: AbortSignal,
  ): Promise<ComputeSession> {
    const gpuName = input.gpu?.trim() || "RTX 4090";
    const gpuCount = Math.max(1, Math.floor(asFiniteNumber(input.gpuCount) ?? 1));
    const disk = Math.max(8, Math.floor(asFiniteNumber(input.diskGb) ?? 32));
    const image = input.image?.trim() || account.defaultImage?.trim() || DEFAULT_VAST_IMAGE;

    const query: Record<string, unknown> = {
      limit: 1,
      type: "on-demand",
      verified: { eq: true },
      rentable: { eq: true },
      rented: { eq: false },
      order: [["dph_total", "asc"]],
      gpu_name: { eq: gpuName },
      num_gpus: { eq: gpuCount },
    };
    if (input.minVramGb !== undefined && Number.isFinite(input.minVramGb) && input.minVramGb > 0) {
      query.gpu_ram = { gte: Math.round(input.minVramGb * 1024) };
    }

    const search = await this.call<VastOffersResponse>(account, "POST", "/bundles/", query, signal);
    const offer = search?.offers?.[0];
    if (!offer?.id) {
      throw new ComputeError(
        "HardwareMismatch",
        `No rentable verified Vast.ai offer found for ${gpuCount}× ${gpuName}.`,
      );
    }

    const created = await this.call<VastCreateResponse>(
      account,
      "PUT",
      `/asks/${encodeURIComponent(String(offer.id))}/`,
      {
        image,
        disk,
        runtype: "ssh",
        ...(input.name?.trim() ? { label: input.name.trim() } : {}),
      },
      signal,
      60_000,
    );
    if (created?.success === false || created?.new_contract === undefined) {
      throw new ComputeError(
        "CommandFailed",
        created?.msg || "Vast.ai did not return a contract ID.",
      );
    }

    const id = String(created.new_contract);
    const now = Date.now();
    return {
      id: `${account.id}:${id}`,
      name: id,
      endpoint: id,
      provider: "vast",
      accountId: account.id,
      status: "starting",
      accelerator: {
        kind: "gpu",
        variant: offer.gpu_name ?? gpuName,
        ...(gpuCount > 1 ? { gpuCount } : {}),
      },
      ...(input.name?.trim() ? { machineShape: input.name.trim() } : {}),
      ...(asFiniteNumber(offer.dph_total) !== undefined
        ? { hourlyCost: round2(offer.dph_total!), costCurrency: "USD" }
        : {}),
      startedAt: now,
      lastActivityAt: now,
    };
  }

  async startSession(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.call(
      account,
      "PUT",
      `/instances/${encodeURIComponent(sessionName)}/`,
      { state: "running" },
      signal,
    );
  }

  async stopSession(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.call(
      account,
      "PUT",
      `/instances/${encodeURIComponent(sessionName)}/`,
      { state: "stopped" },
      signal,
    );
  }

  async restartKernel(): Promise<never> {
    throw new ComputeError(
      "InvalidInput",
      "Vast.ai does not support in-place kernel restart. Stop and start the instance instead.",
    );
  }

  async getSessionUrl(): Promise<string> {
    return "https://cloud.vast.ai/instances/";
  }

  async execCode(): Promise<ComputeExecResult> {
    throw new ComputeError(
      "InvalidInput",
      "Vast.ai API does not expose remote code execution. Use the instance's SSH command.",
    );
  }

  async uploadFile(): Promise<void> {
    throw new ComputeError(
      "InvalidInput",
      "Vast.ai API does not support direct file upload. Use SCP/SFTP with the instance's SSH command.",
    );
  }

  async downloadFile(): Promise<void> {
    throw new ComputeError(
      "InvalidInput",
      "Vast.ai API does not support direct file download. Use SCP/SFTP with the instance's SSH command.",
    );
  }

  async inspectHardware(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<ComputeHardwareInfo> {
    const data = await this.call<{ instances?: VastInstance } | VastInstance>(
      account,
      "GET",
      `/instances/${encodeURIComponent(sessionName)}/`,
      undefined,
      signal,
    );
    const instance =
      data && typeof data === "object" && "instances" in data && data.instances
        ? data.instances
        : (data as VastInstance);
    this.toSession(account, { ...instance, id: instance.id ?? sessionName });
    return parseHardwareFromInstance(instance);
  }

  buildSshTunnelArgs(
    account: StoredComputeAccount,
    sessionName: string,
    localPort: number,
    remotePort: number,
  ): string[] {
    const target = this.sshTargets.get(this.sshKey(account.id, sessionName));
    if (!target) {
      throw new ComputeError(
        "TunnelFailed",
        `SSH endpoint for Vast.ai instance '${sessionName}' is unavailable. Refresh while the instance is running first.`,
      );
    }
    return buildDirectSshTunnelArgs({
      host: target.host,
      port: target.port,
      username: "root",
      localPort,
      remotePort,
    });
  }
}
