import {
  COMPUTE_PROVIDER_CAPABILITIES,
  ComputeError,
  RUNPOD_API_BASE_URL,
  RUNPOD_GPU_OPTIONS,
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

export interface RunPodAdapterOptions {
  transport?: HttpTransport;
  timeoutMs?: number;
}

interface RunPodBalance {
  balanceAmount?: number;
  billingMode?: string;
}

interface RunPodSshEndpoint {
  host?: string;
  port?: number;
  username?: string;
  command?: string;
}

interface RunPodPod {
  id?: string;
  name?: string;
  status?: string;
  cost?: number;
  dataCenterId?: string | null;
  startedAt?: string | null;
  ports?: string[];
  gpu?: { id?: string; count?: number; memory?: number; vcpuCount?: number } | null;
  ssh?: { proxy?: RunPodSshEndpoint | null; direct?: RunPodSshEndpoint | null } | null;
  runtime?: {
    uptime?: number;
    gpus?: Array<{ util?: number; memoryUtil?: number }>;
  } | null;
}

interface RunPodListResponse {
  pods?: RunPodPod[];
  pagination?: { nextCursor?: string | null; hasNextPage?: boolean };
}

interface RunPodExecResponse {
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  truncated?: boolean;
  durationMs?: number;
}

const DEFAULT_RUNPOD_IMAGE = "runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04";
const MAX_LIST_PAGES = 5;
const GPU_LABEL_BY_ID = new Map(RUNPOD_GPU_OPTIONS.map((item) => [item.value, item.label]));

function mapRunPodStatus(raw: string | undefined): ComputeSessionStatus {
  switch ((raw ?? "").toUpperCase()) {
    case "RUNNING":
      return "running";
    case "PROVISIONING":
    case "STARTING":
      return "starting";
    case "EXITED":
    case "TERMINATED":
      return "stopped";
    default:
      return "unknown";
  }
}

function jupyterUrlForPod(pod: RunPodPod): string | undefined {
  if (!pod.id) return undefined;
  const hasJupyter = pod.ports?.some((entry) => entry === "8888/http" || entry.startsWith("8888/"));
  return hasJupyter ? `https://${pod.id}-8888.proxy.runpod.net` : undefined;
}

function parseHardwareFromPod(pod: RunPodPod): ComputeHardwareInfo {
  const ramGb = asFiniteNumber(pod.gpu?.memory);
  const firstGpuUtil = asFiniteNumber(pod.runtime?.gpus?.[0]?.util);
  return {
    ...(pod.gpu?.id ? { gpuName: pod.gpu.id } : {}),
    ...(ramGb !== undefined ? { ramTotalGb: round2(ramGb) } : {}),
    ...(firstGpuUtil !== undefined ? { gpuUtilizationPct: round2(firstGpuUtil) } : {}),
    inspectedAt: Date.now(),
  };
}

export class RunPodAdapter implements ComputeProviderAdapter {
  readonly provider = "runpod" as const;
  readonly capabilities = COMPUTE_PROVIDER_CAPABILITIES.runpod;
  readonly binaryPath = "";
  private readonly transport: HttpTransport;
  private readonly timeoutMs: number;
  private readonly sshTargets = new Map<string, { host: string; port: number; username: string }>();

  constructor(options: RunPodAdapterOptions = {}) {
    this.transport = options.transport ?? nodeHttpTransport;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  private sshKey(accountId: string, podId: string): string {
    return `${accountId}\0${podId}`;
  }

  private requireAuth(account: StoredComputeAccount): { baseUrl: string; token: string } {
    const token = account.apiKey?.trim();
    if (!token) {
      throw new ComputeError(
        "InvalidInput",
        "RunPod API key is missing. Update the account and provide your key from the RunPod console.",
      );
    }
    return {
      baseUrl: normalizeApiBaseUrl(account.apiBaseUrl, RUNPOD_API_BASE_URL),
      token,
    };
  }

  private call<T>(
    account: StoredComputeAccount,
    method: "GET" | "POST" | "DELETE",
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
      `RunPod ${path}`,
    );
  }

  private cacheSsh(accountId: string, pod: RunPodPod): void {
    const direct = pod.ssh?.direct;
    if (pod.id && direct?.host && asFiniteNumber(direct.port)) {
      this.sshTargets.set(this.sshKey(accountId, pod.id), {
        host: direct.host,
        port: direct.port!,
        username: direct.username || "root",
      });
    }
  }

  private toSession(account: StoredComputeAccount, pod: RunPodPod): ComputeSession {
    this.cacheSsh(account.id, pod);
    const id = pod.id!;
    const status = mapRunPodStatus(pod.status);
    const startedRaw = pod.startedAt ? Date.parse(pod.startedAt) : NaN;
    const cost = asFiniteNumber(pod.cost);
    const gpuId = pod.gpu?.id;
    const gpuCount = asFiniteNumber(pod.gpu?.count) ?? 1;
    const sshCommand = pod.ssh?.direct?.command ?? pod.ssh?.proxy?.command;
    const url = jupyterUrlForPod(pod);
    return {
      id: `${account.id}:${id}`,
      name: id,
      endpoint: id,
      provider: "runpod",
      accountId: account.id,
      status,
      accelerator: gpuId
        ? {
            kind: "gpu",
            variant: GPU_LABEL_BY_ID.get(gpuId) ?? gpuId,
            ...(gpuCount > 1 ? { gpuCount } : {}),
          }
        : { kind: "cpu" },
      ...(pod.name?.trim() ? { machineShape: pod.name.trim() } : {}),
      ...(pod.dataCenterId ? { region: pod.dataCenterId } : {}),
      ...(status === "running" && cost !== undefined && cost >= 0
        ? { hourlyCost: round2(cost), costCurrency: "USD" }
        : {}),
      ...(sshCommand ? { sshCommand } : {}),
      ...(url ? { url } : {}),
      ...(Number.isFinite(startedRaw) ? { startedAt: startedRaw } : {}),
      ...(pod.runtime ? { hardware: parseHardwareFromPod(pod) } : {}),
    };
  }

  async probe(): Promise<ComputeCliStatus> {
    return { available: true, version: "REST API v2" };
  }

  async getUsage(account: StoredComputeAccount, signal?: AbortSignal): Promise<ComputeUsage> {
    const data = await this.call<RunPodBalance>(
      account,
      "GET",
      "/billing/balance",
      undefined,
      signal,
    );
    const rawBalance = asFiniteNumber(data?.balanceAmount);
    const balance = rawBalance !== undefined ? round2(rawBalance) : null;
    return {
      balance,
      burnRatePerHour: null,
      estimatedHoursRemaining: null,
      baselineBalance: balance,
      spentSinceBaseline: null,
      currencyLabel: "USD",
      ...(data?.billingMode ? { rawText: data.billingMode } : {}),
      checkedAt: Date.now(),
    };
  }

  async listSessions(
    account: StoredComputeAccount,
    signal?: AbortSignal,
  ): Promise<ComputeSession[]> {
    const pods: RunPodPod[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const data = await this.call<RunPodListResponse>(
        account,
        "GET",
        `/pods${query}`,
        undefined,
        signal,
      );
      const batch = Array.isArray(data?.pods) ? data.pods : [];
      pods.push(...batch);
      if (!data?.pagination?.hasNextPage || !data.pagination.nextCursor) break;
      cursor = data.pagination.nextCursor;
    }

    return pods
      .filter(
        (pod): pod is RunPodPod & { id: string } =>
          Boolean(pod.id) && (pod.status ?? "").toUpperCase() !== "TERMINATED",
      )
      .map((pod) => this.toSession(account, pod));
  }

  async createSession(
    account: StoredComputeAccount,
    input: CreateComputeSessionInput,
    signal?: AbortSignal,
  ): Promise<ComputeSession> {
    const gpuId = input.gpu?.trim() || "NVIDIA GeForce RTX 4090";
    const gpuCount = Math.max(1, Math.floor(asFiniteNumber(input.gpuCount) ?? 1));
    const disk = Math.max(10, Math.floor(asFiniteNumber(input.diskGb) ?? 50));
    const image = input.image?.trim() || account.defaultImage?.trim() || DEFAULT_RUNPOD_IMAGE;
    const region = input.region?.trim() || account.defaultRegion?.trim();

    const created = await this.call<RunPodPod>(
      account,
      "POST",
      "/pods",
      {
        name: input.name?.trim() || "eta-pod",
        image,
        cloud: "SECURE",
        disk,
        ports: ["22/tcp", "8888/http"],
        startSsh: true,
        startJupyter: true,
        gpu: { id: gpuId, count: gpuCount },
        ...(region ? { dataCenterIds: [region] } : {}),
      },
      signal,
      60_000,
    );
    if (!created?.id) {
      throw new ComputeError("CommandFailed", "RunPod did not return a pod ID.");
    }
    return this.toSession(account, created);
  }

  async startSession(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.call(
      account,
      "POST",
      `/pods/${encodeURIComponent(sessionName)}/action`,
      { action: "start" },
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
      "POST",
      `/pods/${encodeURIComponent(sessionName)}/action`,
      { action: "stop" },
      signal,
    );
  }

  async restartKernel(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.call(
      account,
      "POST",
      `/pods/${encodeURIComponent(sessionName)}/action`,
      { action: "restart" },
      signal,
    );
  }

  async getSessionUrl(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const pod = await this.call<RunPodPod>(
      account,
      "GET",
      `/pods/${encodeURIComponent(sessionName)}`,
      undefined,
      signal,
    );
    this.cacheSsh(account.id, pod);
    return jupyterUrlForPod(pod) ?? "https://www.runpod.io/console/pods";
  }

  async execCode(
    account: StoredComputeAccount,
    sessionName: string,
    code: string,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<ComputeExecResult> {
    if (!code.trim()) {
      throw new ComputeError("InvalidInput", "Code to execute cannot be empty.");
    }
    // RunPod REST API v2 enforces timeoutSeconds in [1, 25].
    const timeoutSeconds = Math.min(
      Math.max(1, Math.round((asFiniteNumber(options.timeoutMs) ?? 20_000) / 1000)),
      25,
    );
    const res = await this.call<RunPodExecResponse>(
      account,
      "POST",
      `/pods/${encodeURIComponent(sessionName)}/exec`,
      {
        command: ["python3", "-c", code],
        timeoutSeconds,
      },
      options.signal,
      (timeoutSeconds + 5) * 1000,
    );
    const stderr = res.timedOut
      ? [res.stderr, `Command timed out after ${timeoutSeconds}s.`].filter(Boolean).join("\n")
      : (res.stderr ?? "");
    return {
      exitCode: res.exitCode ?? (res.timedOut ? 124 : 0),
      stdout: res.stdout ?? "",
      stderr,
      durationMs: asFiniteNumber(res.durationMs) ?? 0,
    };
  }

  async uploadFile(): Promise<void> {
    throw new ComputeError(
      "InvalidInput",
      "RunPod REST API v2 does not expose direct file upload. Use SCP/SFTP with the pod's direct SSH endpoint.",
    );
  }

  async downloadFile(): Promise<void> {
    throw new ComputeError(
      "InvalidInput",
      "RunPod REST API v2 does not expose direct file download. Use SCP/SFTP with the pod's direct SSH endpoint.",
    );
  }

  async inspectHardware(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<ComputeHardwareInfo> {
    const pod = await this.call<RunPodPod>(
      account,
      "GET",
      `/pods/${encodeURIComponent(sessionName)}`,
      undefined,
      signal,
    );
    this.cacheSsh(account.id, pod);
    const info = parseHardwareFromPod(pod);

    if ((pod.status ?? "").toUpperCase() === "RUNNING") {
      try {
        const res = await this.call<RunPodExecResponse>(
          account,
          "POST",
          `/pods/${encodeURIComponent(sessionName)}/exec`,
          {
            command: [
              "nvidia-smi",
              "--query-gpu=name,memory.total,memory.used,utilization.gpu",
              "--format=csv,noheader,nounits",
            ],
            timeoutSeconds: 10,
          },
          signal,
          15_000,
        );
        const line = res.stdout?.trim().split(/\r?\n/)[0];
        if (res.exitCode === 0 && line) {
          const [name, totalMb, usedMb, utilPct] = line.split(",").map((part) => part.trim());
          if (name) info.gpuName = name;
          const total = Number(totalMb);
          const used = Number(usedMb);
          const util = Number(utilPct);
          if (Number.isFinite(total) && total > 0) info.vramTotalGb = round2(total / 1024);
          if (Number.isFinite(used) && used >= 0) info.vramUsedGb = round2(used / 1024);
          if (Number.isFinite(util) && util >= 0) info.gpuUtilizationPct = round2(util);
        }
      } catch {
        // Fall back to pod metadata from GET /pods/{id}.
      }
    }

    return info;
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
        `Direct SSH endpoint for RunPod pod '${sessionName}' is unavailable. Ensure port 22/tcp is exposed and the pod is running, then refresh.`,
      );
    }
    return buildDirectSshTunnelArgs({
      host: target.host,
      port: target.port,
      username: target.username,
      localPort,
      remotePort,
    });
  }
}
