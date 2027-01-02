import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { AutoDLAdapter } from "../src/autodl/adapter.ts";
import { ColabAdapter } from "../src/colab/adapter.ts";
import { evaluateCostGuard } from "../src/guard.ts";
import type { HttpJsonRequest, HttpJsonResponse, HttpTransport } from "../src/http.ts";
import { RunPodAdapter } from "../src/runpod/adapter.ts";
import { ComputeManager } from "../src/service.ts";
import { ComputeAccountStore } from "../src/store.ts";
import { TunnelManager } from "../src/tunnels.ts";
import {
  ComputeError,
  DEFAULT_COST_GUARD_POLICY,
  type StoredComputeAccount,
} from "../src/types.ts";
import { VastAdapter } from "../src/vast/adapter.ts";

function json(body: unknown, status = 200): HttpJsonResponse {
  return { status, text: JSON.stringify(body) };
}

function autodlAccount(overrides: Partial<StoredComputeAccount> = {}): StoredComputeAccount {
  return {
    id: "autodl-1",
    provider: "autodl",
    label: "AutoDL Main",
    authStrategy: "token",
    configPath: "https://api.autodl.com",
    apiKey: "adl-secret-token",
    hasApiKey: true,
    connected: false,
    costGuard: { ...DEFAULT_COST_GUARD_POLICY },
    ...overrides,
  };
}

function runpodAccount(overrides: Partial<StoredComputeAccount> = {}): StoredComputeAccount {
  return {
    id: "runpod-1",
    provider: "runpod",
    label: "RunPod Main",
    authStrategy: "token",
    configPath: "https://api.runpod.io/v2",
    apiKey: "rp-secret-key",
    hasApiKey: true,
    connected: false,
    costGuard: { ...DEFAULT_COST_GUARD_POLICY },
    ...overrides,
  };
}

function vastAccount(overrides: Partial<StoredComputeAccount> = {}): StoredComputeAccount {
  return {
    id: "vast-1",
    provider: "vast",
    label: "Vast Main",
    authStrategy: "token",
    configPath: "https://console.vast.ai/api/v0",
    apiKey: "vast-secret-key",
    hasApiKey: true,
    connected: false,
    costGuard: { ...DEFAULT_COST_GUARD_POLICY },
    ...overrides,
  };
}

