import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { ColabAdapter } from "../src/colab/adapter.ts";
import { ComputeManager } from "../src/service.ts";
import {
  COMPUTE_PROVIDER_CAPABILITIES,
  ComputeError,
  DEFAULT_COST_GUARD_POLICY,
} from "../src/types.ts";

describe("ColabAdapter", () => {
  it("preserves stderr diagnostics when command exits non-zero", async () => {
    const adapter = new ColabAdapter({
      binaryPath: "colab",
      runner: async () => ({
        exitCode: 2,
        stdout: "",
        stderr: "[colab] A new version of Colab CLI is available: 0.8.1\nNot authenticated",
      }),
    });

    await expect(
      adapter.getUsage({
        id: "acc-1",
        provider: "colab",
        label: "Main",
        authStrategy: "oauth2",
        configPath: "/tmp/sessions.json",
        connected: false,
        costGuard: DEFAULT_COST_GUARD_POLICY,
      }),
    ).rejects.toMatchObject({
      name: "ComputeError",
      code: "CommandFailed",
      diagnostic: "Not authenticated",
    });
  });

  it("rejects specifying both GPU and TPU before spawning", async () => {
    let called = false;
    const adapter = new ColabAdapter({
      binaryPath: "colab",
      runner: async () => {
        called = true;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    await expect(
      adapter.createSession(
        {
          id: "acc-1",
          provider: "colab",
          label: "Main",
          authStrategy: "oauth2",
          configPath: "/tmp/sessions.json",
          connected: true,
          costGuard: DEFAULT_COST_GUARD_POLICY,
        },
        { gpu: "T4", tpu: "V5E1" },
      ),
    ).rejects.toBeInstanceOf(ComputeError);
    expect(called).toBe(false);
  });
});

describe("ComputeManager", () => {
  let dataRoot = "";

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), "eta-compute-test-"));
  });

  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  });

  it("persists accounts across reopen and supports create/stop session lifecycle", async () => {
    const sessionsByAccount = new Map<string, string[]>();
    const runner = async (_cmd: string, args: readonly string[]) => {
      const subcommand = args.find((arg) =>
        ["version", "usage", "sessions", "new", "stop"].includes(arg),
      );
      if (subcommand === "version") {
        return { exitCode: 0, stdout: "Version: 0.8.0\n", stderr: "" };
      }
      if (subcommand === "usage") {
        return {
          exitCode: 0,
          stdout: "Balance: 100.0 CU\nUsage rate: 2.0 CU/hr\n",
          stderr: "",
        };
      }
      const configIndex = args.indexOf("--config");
      const configPath = configIndex >= 0 ? args[configIndex + 1]! : "default";
      const list = sessionsByAccount.get(configPath) ?? [];
      if (subcommand === "sessions") {
        if (list.length === 0) return { exitCode: 0, stdout: "No active sessions.\n", stderr: "" };
        return {
          exitCode: 0,
          stdout: JSON.stringify(list.map((name) => ({ name, gpu: "T4", status: "running" }))),
          stderr: "",
        };
      }
      if (subcommand === "new") {
        const sIndex = args.indexOf("-s");
        const name = sIndex >= 0 ? args[sIndex + 1]! : "auto-1";
        sessionsByAccount.set(configPath, [...list, name]);
        return { exitCode: 0, stdout: `Session '${name}' created.\n`, stderr: "" };
      }
      if (subcommand === "stop") {
        const sIndex = args.indexOf("-s");
        const name = sIndex >= 0 ? args[sIndex + 1]! : "";
        sessionsByAccount.set(
          configPath,
          list.filter((entry) => entry !== name),
        );
        return { exitCode: 0, stdout: "Stopped.\n", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected" };
    };

    const manager = new ComputeManager({
      dataRoot,
      colabAdapter: new ColabAdapter({ binaryPath: "colab", runner }),
      defaultConfigPath: join(dataRoot, "absent-sessions.json"),
    });

    const added = await manager.addAccount({
      provider: "colab",
      label: "Work Colab",
      authStrategy: "oauth2",
      configPath: join(dataRoot, "work-sessions.json"),
    });

    expect(added.cli).toEqual({ available: true, path: "colab", version: "0.8.0" });
    expect(added.accounts).toHaveLength(1);
    const accountId = added.activeAccountId!;
    expect(added.usage[accountId]?.balance).toBe(100);
    expect(added.usage[accountId]?.burnRatePerHour).toBe(2);
    expect(added.sessions[accountId]).toEqual([]);

    const created = await manager.createSession({
      accountId,
      name: "train-t4",
      gpu: "T4",
      highMem: true,
    });
    expect(created.sessions[accountId]).toHaveLength(1);
    expect(created.sessions[accountId]?.[0]?.name).toBe("train-t4");

    const stopped = await manager.stopSession(accountId, "train-t4");
    expect(stopped.sessions[accountId]).toEqual([]);

    // Reopen a fresh manager against the same dataRoot.
    const reopened = new ComputeManager({
      dataRoot,
      colabAdapter: new ColabAdapter({ binaryPath: "colab", runner }),
      defaultConfigPath: join(dataRoot, "absent-sessions.json"),
    });
    const reopenedSnapshot = await reopened.snapshot();
    expect(reopenedSnapshot.accounts).toHaveLength(1);
    expect(reopenedSnapshot.accounts[0]?.label).toBe("Work Colab");
    expect(reopenedSnapshot.activeAccountId).toBe(accountId);
    manager.dispose();
    reopened.dispose();
  });

  it("handles prototype-colliding account IDs safely across persistence and refresh", async () => {
    const store = new (await import("../src/store.ts")).ComputeAccountStore(dataRoot);
    await store.save({
      version: 1,
      activeAccountId: "constructor",
      accounts: [
        {
          id: "constructor",
          provider: "colab",
          label: "Ctor Account",
          authStrategy: "oauth2",
          configPath: join(dataRoot, "ctor.json"),
          connected: false,
          costGuard: DEFAULT_COST_GUARD_POLICY,
        },
        {
          id: "__proto__",
          provider: "colab",
          label: "Proto Account",
          authStrategy: "oauth2",
          configPath: join(dataRoot, "proto.json"),
          connected: false,
          costGuard: DEFAULT_COST_GUARD_POLICY,
        },
      ],
    });

    const manager = new ComputeManager({
      dataRoot,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
      colabAdapter: new ColabAdapter({
        binaryPath: "colab",
        runner: async (_cmd, args) => {
          const sub = args.find((a) => ["version", "usage", "sessions"].includes(a));
          if (sub === "version") return { exitCode: 0, stdout: "Version: 0.8.0", stderr: "" };
          if (sub === "usage") return { exitCode: 0, stdout: "Balance: 42 CU", stderr: "" };
          return { exitCode: 0, stdout: "No active sessions.", stderr: "" };
        },
      }),
    });

    const refreshed = await manager.refresh();
    expect(Object.prototype.hasOwnProperty.call(refreshed.usage, "constructor")).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(refreshed.usage, "__proto__")).toBe(true);
    expect(refreshed.usage["constructor"]?.balance).toBe(42);
    expect(refreshed.usage["__proto__"]?.balance).toBe(42);
    expect(Object.prototype.hasOwnProperty.call(refreshed.usage, "toString")).toBe(false);
    manager.dispose();
  });

  it("does not partially mutate account state when updateAccount fails validation", async () => {
    const manager = new ComputeManager({
      dataRoot,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
      adapters: [
        {
          provider: "runpod",
          capabilities: COMPUTE_PROVIDER_CAPABILITIES.runpod,
          binaryPath: "",
          probe: async () => ({ available: true, version: "test" }),
          getUsage: async () => ({
            balance: 10,
            burnRatePerHour: null,
            estimatedHoursRemaining: null,
            baselineBalance: 10,
            spentSinceBaseline: null,
            currencyLabel: "USD",
            checkedAt: Date.now(),
          }),
          listSessions: async () => [],
          createSession: async () => {
            throw new Error("unused");
          },
          stopSession: async () => {},
          restartKernel: async () => {},
          getSessionUrl: async () => "",
          execCode: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 0 }),
          uploadFile: async () => {},
          downloadFile: async () => {},
          inspectHardware: async () => ({ inspectedAt: Date.now() }),
        },
      ],
    });

    const added = await manager.addAccount({
      provider: "runpod",
      label: "Original Label",
      apiKey: "original-key",
    });
    const accountId = added.activeAccountId!;

    await expect(
      manager.updateAccount({
        accountId,
        label: "Mutated Label",
        apiKey: "mutated-key",
        apiBaseUrl: "https://user:pass@invalid.example/v1",
      }),
    ).rejects.toMatchObject({ code: "InvalidInput" });

    const snap = await manager.snapshot();
    expect(snap.accounts[0]?.label).toBe("Original Label");
    manager.dispose();
  });

  it("ignores stale refresh results for removed accounts and suppresses post-dispose emits", async () => {
    const gate = Promise.withResolvers<void>();
    let blockNextUsage = false;

    const manager = new ComputeManager({
      dataRoot,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
      colabAdapter: new ColabAdapter({
        binaryPath: "colab",
        runner: async (_cmd, args) => {
          const sub = args.find((a) => ["version", "usage", "sessions"].includes(a));
          if (sub === "version") return { exitCode: 0, stdout: "Version: 0.8.0", stderr: "" };
          if (sub === "usage") {
            if (blockNextUsage) await gate.promise;
            return { exitCode: 0, stdout: "Balance: 88 CU", stderr: "" };
          }
          return { exitCode: 0, stdout: "No active sessions.", stderr: "" };
        },
      }),
    });

    const added = await manager.addAccount({
      provider: "colab",
      label: "Ephemeral",
      configPath: join(dataRoot, "ephemeral.json"),
    });
    const accountId = added.activeAccountId!;

    blockNextUsage = true;
    const inFlightRefresh = manager.refresh(accountId);
    await new Promise((resolve) => setTimeout(resolve, 25));

    await manager.removeAccount(accountId);
    gate.resolve();
    const afterRefresh = await inFlightRefresh;

    expect(afterRefresh.accounts).toEqual([]);
    expect(afterRefresh.usage[accountId]).toBeUndefined();
    expect(afterRefresh.sessions[accountId]).toBeUndefined();
    expect(afterRefresh.errors[accountId]).toBeUndefined();

    // Also verify post-dispose refresh does not emit notifications.
    let listenerCalls = 0;
    manager.subscribe(() => {
      listenerCalls++;
    });
    const added2 = await manager.addAccount({
      provider: "colab",
      label: "Disposed",
      configPath: join(dataRoot, "disposed.json"),
    });
    const gate2 = Promise.withResolvers<void>();
    blockNextUsage = false;
    const id2 = added2.activeAccountId!;
    const pending2 = (async () => {
      await gate2.promise;
      return manager.refresh(id2);
    })();
    manager.dispose();
    listenerCalls = 0;
    gate2.resolve();
    await pending2;
    expect(listenerCalls).toBe(0);
  });

  it("isolates throwing subscribers and skips auto-forwarded tunnels after dispose", async () => {
    const execGate = Promise.withResolvers<void>();
    let spawnedTunnels = 0;
    const manager = new ComputeManager({
      dataRoot,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
      tunnelSpawner: () => {
        spawnedTunnels += 1;
        return {
          onStdout: () => {},
          onStderr: () => {},
          onError: () => {},
          onExit: () => {},
          kill: () => {},
        };
      },
      adapters: [
        {
          provider: "runpod",
          capabilities: COMPUTE_PROVIDER_CAPABILITIES.runpod,
          binaryPath: "",
          probe: async () => ({ available: true, version: "test" }),
          getUsage: async () => ({
            balance: 10,
            burnRatePerHour: null,
            estimatedHoursRemaining: null,
            baselineBalance: 10,
            spentSinceBaseline: null,
            currencyLabel: "USD",
            checkedAt: Date.now(),
          }),
          listSessions: async () => [
            {
              id: "acc:s1",
              accountId: "acc",
              provider: "runpod",
              name: "s1",
              status: "running",
              accelerator: { kind: "gpu", label: "A100", highMem: false },
            },
          ],
          createSession: async () => {
            throw new Error("unused");
          },
          stopSession: async () => {},
          restartKernel: async () => {},
          getSessionUrl: async () => "",
          execCode: async () => {
            await execGate.promise;
            return { exitCode: 0, stdout: "ok", stderr: "", durationMs: 5 };
          },
          uploadFile: async () => {},
          downloadFile: async () => {},
          inspectHardware: async () => ({ inspectedAt: Date.now() }),
          buildSshTunnelArgs: () => ["-N"],
        },
      ],
    });

    let healthyCalls = 0;
    manager.subscribe(() => {
      throw new Error("subscriber boom");
    });
    manager.subscribe(() => {
      healthyCalls += 1;
    });

    const added = await manager.addAccount({
      provider: "runpod",
      label: "RunPod Test",
      apiKey: "test-key",
    });
    expect(healthyCalls).toBeGreaterThan(0);

    const accountId = added.activeAccountId!;
    const pluginRun = manager.runPlugin({
      accountId,
      sessionName: "s1",
      pluginId: "jupyter-lab",
      params: { port: 8888 },
      autoForwardPort: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Dispose while plugin execution is in flight; auto-forward must NOT spawn an orphaned tunnel.
    manager.dispose();
    execGate.resolve();
    const runResult = await pluginRun;
    expect(runResult.status).toBe("succeeded");
    expect(runResult.tunnelId).toBeUndefined();
    expect(spawnedTunnels).toBe(0);

    // Direct startTunnel after dispose also fails without spawning.
    await expect(
      manager.startTunnel({ accountId, sessionName: "s1", localPort: 8888, remotePort: 8888 }),
    ).rejects.toMatchObject({ code: "TunnelFailed" });
    expect(spawnedTunnels).toBe(0);
  });
});
