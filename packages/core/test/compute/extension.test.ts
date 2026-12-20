import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { ColabAdapter, ComputeManager } from "@eta/compute";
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
});