describe("AutoDLAdapter", () => {
  it("uses raw Authorization token, converts milli-CNY balances, and reads GET snapshot details", async () => {
    const calls: HttpJsonRequest[] = [];
    const transport: HttpTransport = async (req) => {
      calls.push(req);
      if (req.url.endsWith("/api/v1/dev/wallet/balance")) {
        return json({ code: "Success", data: { assets: 123450, voucher_balance: 5000 }, msg: "" });
      }
      if (req.url.endsWith("/api/v1/dev/instance/pro/list")) {
        return json({
          code: "Success",
          data: {
            list: [
              {
                uuid: "pro-abc123",
                name: "Train 4090",
                status: "running",
                region_name: "西北区",
                gpu_spec_uuid: "v-48g",
                req_gpu_amount: 2,
                started_at: { Time: "2026-12-20T10:00:00+08:00", Valid: true },
              },
              {
                uuid: "pro-stopped",
                name: "Idle Box",
                status: "shutdown",
                gpu_spec_uuid: "h800",
                req_gpu_amount: 1,
              },
            ],
            page_index: 1,
            max_page: 1,
          },
        });
      }
      if (req.url.endsWith("/api/v1/dev/instance/pro/snapshot")) {
        expect(req.method).toBe("GET");
        expect(req.body).toEqual({ instance_uuid: "pro-abc123" });
        return json({
          code: "Success",
          data: {
            payg_price: 2580,
            snapshot_gpu_alias_name: "RTX 4090",
            proxy_host: "connect.westc.gpuhub.com",
            ssh_port: 34222,
            ssh_command: "ssh -p 34222 root@connect.westc.gpuhub.com",
            jupyter_domain: "a1-abc.autodl.com:8443",
            jupyter_token: "jup-tok",
            usage_info: {
              mem_limit: 64 * 1024 ** 3,
              root_fs_total_size: 30 * 1024 ** 3,
              root_fs_used_size: 10 * 1024 ** 3,
              data_disk_total_size: 50 * 1024 ** 3,
              data_disk_used_size: 5 * 1024 ** 3,
            },
          },
        });
      }
      return json({ code: "NotFound", msg: "unexpected" }, 404);
    };

    const adapter = new AutoDLAdapter({ transport });
    const account = autodlAccount();
    const usage = await adapter.getUsage(account);
    expect(usage.balance).toBe(123.45);
    expect(usage.currencyLabel).toBe("CNY");
    expect(usage.rawText).toContain("5.00 CNY");
    expect(calls[0]?.headers?.Authorization).toBe("adl-secret-token");

    const sessions = await adapter.listSessions(account);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      name: "pro-abc123",
      status: "running",
      machineShape: "Train 4090",
      region: "西北区",
      hourlyCost: 2.58,
      costCurrency: "CNY",
      sshCommand: "ssh -p 34222 root@connect.westc.gpuhub.com",
      url: "https://a1-abc.autodl.com:8443",
      accelerator: { kind: "gpu", variant: "RTX 4090 (48G)", gpuCount: 2 },
    });
    expect(sessions[0]?.hardware?.ramTotalGb).toBe(64);
    expect(sessions[0]?.hardware?.diskFreeGb).toBe(65);
    expect(sessions[1]?.status).toBe("stopped");

    const tunnelArgs = adapter.buildSshTunnelArgs(account, "pro-abc123", 8080, 6006);
    expect(tunnelArgs).toContain("34222");
    expect(tunnelArgs).toContain("127.0.0.1:8080:127.0.0.1:6006");
    expect(tunnelArgs.at(-1)).toBe("root@connect.westc.gpuhub.com");

    const url = await adapter.getSessionUrl(account, "pro-abc123");
    expect(url).toBe("https://a1-abc.autodl.com:8443?token=jup-tok");
  });

  it("requires an image UUID on create and calls power_on/power_off safely", async () => {
    const calls: HttpJsonRequest[] = [];
    const transport: HttpTransport = async (req) => {
      calls.push(req);
      if (req.url.endsWith("/create")) return json({ code: "Success", data: "pro-new1" });
      return json({ code: "Success", data: null });
    };
    const adapter = new AutoDLAdapter({ transport });

    await expect(adapter.createSession(autodlAccount(), { gpu: "v-48g" })).rejects.toMatchObject({
      code: "InvalidInput",
    });

    const created = await adapter.createSession(
      autodlAccount({ defaultImage: "base-image-l2t43iu6uk", defaultRegion: "westDC3" }),
      { name: "job", gpu: "h800", gpuCount: 2, diskGb: 100 },
    );
    expect(created.name).toBe("pro-new1");
    expect(calls[0]?.body).toMatchObject({
      gpu_spec_uuid: "h800",
      image_uuid: "base-image-l2t43iu6uk",
      req_gpu_amount: 2,
      expand_system_disk_by_gb: 100,
      data_center_list: ["westDC3"],
      instance_name: "job",
    });

    await adapter.startSession(autodlAccount(), "pro-new1");
    expect(calls[1]?.url).toContain("/power_on");
    expect(calls[1]?.body).toEqual({ instance_uuid: "pro-new1", payload: "gpu" });

    await adapter.stopSession(autodlAccount(), "pro-new1");
    expect(calls[2]?.url).toContain("/power_off");
    expect(calls[2]?.url).not.toContain("/release");
  });

  it("surfaces API business errors cleanly", async () => {
    const adapter = new AutoDLAdapter({
      transport: async () => json({ code: "AuthFailed", msg: "invalid token" }),
    });
    await expect(adapter.getUsage(autodlAccount())).rejects.toMatchObject({
      code: "CommandFailed",
      message: expect.stringContaining("invalid token"),
    });
  });
});

