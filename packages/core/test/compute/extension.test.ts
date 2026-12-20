import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { AutoDLAdapter, ColabAdapter, ComputeManager } from "@eta/compute";
import { createComputeExtension } from "../../src/compute/extension.ts";

describe("createComputeExtension", () => {
  let dataRoot = "";

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), "eta-core-compute-ext-"));
  });

  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  });

  it("exposes compute tool supporting status, create_session, exec, and stop_session", async () => {
    let sessions: string[] = [];
    const adapter = new ColabAdapter({
      binaryPath: "colab",
      runner: async (_cmd, args) => {
        const sub = args.find((a) =>
          ["version", "usage", "sessions", "new", "exec", "stop"].includes(a),
        );
        if (sub === "version") return { exitCode: 0, stdout: "Version: 0.8.0", stderr: "" };
        if (sub === "usage") {
          return { exitCode: 0, stdout: "Balance: 75 CU\nUsage rate: 1.5 CU/hr", stderr: "" };
        }
        if (sub === "sessions") {
          return {
            exitCode: 0,
            stdout: sessions.length
              ? JSON.stringify(sessions.map((name) => ({ name, gpu: "T4", status: "running" })))
              : "No active sessions.",
            stderr: "",
          };
        }
        if (sub === "new") {
          const name = args[args.indexOf("-s") + 1] ?? "auto";
          sessions = [name, ...sessions];
          return { exitCode: 0, stdout: `Session '${name}' created.`, stderr: "" };
        }
        if (sub === "exec") {
          return { exitCode: 0, stdout: "CUDA: True\n", stderr: "" };
        }
        if (sub === "stop") {
          const name = args[args.indexOf("-s") + 1]!;
          sessions = sessions.filter((s) => s !== name);
          return { exitCode: 0, stdout: "Stopped", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    const manager = new ComputeManager({
      dataRoot,
      colabAdapter: adapter,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
    });
    await manager.addAccount({
      provider: "colab",
      label: "Agent Colab",
      configPath: join(dataRoot, "agent.json"),
    });

    const ext = createComputeExtension(manager);
    const tool = ext.tools![0]!;
    expect(tool.name).toBe("compute");

    const createRes = await tool.execute(
      { action: "create_session", sessionName: "agent-t4", gpu: "T4" },
      {} as never,
      {} as never,
    );
    expect(createRes.isError).toBe(false);

    const execRes = await tool.execute(
      { action: "exec", sessionName: "agent-t4", code: "print('hi')" },
      {} as never,
      {} as never,
    );
    expect(execRes.isError).toBe(false);
    const parsedExec = JSON.parse(
      (execRes.output as Array<{ type: string; text: string }>)[0]!.text,
    ) as {
      ok: boolean;
      result: { stdout: string };
    };
    expect(parsedExec.ok).toBe(true);
    expect(parsedExec.result.stdout).toBe("CUDA: True");

    const stopRes = await tool.execute(
      { action: "stop_session", sessionName: "agent-t4" },
      {} as never,
      {} as never,
    );
    expect(stopRes.isError).toBe(false);
    expect(sessions).toEqual([]);

    manager.dispose();
  });

  it("auto-selects single active session, normalizes display/endpoint names, and returns availableSessions on miss", async () => {
    const realCliLine =
      "[svp-challenge] gpu-l4-s-ut-usw4c0-299yysqmcx8al | Hardware: L4 | Shape: Standard | Variant: GPU";
    const seenExecArgs: string[][] = [];

    const adapter = new ColabAdapter({
      binaryPath: "colab",
      runner: async (_cmd, args) => {
        const sub = args.find((a) => ["version", "usage", "sessions", "exec"].includes(a));
        if (sub === "version") return { exitCode: 0, stdout: "Version: 0.8.0", stderr: "" };
        if (sub === "usage") {
          return {
            exitCode: 0,
            stdout: "Current balance: 806.05 compute units\nUsage rate: 2.73/hr",
            stderr: "",
          };
        }
        if (sub === "sessions") {
          return { exitCode: 0, stdout: realCliLine, stderr: "" };
        }
        if (sub === "exec") {
          seenExecArgs.push([...args]);
          return { exitCode: 0, stdout: "OK\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    const manager = new ComputeManager({
      dataRoot,
      colabAdapter: adapter,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
    });
    await manager.addAccount({
      provider: "colab",
      label: "Default",
      configPath: join(dataRoot, "default.json"),
    });

    const ext = createComputeExtension(manager);
    const tool = ext.tools![0]!;

    // 1. Omitting sessionName auto-selects the sole active session 'svp-challenge'.
    const autoRes = await tool.execute(
      { action: "exec", code: "print(1)" },
      {} as never,
      {} as never,
    );
    expect(autoRes.isError).toBe(false);
    expect(autoRes.structuredOutput).toMatchObject({ ok: true, sessionName: "svp-challenge" });

    // 2. Passing the raw display string or backend endpoint resolves cleanly to 'svp-challenge'.
    const displayRes = await tool.execute(
      { action: "exec", sessionName: realCliLine, code: "print(2)" },
      {} as never,
      {} as never,
    );
    expect(displayRes.isError).toBe(false);
    expect(displayRes.structuredOutput).toMatchObject({ ok: true, sessionName: "svp-challenge" });

    const endpointRes = await tool.execute(
      { action: "exec", sessionName: "gpu-l4-s-ut-usw4c0-299yysqmcx8al", code: "print(3)" },
      {} as never,
      {} as never,
    );
    expect(endpointRes.isError).toBe(false);
    expect(endpointRes.structuredOutput).toMatchObject({ ok: true, sessionName: "svp-challenge" });

    for (const args of seenExecArgs) {
      expect(args[args.indexOf("-s") + 1]).toBe("svp-challenge");
    }

    // 3. Unknown session returns structured error with availableSessions and actionable hint.
    const missRes = await tool.execute(
      { action: "exec", sessionName: "nonexistent", code: "print(4)" },
      {} as never,
      {} as never,
    );
    expect(missRes.isError).toBe(true);
    expect(missRes.structuredOutput).toMatchObject({
      ok: false,
      availableSessions: ["svp-challenge"],
    });
    expect((missRes.structuredOutput as { error: string }).error).toContain("svp-challenge");

    manager.dispose();
  });

  it("supports start_session and provider-specific GPU specs on AutoDL accounts", async () => {
    const calledUrls: string[] = [];
    const manager = new ComputeManager({
      dataRoot,
      defaultConfigPath: join(dataRoot, "absent.json"),
      disableGuardTimer: true,
      adapters: [
        new AutoDLAdapter({
          transport: async (req) => {
            calledUrls.push(req.url);
            if (req.url.endsWith("/wallet/balance")) {
              return {
                status: 200,
                text: JSON.stringify({ code: "Success", data: { assets: 50000 } }),
              };
            }
            if (req.url.endsWith("/instance/pro/list")) {
              return {
                status: 200,
                text: JSON.stringify({
                  code: "Success",
                  data: {
                    list: [{ uuid: "pro-xyz", status: "shutdown", gpu_spec_uuid: "v-48g" }],
                    page_index: 1,
                    max_page: 1,
                  },
                }),
              };
            }
            if (req.url.endsWith("/instance/pro/power_on")) {
              return { status: 200, text: JSON.stringify({ code: "Success", data: null }) };
            }
            if (req.url.endsWith("/instance/pro/create")) {
              return {
                status: 200,
                text: JSON.stringify({ code: "Success", data: "pro-created" }),
              };
            }
            return { status: 200, text: JSON.stringify({ code: "Success", data: {} }) };
          },
        }),
      ],
    });

    await manager.addAccount({
      provider: "autodl",
      label: "AutoDL",
      apiKey: "tok",
      defaultImage: "base-image-l2t43iu6uk",
    });
    const ext = createComputeExtension(manager);
    const tool = ext.tools![0]!;

    const startRes = await tool.execute(
      { action: "start_session", sessionName: "pro-xyz" },
      {} as never,
      {} as never,
    );
    expect(startRes.isError).toBe(false);
    expect(calledUrls.some((url) => url.endsWith("/power_on"))).toBe(true);

    const createRes = await tool.execute(
      { action: "create_session", gpu: "v-48g", gpuCount: 2, image: "base-image-l2t43iu6uk" },
      {} as never,
      {} as never,
    );
    expect(createRes.isError).toBe(false);
    expect(calledUrls.some((url) => url.endsWith("/create"))).toBe(true);

    manager.dispose();
  });
});
