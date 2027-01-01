import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { ColabAdapter } from "../src/colab/adapter.ts";
import type { SpawnedTunnelProcess } from "../src/colab/runner.ts";
import { evaluateCostGuard } from "../src/guard.ts";
import {
  buildBuiltinPluginScript,
  ComputePluginStore,
  renderCustomPluginScript,
} from "../src/plugins.ts";
import { ComputeManager } from "../src/service.ts";
import { TunnelManager } from "../src/tunnels.ts";
import {
  DEFAULT_COST_GUARD_POLICY,
  type ComputeAccount,
  type ComputeSession,
  type ComputeUsage,
} from "../src/types.ts";

function makeFakeTunnelSpawner() {
  const processes: Array<{
    args: readonly string[];
    killed: boolean;
    emitStderr(chunk: string): void;
    emitExit(code: number | null): void;
  }> = [];

  const spawner = (_command: string, args: readonly string[]): SpawnedTunnelProcess => {
    const stderrListeners: Array<(chunk: string) => void> = [];
    const exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
    const record = {
      args,
      killed: false,
      emitStderr: (chunk: string) => stderrListeners.forEach((fn) => fn(chunk)),
      emitExit: (code: number | null) => exitListeners.forEach((fn) => fn(code, null)),
    };
    processes.push(record);
    return {
      kill: () => {
        record.killed = true;
      },
      onStdout: () => {},
      onStderr: (fn) => stderrListeners.push(fn),
      onExit: (fn) => exitListeners.push(fn),
      onError: () => {},
    };
  };

  return { spawner, processes };
}

describe("evaluateCostGuard", () => {
  const baseAccount: ComputeAccount = {
    id: "acc-1",
    provider: "colab",
    label: "Pro",
    authStrategy: "oauth2",
    configPath: "/tmp/s.json",
    connected: true,
    costGuard: {
      ...DEFAULT_COST_GUARD_POLICY,
      enabled: true,
      balanceFloorCu: 10,
      sessionSpendCapCu: 5,
      maxRuntimeMinutes: 120,
      idleStopMinutes: 30,
    },
  };

  const runningSession: ComputeSession = {
    id: "acc-1:train",
    name: "train",
    provider: "colab",
    accountId: "acc-1",
    status: "running",
    accelerator: { kind: "gpu", variant: "A100" },
    startedAt: 0,
    lastActivityAt: 0,
  };

  const healthyUsage: ComputeUsage = {
    balance: 50,
    burnRatePerHour: 2,
    estimatedHoursRemaining: 25,
    baselineBalance: 50,
    spentSinceBaseline: 0,
    currencyLabel: "CU",
    checkedAt: 1000,
  };

  it("triggers balance_floor when balance falls at or below floor", () => {
    const res = evaluateCostGuard({
      account: baseAccount,
      usage: { ...healthyUsage, balance: 9.5 },
      sessions: [runningSession],
      activeTunnelSessions: new Set(),
      now: 10 * 60_000,
    });
    expect(res.stopSessions).toHaveLength(1);
    expect(res.stopSessions[0]?.rule).toBe("balance_floor");
  });

  it("triggers spend_cap when spend exceeds baseline cap", () => {
    const res = evaluateCostGuard({
      account: baseAccount,
      usage: { ...healthyUsage, spentSinceBaseline: 5.2 },
      sessions: [runningSession],
      activeTunnelSessions: new Set(),
      now: 10 * 60_000,
    });
    expect(res.stopSessions).toHaveLength(1);
    expect(res.stopSessions[0]?.rule).toBe("spend_cap");
  });

  it("triggers idle_stop unless an active tunnel keeps the session busy", () => {
    const withoutTunnel = evaluateCostGuard({
      account: baseAccount,
      usage: healthyUsage,
      sessions: [runningSession],
      activeTunnelSessions: new Set(),
      now: 35 * 60_000,
    });
    expect(withoutTunnel.stopSessions).toHaveLength(1);
    expect(withoutTunnel.stopSessions[0]?.rule).toBe("idle_stop");

    const withTunnel = evaluateCostGuard({
      account: baseAccount,
      usage: healthyUsage,
      sessions: [runningSession],
      activeTunnelSessions: new Set(["train"]),
      now: 35 * 60_000,
    });
    expect(withTunnel.stopSessions).toHaveLength(0);
  });

  it("triggers max_runtime even when tunnel is active", () => {
    const res = evaluateCostGuard({
      account: baseAccount,
      usage: healthyUsage,
      sessions: [runningSession],
      activeTunnelSessions: new Set(["train"]),
      now: 125 * 60_000,
    });
    expect(res.stopSessions).toHaveLength(1);
    expect(res.stopSessions[0]?.rule).toBe("max_runtime");
  });
});

