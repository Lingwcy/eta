import {
  AUTODL_API_BASE_URL,
  AUTODL_GPU_SPECS,
  COMPUTE_PROVIDER_CAPABILITIES,
  ComputeError,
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

export interface AutoDLAdapterOptions {
  transport?: HttpTransport;
  timeoutMs?: number;
}

interface AutoDLEnvelope<T> {
  code?: string;
  msg?: string;
  data?: T;
}

interface AutoDLBalanceData {
  assets?: number;
  accumulate?: number;
  voucher_balance?: number;
}

interface AutoDLInstanceItem {
  uuid?: string;
  name?: string;
  status?: string;
  region_sign?: string;
  region_name?: string;
  gpu_spec_uuid?: string;
  req_gpu_amount?: number;
  started_at?: { Time?: string; Valid?: boolean };
}

interface AutoDLInstanceListData {
  list?: AutoDLInstanceItem[];
  max_page?: number;
  page_index?: number;
}

interface AutoDLSnapshotData {
  region_sign?: string;
  payg_price?: number;
  origin_pay_price?: number;
  snapshot_gpu_alias_name?: string;
  ssh_command?: string;
  proxy_host?: string;
  ssh_port?: number;
  jupyter_domain?: string;
  jupyter_token?: string;
  usage_info?: {
    mem_limit?: number;
    root_fs_total_size?: number;
    root_fs_used_size?: number;
    data_disk_total_size?: number;
    data_disk_used_size?: number;
  };
}

const MAX_LIST_PAGES = 5;
const MAX_SNAPSHOT_FANOUT = 10;
const BYTES_PER_GIB = 1024 ** 3;
const GPU_LABEL_BY_SPEC = new Map(AUTODL_GPU_SPECS.map((spec) => [spec.value, spec.label]));

function mapAutoDLStatus(raw: string | undefined): ComputeSessionStatus {
  const status = (raw ?? "").trim().toLowerCase();
  if (status === "running") return "running";
  if (
    status === "creating" ||
    status === "starting" ||
    status === "booting" ||
    status === "restarting"
  ) {
    return "starting";
  }
  if (status === "stopping") return "stopping";
  if (status === "shutdown" || status === "stopped" || status === "released") return "stopped";
  return "unknown";
}

function parseAutoDLHardware(snapshot: AutoDLSnapshotData): ComputeHardwareInfo {
  const usage = snapshot.usage_info;
  const memLimit = asFiniteNumber(usage?.mem_limit);
  const rootTotal = asFiniteNumber(usage?.root_fs_total_size);
  const rootUsed = asFiniteNumber(usage?.root_fs_used_size);
  const dataTotal = asFiniteNumber(usage?.data_disk_total_size);
  const dataUsed = asFiniteNumber(usage?.data_disk_used_size);
  const rootFree =
    rootTotal !== undefined && rootUsed !== undefined
      ? Math.max(0, rootTotal - rootUsed)
      : undefined;
  const dataFree =
    dataTotal !== undefined && dataUsed !== undefined
      ? Math.max(0, dataTotal - dataUsed)
      : undefined;
  const diskFreeBytes =
    rootFree !== undefined || dataFree !== undefined
      ? (rootFree ?? 0) + (dataFree ?? 0)
      : undefined;

  return {
    ...(snapshot.snapshot_gpu_alias_name ? { gpuName: snapshot.snapshot_gpu_alias_name } : {}),
    ...(memLimit && memLimit > 0 ? { ramTotalGb: round2(memLimit / BYTES_PER_GIB) } : {}),
    ...(diskFreeBytes !== undefined ? { diskFreeGb: round2(diskFreeBytes / BYTES_PER_GIB) } : {}),
    inspectedAt: Date.now(),
  };
}

function normalizeJupyterUrl(domain: string | undefined, token?: string): string | undefined {
  const trimmed = domain?.trim();
  if (!trimmed) return undefined;
  const base = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    return undefined;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    return undefined;
  }
  if (token?.trim()) {
    parsed.searchParams.set("token", token.trim());
  }
  const hadExplicitPath = /^https?:\/\/[^/?#]+\//i.test(base);
  const pathname = !hadExplicitPath && parsed.pathname === "/" ? "" : parsed.pathname;
  return `${parsed.origin}${pathname}${parsed.search}${parsed.hash}`;
}

export class AutoDLAdapter implements ComputeProviderAdapter {
  readonly provider = "autodl" as const;
  readonly capabilities = COMPUTE_PROVIDER_CAPABILITIES.autodl;
  readonly binaryPath = "";
  private readonly transport: HttpTransport;
  private readonly timeoutMs: number;
  private readonly sshTargets = new Map<string, { host: string; port: number }>();

  constructor(options: AutoDLAdapterOptions = {}) {
    this.transport = options.transport ?? nodeHttpTransport;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  private sshKey(accountId: string, uuid: string): string {
    return `${accountId}\0${uuid}`;
  }

  private requireAuth(account: StoredComputeAccount): { baseUrl: string; token: string } {
    const token = account.apiKey?.trim();
    if (!token) {
      throw new ComputeError(
        "InvalidInput",
        "AutoDL developer token is missing. Update the account and provide your token from the AutoDL console.",
      );
    }
    return {
      baseUrl: normalizeApiBaseUrl(account.apiBaseUrl, AUTODL_API_BASE_URL),
      token,
    };
  }

  private async call<T>(
    account: StoredComputeAccount,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const { baseUrl, token } = this.requireAuth(account);
    const envelope = await requestJson<AutoDLEnvelope<T>>(
      this.transport,
      {
        method,
        url: `${baseUrl}${path}`,
        headers: { Authorization: token },
        body,
        timeoutMs: this.timeoutMs,
        signal,
      },
      `AutoDL ${path}`,
    );
    if (!envelope || envelope.code !== "Success") {
      throw new ComputeError(
        "CommandFailed",
        `AutoDL ${path} failed${envelope?.msg ? `: ${envelope.msg}` : envelope?.code ? ` (${envelope.code})` : ""}`,
        envelope?.msg || envelope?.code,
      );
    }
    return envelope.data as T;
  }

  private async fetchSnapshot(
    account: StoredComputeAccount,
    instanceUuid: string,
    signal?: AbortSignal,
  ): Promise<AutoDLSnapshotData> {
    const data = await this.call<AutoDLSnapshotData>(
      account,
      "GET",
      "/api/v1/dev/instance/pro/snapshot",
      { instance_uuid: instanceUuid },
      signal,
    );
    if (data?.proxy_host && asFiniteNumber(data.ssh_port)) {
      this.sshTargets.set(this.sshKey(account.id, instanceUuid), {
        host: data.proxy_host,
        port: data.ssh_port!,
      });
    }
    return data ?? {};
  }

  async probe(): Promise<ComputeCliStatus> {
    return { available: true, version: "Pro API v1" };
  }

  async getUsage(account: StoredComputeAccount, signal?: AbortSignal): Promise<ComputeUsage> {
    const data = await this.call<AutoDLBalanceData>(
      account,
      "POST",
      "/api/v1/dev/wallet/balance",
      {},
      signal,
    );
    const assetsMilli = asFiniteNumber(data?.assets);
    const voucherMilli = asFiniteNumber(data?.voucher_balance);
    const balance = assetsMilli !== undefined ? round2(assetsMilli / 1000) : null;
    const rawParts: string[] = [];
    if (voucherMilli && voucherMilli > 0) {
      rawParts.push(`Voucher: ${(voucherMilli / 1000).toFixed(2)} CNY`);
    }
    return {
      balance,
      burnRatePerHour: null,
      estimatedHoursRemaining: null,
      baselineBalance: balance,
      spentSinceBaseline: null,
      currencyLabel: "CNY",
      ...(rawParts.length ? { rawText: rawParts.join(" · ") } : {}),
      checkedAt: Date.now(),
    };
  }

  async listSessions(
    account: StoredComputeAccount,
    signal?: AbortSignal,
  ): Promise<ComputeSession[]> {
    const items: AutoDLInstanceItem[] = [];
    for (let page = 1; page <= MAX_LIST_PAGES; page++) {
      const data = await this.call<AutoDLInstanceListData>(
        account,
        "POST",
        "/api/v1/dev/instance/pro/list",
        { page_index: page, page_size: 50 },
        signal,
      );
      const list = Array.isArray(data?.list) ? data.list : [];
      items.push(...list);
      const maxPage = asFiniteNumber(data?.max_page) ?? 1;
      if (page >= maxPage || list.length === 0) break;
    }

    const sessions = items
      .filter((item): item is AutoDLInstanceItem & { uuid: string } => Boolean(item.uuid))
      .map((item): ComputeSession => {
        const status = mapAutoDLStatus(item.status);
        const startedRaw = item.started_at?.Valid ? Date.parse(item.started_at.Time ?? "") : NaN;
        const specId = item.gpu_spec_uuid?.trim();
        const gpuLabel = specId ? (GPU_LABEL_BY_SPEC.get(specId) ?? specId) : undefined;
        const gpuCount = asFiniteNumber(item.req_gpu_amount) ?? 1;
        return {
          id: `${account.id}:${item.uuid}`,
          name: item.uuid,
          endpoint: item.uuid,
          provider: "autodl",
          accountId: account.id,
          status,
          accelerator: gpuLabel
            ? { kind: "gpu", variant: gpuLabel, ...(gpuCount > 1 ? { gpuCount } : {}) }
            : { kind: "gpu", ...(gpuCount > 1 ? { gpuCount } : {}) },
          ...(item.name?.trim() ? { machineShape: item.name.trim() } : {}),
          ...(item.region_name || item.region_sign
            ? { region: item.region_name || item.region_sign }
            : {}),
          ...(Number.isFinite(startedRaw) ? { startedAt: startedRaw } : {}),
        };
      });

    // Fetch live snapshot details (price/hr, SSH, Jupyter, usage) for running instances best-effort.
    const running = sessions.filter((s) => s.status === "running").slice(0, MAX_SNAPSHOT_FANOUT);
    await Promise.all(
      running.map(async (session) => {
        try {
          const snap = await this.fetchSnapshot(account, session.name, signal);
          const priceMilli = asFiniteNumber(snap.payg_price);
          if (priceMilli !== undefined && priceMilli >= 0) {
            session.hourlyCost = round2(priceMilli / 1000);
            session.costCurrency = "CNY";
          }
          if (snap.ssh_command?.trim()) session.sshCommand = snap.ssh_command.trim();
          const url = normalizeJupyterUrl(snap.jupyter_domain);
          if (url) session.url = url;
          session.hardware = parseAutoDLHardware(snap);
        } catch {
          // Keep the base instance row even if snapshot retrieval transiently fails.
        }
      }),
    );

    return sessions;
  }

  async createSession(
    account: StoredComputeAccount,
    input: CreateComputeSessionInput,
    signal?: AbortSignal,
  ): Promise<ComputeSession> {
    const imageUuid = input.image?.trim() || account.defaultImage?.trim();
    if (!imageUuid) {
      throw new ComputeError(
        "InvalidInput",
        "AutoDL requires an image UUID (e.g. 'base-image-l2t43iu6uk'). Set a default image on the account or pass it in launch options.",
      );
    }
    const gpuSpecUuid = input.gpu?.trim() || "v-48g";
    const gpuCount = Math.min(Math.max(1, Math.floor(asFiniteNumber(input.gpuCount) ?? 1)), 4);
    const expandDiskGb = Math.min(Math.max(0, Math.floor(asFiniteNumber(input.diskGb) ?? 0)), 500);
    const region = input.region?.trim() || account.defaultRegion?.trim();

    const uuid = await this.call<string>(
      account,
      "POST",
      "/api/v1/dev/instance/pro/create",
      {
        ...(region ? { data_center_list: [region] } : {}),
        req_gpu_amount: gpuCount,
        expand_system_disk_by_gb: expandDiskGb,
        gpu_spec_uuid: gpuSpecUuid,
        image_uuid: imageUuid,
        cuda_v_from: 118,
        ...(input.name?.trim() ? { instance_name: input.name.trim() } : {}),
      },
      signal,
    );
    if (!uuid || typeof uuid !== "string") {
      throw new ComputeError("CommandFailed", "AutoDL did not return an instance UUID.");
    }

    const now = Date.now();
    return {
      id: `${account.id}:${uuid}`,
      name: uuid,
      endpoint: uuid,
      provider: "autodl",
      accountId: account.id,
      status: "starting",
      accelerator: {
        kind: "gpu",
        variant: GPU_LABEL_BY_SPEC.get(gpuSpecUuid) ?? gpuSpecUuid,
        ...(gpuCount > 1 ? { gpuCount } : {}),
      },
      ...(input.name?.trim() ? { machineShape: input.name.trim() } : {}),
      ...(region ? { region } : {}),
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
      "POST",
      "/api/v1/dev/instance/pro/power_on",
      { instance_uuid: sessionName, payload: "gpu" },
      signal,
    );
  }

  async stopSession(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void> {
    // Power off preserves container data and stops GPU billing (never silently calls /release).
    await this.call(
      account,
      "POST",
      "/api/v1/dev/instance/pro/power_off",
      { instance_uuid: sessionName },
      signal,
    );
  }

  async restartKernel(): Promise<never> {
    throw new ComputeError(
      "InvalidInput",
      "AutoDL Pro API does not support in-place kernel restart. Stop and start the instance instead.",
    );
  }

  async getSessionUrl(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const snap = await this.fetchSnapshot(account, sessionName, signal);
    const url = normalizeJupyterUrl(snap.jupyter_domain, snap.jupyter_token);
    return url ?? "https://www.autodl.com/console/instance/list";
  }

  async execCode(): Promise<ComputeExecResult> {
    throw new ComputeError(
      "InvalidInput",
      "AutoDL Pro API does not expose remote code execution. Use the instance's SSH command or JupyterLab.",
    );
  }

  async uploadFile(): Promise<void> {
    throw new ComputeError(
      "InvalidInput",
      "AutoDL Pro API does not support direct file upload. Use SCP/SFTP with the instance's SSH command.",
    );
  }

  async downloadFile(): Promise<void> {
    throw new ComputeError(
      "InvalidInput",
      "AutoDL Pro API does not support direct file download. Use SCP/SFTP with the instance's SSH command.",
    );
  }

  async inspectHardware(
    account: StoredComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<ComputeHardwareInfo> {
    const snap = await this.fetchSnapshot(account, sessionName, signal);
    return parseAutoDLHardware(snap);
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
        `SSH endpoint for AutoDL instance '${sessionName}' is unavailable. Refresh while the instance is running first.`,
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