describe("RunPodAdapter", () => {
  it("lists pods across cursor pages, filters terminated, clamps exec timeout, and builds direct SSH tunnel args", async () => {
    const calls: HttpJsonRequest[] = [];
    const transport: HttpTransport = async (req) => {
      calls.push(req);
      if (req.url.endsWith("/billing/balance")) {
        return json({ balanceAmount: 42.185, billingMode: "PREPAID" });
      }
      if (req.url.endsWith("/pods")) {
        return json({
          pods: [
            {
              id: "pod-run",
              name: "train-pod",
              status: "RUNNING",
              cost: 0.44,
              dataCenterId: "US-TX-3",
              ports: ["22/tcp", "8888/http"],
              gpu: { id: "NVIDIA GeForce RTX 4090", count: 1, memory: 62 },
              ssh: {
                direct: {
                  host: "213.173.108.12",
                  port: 17445,
                  username: "root",
                  command: "ssh root@213.173.108.12 -p 17445",
                },
              },
            },
            {
              id: "pod-gone",
              name: "deleted",
              status: "TERMINATED",
              cost: 0.44,
            },
          ],
          pagination: { nextCursor: "page2", hasNextPage: true },
        });
      }
      if (req.url.includes("/pods?cursor=page2")) {
        return json({
          pods: [
            {
              id: "pod-stop",
              name: "stopped-pod",
              status: "EXITED",
              cost: 0.79,
              gpu: { id: "NVIDIA L4", count: 1 },
            },
          ],
          pagination: { nextCursor: null, hasNextPage: false },
        });
      }
      if (req.url.endsWith("/pods/pod-run/exec")) {
        return json({
          stdout: "ok\n",
          stderr: "",
          exitCode: 0,
          timedOut: false,
          truncated: false,
          durationMs: 120,
        });
      }
      if (req.url.endsWith("/pods/pod-stop/action")) {
        return json({ id: "pod-stop", status: "STARTING" });
      }
      return json({ error: "not found" }, 404);
    };

    const adapter = new RunPodAdapter({ transport });
    const account = runpodAccount();

    const usage = await adapter.getUsage(account);
    expect(usage.balance).toBe(42.19);
    expect(usage.currencyLabel).toBe("USD");
    expect(calls[0]?.headers?.Authorization).toBe("Bearer rp-secret-key");

    const sessions = await adapter.listSessions(account);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      name: "pod-run",
      status: "running",
      hourlyCost: 0.44,
      url: "https://pod-run-8888.proxy.runpod.net",
      region: "US-TX-3",
    });
    expect(sessions[1]).toMatchObject({ name: "pod-stop", status: "stopped" });
    // Exited pods must not contribute hourly compute burn rate.
    expect(sessions[1]?.hourlyCost).toBeUndefined();

    const execRes = await adapter.execCode(account, "pod-run", "print('ok')", {
      timeoutMs: 120_000,
    });
    expect(execRes).toMatchObject({ exitCode: 0, stdout: "ok\n", durationMs: 120 });
    const execReq = calls.find((c) => c.url.endsWith("/exec"));
    expect(execReq?.body).toMatchObject({
      command: ["python3", "-c", "print('ok')"],
      timeoutSeconds: 25,
    });

    await adapter.startSession(account, "pod-stop");
    expect(calls.at(-1)?.body).toEqual({ action: "start" });

    const args = adapter.buildSshTunnelArgs(account, "pod-run", 9000, 8888);
    expect(args).toContain("17445");
    expect(args.at(-1)).toBe("root@213.173.108.12");
  });
});

describe("VastAdapter", () => {
  it("reads balance and instances, searches bundles by min VRAM, and rents via asks", async () => {
    const calls: HttpJsonRequest[] = [];
    const transport: HttpTransport = async (req) => {
      calls.push(req);
      if (req.url.endsWith("/users/current/")) {
        return json({ credit: 18.75, email: "user@example.com" });
      }
      if (req.url.endsWith("/instances/")) {
        return json({
          instances: [
            {
              id: 987654,
              label: "eval-4090",
              actual_status: "running",
              gpu_name: "RTX 4090",
              num_gpus: 1,
              gpu_ram: 24576,
              cpu_ram: 65536,
              disk_space: 40,
              disk_usage: 12,
              dph_total: 0.36,
              geolocation: "US",
              ssh_host: "ssh4.vast.ai",
              ssh_port: 22011,
            },
          ],
        });
      }
      if (req.url.endsWith("/bundles/")) {
        return json({ offers: [{ id: 555, gpu_name: "RTX 4090", dph_total: 0.31 }] });
      }
      if (req.url.endsWith("/asks/555/")) {
        return json({ success: true, new_contract: 1234567 });
      }
      if (req.url.endsWith("/instances/987654/")) {
        return json({ success: true });
      }
      return json({}, 404);
    };

    const adapter = new VastAdapter({ transport });
    const account = vastAccount();

    expect((await adapter.getUsage(account)).balance).toBe(18.75);
    const sessions = await adapter.listSessions(account);
    expect(sessions[0]).toMatchObject({
      name: "987654",
      status: "running",
      hourlyCost: 0.36,
      machineShape: "eval-4090",
      region: "US",
      sshCommand: "ssh -p 22011 root@ssh4.vast.ai",
    });
    expect(sessions[0]?.hardware?.vramTotalGb).toBe(24);
    expect(sessions[0]?.hardware?.ramTotalGb).toBe(64);
    expect(sessions[0]?.hardware?.diskFreeGb).toBe(28);

    const created = await adapter.createSession(account, {
      gpu: "RTX 4090",
      minVramGb: 24,
      name: "bench",
    });
    expect(created.name).toBe("1234567");
    expect(calls.find((c) => c.url.endsWith("/bundles/"))?.body).toMatchObject({
      gpu_name: { eq: "RTX 4090" },
      gpu_ram: { gte: 24 * 1024 },
    });

    await adapter.stopSession(account, "987654");
    expect(calls.at(-1)?.method).toBe("PUT");
    expect(calls.at(-1)?.body).toEqual({ state: "stopped" });
  });

  it("throws HardwareMismatch when no Vast.ai offers match", async () => {
    const adapter = new VastAdapter({
      transport: async () => json({ offers: [] }),
    });
    await expect(adapter.createSession(vastAccount(), { gpu: "H100 SXM" })).rejects.toBeInstanceOf(
      ComputeError,
    );
  });
});