describe("targeted GPU retry, tunnels, plugins, and switch preview", () => {
  let dataRoot = "";

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), "eta-compute-p2-"));
  });

  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  });

  it("releases undersized GPU and retries until minVramGb is satisfied", async () => {
    let allocationAttempt = 0;
    const stoppedSessions: string[] = [];

    const adapter = new ColabAdapter({
      binaryPath: "colab",
      runner: async (_cmd, args) => {
        const sub = args.find((a) => ["new", "exec", "stop"].includes(a));
        if (sub === "new") {
          allocationAttempt++;
          return { exitCode: 0, stdout: `Session 'gpu-job' created.\n`, stderr: "" };
        }
        if (sub === "exec") {
          const vramMb = allocationAttempt === 1 ? 15360 : 40960;
          const gpuName = allocationAttempt === 1 ? "Tesla T4" : "NVIDIA A100-SXM4-40GB";
          return {
            exitCode: 0,
            stdout: `__ETA_HW__${JSON.stringify({ gpuName, vramTotalMb: vramMb })}__ETA_HW__`,
            stderr: "",
          };
        }
        if (sub === "stop") {
          stoppedSessions.push(args[args.indexOf("-s") + 1]!);
          return { exitCode: 0, stdout: "Stopped\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    const session = await adapter.createSession(
      {
        id: "acc-1",
        provider: "colab",
        label: "Pro",
        authStrategy: "oauth2",
        configPath: "/tmp/s.json",
        connected: true,
        costGuard: DEFAULT_COST_GUARD_POLICY,
      },
      { name: "gpu-job", gpu: "A100", minVramGb: 32, maxRetries: 3 },
    );

    expect(allocationAttempt).toBe(2);
    expect(stoppedSessions).toEqual(["gpu-job"]);
    expect(session.provisionAttempts).toBe(2);
    expect(session.hardware?.gpuName).toBe("NVIDIA A100-SXM4-40GB");
    expect(session.hardware?.vramTotalGb).toBe(40);
  });

  it("runs deploy-gguf plugin with auto port-forward, previews account switch impact, and enforces cost guard", async () => {
    const fakeTunnels = makeFakeTunnelSpawner();
    let balance = 100;
    let activeSessions = ["serve-1"];

    const runner = async (_cmd: string, args: readonly string[]) => {
      const sub = args.find((a) =>
        ["version", "usage", "sessions", "exec", "stop", "url"].includes(a),
      );
      if (sub === "version") return { exitCode: 0, stdout: "Version: 0.8.0\n", stderr: "" };
      if (sub === "usage") {
        return {
          exitCode: 0,
          stdout: `Balance: ${balance} CU\nUsage rate: 2.0 CU/hr\n`,
          stderr: "",
        };
      }
      if (sub === "sessions") {
        if (!activeSessions.length)
          return { exitCode: 0, stdout: "No active sessions.\n", stderr: "" };
        return {
          exitCode: 0,
          stdout: JSON.stringify(
            activeSessions.map((name) => ({ name, gpu: "L4", status: "running" })),
          ),
          stderr: "",
        };
      }
      if (sub === "exec") {
        return { exitCode: 0, stdout: "Started llama-server on 127.0.0.1:8080\n", stderr: "" };
      }
      if (sub === "url") {
        return { exitCode: 0, stdout: "https://colab.research.google.com/drive/abc\n", stderr: "" };
      }
      if (sub === "stop") {
        const name = args[args.indexOf("-s") + 1]!;
        activeSessions = activeSessions.filter((s) => s !== name);
        return { exitCode: 0, stdout: "Stopped\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const manager = new ComputeManager({
      dataRoot,
      colabAdapter: new ColabAdapter({ binaryPath: "colab", runner }),
      tunnelSpawner: fakeTunnels.spawner,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
    });

    const snap1 = await manager.addAccount({
      provider: "colab",
      label: "Primary",
      configPath: join(dataRoot, "primary.json"),
    });
    const acc1 = snap1.activeAccountId!;

    const snap2 = await manager.addAccount({
      provider: "colab",
      label: "Secondary",
      configPath: join(dataRoot, "secondary.json"),
    });
    const acc2 = snap2.activeAccountId!;
    await manager.selectAccount(acc1);

    // Run bundled GGUF deploy plugin with auto port forward.
    const run = await manager.runPlugin({
      accountId: acc1,
      sessionName: "serve-1",
      pluginId: "deploy-gguf",
      params: { repoId: "Qwen/Qwen2.5-7B-Instruct-GGUF", port: 8080 },
      autoForwardPort: true,
      localPort: 18080,
    });

    expect(run.status).toBe("succeeded");
    expect(run.forwardedUrl).toBe("http://127.0.0.1:18080");
    expect(fakeTunnels.processes).toHaveLength(1);
    expect(fakeTunnels.processes[0]?.args.join(" ")).toContain("127.0.0.1:18080:127.0.0.1:8080");

    // Verify account switch impact preview reports active session & tunnel.
    const impact = await manager.previewAccountSwitch(acc2);
    expect(impact.activeSessionCount).toBe(1);
    expect(impact.activeTunnelCount).toBe(1);
    expect(impact.affectedSessions).toEqual(["serve-1"]);

    // Enable cost guard with balance floor 20, drop balance to 15, and trigger check.
    await manager.updateCostGuard(acc1, { enabled: true, balanceFloorCu: 20 });
    balance = 15;
    const afterGuard = await manager.checkCostGuard(acc1);

    expect(afterGuard.sessions[acc1]).toEqual([]);
    expect(afterGuard.tunnels).toEqual([]);
    expect(fakeTunnels.processes[0]?.killed).toBe(true);
    expect(afterGuard.guardEvents.some((e) => e.rule === "balance_floor")).toBe(true);

    // Custom plugin save/load/remove.
    const withCustom = await manager.saveCustomPlugin({
      name: "My Trainer",
      description: "Starts training script",
      scriptTemplate: "print('hello {{target}}')",
      parameters: [{ key: "target", label: "Target", type: "string", defaultValue: "world" }],
    });
    expect(withCustom.plugins.some((p) => p.id === "my-trainer")).toBe(true);
    const customRun = await manager.runPlugin({
      accountId: acc1,
      sessionName: "serve-1",
      pluginId: "my-trainer",
      params: { target: "eta" },
    });
    expect(customRun.status).toBe("succeeded");

    const afterRemove = await manager.removeCustomPlugin("my-trainer");
    expect(afterRemove.plugins.some((p) => p.id === "my-trainer")).toBe(false);

    manager.dispose();
  });

  it("generates GGUF deploy script containing auto quantization and llama-server flags", () => {
    const script = buildBuiltinPluginScript("deploy-gguf", {
      repoId: "Qwen/Qwen2.5-7B-Instruct-GGUF",
      filename: "auto",
      ctxSize: 4096,
      port: 8080,
    });
    expect(script).toContain("Qwen/Qwen2.5-7B-Instruct-GGUF");
    expect(script).toContain("llama-server");
    expect(script).toContain("nvidia-smi");
    expect(script).toContain("q4_k_m");
  });

  it("validates built-in port and ctxSize parameters and renders custom templates in a single pass", () => {
    expect(() =>
      buildBuiltinPluginScript("deploy-gguf", { repoId: "org/model", port: -1 }),
    ).toThrow(/port/i);
    expect(() =>
      buildBuiltinPluginScript("deploy-gguf", { repoId: "org/model", port: 70000 }),
    ).toThrow(/port/i);
    expect(() =>
      buildBuiltinPluginScript("deploy-gguf", {
        repoId: "org/model",
        ctxSize: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(/ctxSize/i);
    expect(() => buildBuiltinPluginScript("jupyter-lab", { port: 1.5 })).toThrow(/port/i);

    const rendered = renderCustomPluginScript(
      {
        id: "demo-tpl",
        name: "Demo",
        description: "Demo",
        version: "1.0.0",
        category: "custom",
        builtin: false,
        parameters: [],
        scriptTemplate: "a = '{{first}}'\nb = '{{second}}'\nc = '{{toString}}'",
      },
      { first: "{{second}}", second: "TOP_SECRET_VALUE" },
    );
    expect(rendered).toContain("a = '{{second}}'");
    expect(rendered).toContain("b = 'TOP_SECRET_VALUE'");
    expect(rendered).toContain("c = '{{toString}}'");
  });

  it("validates custom plugin parameters and defaultRemotePort before persisting and preserves prior valid state", async () => {
    const store = new ComputePluginStore(dataRoot);
    await store.saveCustom({
      id: "valid-custom",
      name: "Valid Custom",
      description: "Healthy plugin",
      defaultRemotePort: 8080,
      parameters: [{ key: "target", label: "Target", type: "string" }],
      scriptTemplate: "print('ok')",
    });

    // Invalid parameters or invalid defaultRemotePort must be rejected without clobbering the persisted plugin.
    await expect(
      store.saveCustom({
        id: "valid-custom",
        name: "Broken Params",
        description: "Invalid",
        parameters: [{ key: "", label: "Empty Key", type: "string" }],
        scriptTemplate: "print('bad')",
      }),
    ).rejects.toMatchObject({ code: "InvalidInput" });

    await expect(
      store.saveCustom({
        id: "valid-custom",
        name: "Broken Port",
        description: "Invalid",
        defaultRemotePort: 99999,
        parameters: [],
        scriptTemplate: "print('bad')",
      }),
    ).rejects.toMatchObject({ code: "InvalidInput" });

    const reopened = await new ComputePluginStore(dataRoot).loadCustom();
    expect(reopened).toHaveLength(1);
    expect(reopened[0]).toMatchObject({
      id: "valid-custom",
      name: "Valid Custom",
      defaultRemotePort: 8080,
    });
  });

  it("hardens Colab ProxyCommand escaping, session names, and TunnelManager sync errors/teardown/retention", () => {
    const adapter = new ColabAdapter({ binaryPath: "/opt/100%/colab" });
    const account: ComputeAccount = {
      id: "acc-1",
      provider: "colab",
      label: "Pro",
      authStrategy: "oauth2",
      configPath: "/tmp/cfg%h/sessions.json",
      connected: true,
      costGuard: DEFAULT_COST_GUARD_POLICY,
    };

    // Leading-dash and dot session names are rejected to prevent CLI flag smuggling.
    expect(() => adapter.buildSshProxyCommand(account, "-oProxyCommand=id")).toThrow(
      /Invalid session name/i,
    );
    expect(() => adapter.buildSshProxyCommand(account, "..")).toThrow(/Invalid session name/i);

    // Percent signs are escaped as %% for OpenSSH ProxyCommand, and newlines/NULs are rejected.
    const proxyCmd = adapter.buildSshProxyCommand(account, "gpu_1");
    expect(proxyCmd).toContain("'/opt/100%%/colab'");
    expect(proxyCmd).toContain("'/tmp/cfg%%h/sessions.json'");
    expect(() =>
      adapter.buildSshProxyCommand({ ...account, configPath: "/tmp/bad\nline" }, "gpu_1"),
    ).toThrow(/NUL or newline/i);

    // TunnelManager observes synchronous error events during listener registration, terminates --,
    // bounds terminated history, and isolates kill() throws during dispose().
    let lastArgs: readonly string[] = [];
    const manager = new TunnelManager({
      onChange: () => {},
      spawner: (_cmd, args) => {
        lastArgs = args;
        return {
          kill: () => {
            throw new Error("already dead");
          },
          onStdout: () => {},
          onStderr: () => {},
          onExit: () => {},
          onError: (listener) => listener(new Error("spawn ENOENT")),
        };
      },
    });
    const failed = manager.start({
      account,
      adapter,
      sessionName: "gpu_1",
      localPort: 18081,
      remotePort: 8080,
    });
    expect(lastArgs.slice(-2)).toEqual(["--", "root@colab"]);
    expect(failed.status).toBe("error");
    expect(failed.lastError).toBe("spawn ENOENT");

    // Bound retained terminated tunnels to 50.
    for (let i = 0; i < 60; i++) {
      manager.start({
        account,
        adapter,
        sessionName: "gpu_1",
        localPort: 18100 + i,
        remotePort: 8080,
      });
    }
    expect(manager.list().length).toBeLessThanOrEqual(50);

    // dispose() completes cleanly even if kill() throws on every process.
    expect(() => manager.dispose()).not.toThrow();
    expect(manager.list()).toEqual([]);
  });
});