describe("Multi-provider ComputeManager, security, and tunnels", () => {
  let dataRoot = "";

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), "eta-compute-multi-"));
  });

  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  });

  it("refreshes API accounts independently of Colab CLI, redacts tokens in snapshots, and rolls up burn rate", async () => {
    const manager = new ComputeManager({
      dataRoot,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
      colabAdapter: new ColabAdapter({
        binaryPath: "missing-colab",
        runner: async () => {
          throw new Error("ENOENT: colab not installed");
        },
      }),
      adapters: [
        new AutoDLAdapter({
          transport: async (req) => {
            if (req.url.endsWith("/wallet/balance")) {
              return json({ code: "Success", data: { assets: 100000 } });
            }
            if (req.url.endsWith("/instance/pro/list")) {
              return json({
                code: "Success",
                data: {
                  list: [
                    { uuid: "pro-1", status: "running", gpu_spec_uuid: "v-48g", req_gpu_amount: 1 },
                  ],
                  page_index: 1,
                  max_page: 1,
                },
              });
            }
            return json({
              code: "Success",
              data: {
                payg_price: 2000,
                proxy_host: "connect.autodl.com",
                ssh_port: 22222,
              },
            });
          },
        }),
      ],
    });

    const snap = await manager.addAccount({
      provider: "autodl",
      label: "My AutoDL",
      apiKey: "super-secret-token",
    });

    const account = snap.accounts[0]!;
    expect(account.provider).toBe("autodl");
    expect(account.hasApiKey).toBe(true);
    expect("apiKey" in account).toBe(false);
    expect(JSON.stringify(snap)).not.toContain("super-secret-token");
    expect(snap.errors[account.id]).toBeUndefined();
    expect(snap.usage[account.id]).toMatchObject({
      balance: 100,
      burnRatePerHour: 2,
      estimatedHoursRemaining: 50,
      currencyLabel: "CNY",
    });

    // Persisted store retains token with restricted permissions.
    const storePath = join(dataRoot, "compute", "accounts.json");
    const raw = await readFile(storePath, "utf8");
    expect(raw).toContain("super-secret-token");
    if (process.platform !== "win32") {
      const mode = (await stat(storePath)).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Cost guard uses the provider's currency label.
    const evaluation = evaluateCostGuard({
      account: {
        ...account,
        costGuard: { ...DEFAULT_COST_GUARD_POLICY, enabled: true, balanceFloorCu: 120 },
      },
      usage: snap.usage[account.id],
      sessions: snap.sessions[account.id] ?? [],
      activeTunnelSessions: new Set(),
    });
    expect(evaluation.stopSessions).toHaveLength(1);
    expect(evaluation.events[0]?.message).toContain("CNY");
    expect(evaluation.events[0]?.message).not.toContain("CU");

    manager.dispose();
  });

  it("rejects accounts with invalid apiBaseUrl when loading persisted store", async () => {
    const store = new ComputeAccountStore(dataRoot);
    await store.save({
      version: 1,
      activeAccountId: "bad-1",
      accounts: [autodlAccount({ id: "bad-1", apiBaseUrl: "file:///etc/passwd" })],
    });
    await expect(store.load()).rejects.toMatchObject({ code: "StorageCorrupt" });
  });

  it("spawns direct SSH args for API providers instead of root@colab", () => {
    let capturedArgs: readonly string[] = [];
    const adapter = new RunPodAdapter({ transport: async () => json({}) });
    // Populate cached SSH target via listSessions.
    const run = async () => {
      const listAdapter = new RunPodAdapter({
        transport: async () =>
          json({
            pods: [
              {
                id: "pod-ssh",
                status: "RUNNING",
                ssh: { direct: { host: "1.2.3.4", port: 12345, username: "root" } },
              },
            ],
            pagination: { nextCursor: null, hasNextPage: false },
          }),
      });
      await listAdapter.listSessions(runpodAccount());
      const tunnels = new TunnelManager({
        spawner: (_cmd, args) => {
          capturedArgs = args;
          return {
            onStdout: () => {},
            onStderr: () => {},
            onError: () => {},
            onExit: () => {},
            kill: () => {},
          };
        },
        onChange: () => {},
      });
      tunnels.start({
        account: runpodAccount(),
        adapter: listAdapter,
        sessionName: "pod-ssh",
        localPort: 8080,
        remotePort: 8888,
      });
      expect(capturedArgs).toContain("12345");
      expect(capturedArgs.at(-1)).toBe("root@1.2.3.4");
      expect(capturedArgs).not.toContain("root@colab");
      tunnels.dispose();
    };
    expect(adapter.capabilities.supportsTunnels).toBe(true);
    return run();
  });

  it("normalizes non-finite numeric create/exec inputs and safely parses AutoDL Jupyter URLs and hardware fields", async () => {
    const bodies: unknown[] = [];
    const autodl = new AutoDLAdapter({
      transport: async (req) => {
        bodies.push(req.body);
        if (req.url.endsWith("/create")) return json({ code: "Success", data: "pro-nan" });
        if (req.url.endsWith("/snapshot")) {
          const instanceUuid = (req.body as { instance_uuid?: string })?.instance_uuid;
          if (instanceUuid === "frag") {
            return json({
              code: "Success",
              data: {
                jupyter_domain: "https://lab.autodl.com:8443/lab#section",
                jupyter_token: "tok-1",
                usage_info: {
                  root_fs_total_size: Number.NaN,
                  root_fs_used_size: 0,
                },
              },
            });
          }
          return json({
            code: "Success",
            data: {
              jupyter_domain: "https://user:secret@evil.example/lab",
              jupyter_token: "tok-2",
            },
          });
        }
        return json({ code: "Success", data: null });
      },
    });

    await autodl.createSession(autodlAccount({ defaultImage: "base-img" }), {
      gpu: "v-48g",
      gpuCount: Number.NaN,
      diskGb: Number.POSITIVE_INFINITY,
    });
    expect(bodies[0]).toMatchObject({ req_gpu_amount: 1, expand_system_disk_by_gb: 0 });

    const fragUrl = await autodl.getSessionUrl(autodlAccount(), "frag");
    expect(fragUrl).toBe("https://lab.autodl.com:8443/lab?token=tok-1#section");
    const hw = await autodl.inspectHardware(autodlAccount(), "frag");
    expect(hw.diskFreeGb).toBeUndefined();
    const credFallback = await autodl.getSessionUrl(autodlAccount(), "bad-cred");
    expect(credFallback).toBe("https://www.autodl.com/console/instance/list");

    let runpodBody: unknown;
    let execBody: unknown;
    const runpod = new RunPodAdapter({
      transport: async (req) => {
        if (req.url.endsWith("/pods")) {
          runpodBody = req.body;
          return json({ id: "pod-1", status: "RUNNING" });
        }
        execBody = req.body;
        return json({ stdout: "", stderr: "", exitCode: 0, durationMs: 5 });
      },
    });
    await runpod.createSession(runpodAccount(), {
      gpuCount: Number.NaN,
      diskGb: Number.NaN,
    });
    expect(runpodBody).toMatchObject({ disk: 50, gpu: { count: 1 } });
    await runpod.execCode(runpodAccount(), "pod-1", "print(1)", { timeoutMs: Number.NaN });
    expect(execBody).toMatchObject({ timeoutSeconds: 20 });

    let vastBundleBody: unknown;
    let vastAskBody: unknown;
    const vast = new VastAdapter({
      transport: async (req) => {
        if (req.url.endsWith("/bundles/")) {
          vastBundleBody = req.body;
          return json({ offers: [{ id: 99, gpu_name: "RTX 4090", dph_total: 0.5 }] });
        }
        vastAskBody = req.body;
        return json({ success: true, new_contract: 123 });
      },
    });
    await vast.createSession(vastAccount(), { gpuCount: Number.NaN, diskGb: Number.NaN });
    expect(vastBundleBody).toMatchObject({ num_gpus: { eq: 1 } });
    expect(vastAskBody).toMatchObject({ disk: 32 });
  });
});
