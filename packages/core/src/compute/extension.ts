import { defineTool } from "@eta/agent";
import type { Extension, ToolExecutionResult } from "@eta/agent";
import { Type } from "typebox";
import {
  COLAB_GPU_VARIANTS,
  COLAB_TPU_VARIANTS,
  type ComputeGpuVariant,
  type ComputeManager,
  type ComputeTpuVariant,
} from "@eta/compute";

const computeParameters = Type.Object(
  {
    action: Type.Union([
      Type.Literal("status"),
      Type.Literal("create_session"),
      Type.Literal("stop_session"),
      Type.Literal("exec"),
      Type.Literal("inspect_hardware"),
      Type.Literal("run_plugin"),
      Type.Literal("start_tunnel"),
      Type.Literal("stop_tunnel"),
      Type.Literal("upload"),
      Type.Literal("download"),
      Type.Literal("check_cost_guard"),
    ]),
    accountId: Type.Optional(Type.String({ minLength: 1 })),
    refresh: Type.Optional(Type.Boolean()),
    sessionName: Type.Optional(Type.String({ minLength: 1 })),
    gpu: Type.Optional(Type.Union(COLAB_GPU_VARIANTS.map((variant) => Type.Literal(variant)))),
    tpu: Type.Optional(Type.Union(COLAB_TPU_VARIANTS.map((variant) => Type.Literal(variant)))),
    highMem: Type.Optional(Type.Boolean()),
    minVramGb: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
    maxRetries: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
    code: Type.Optional(Type.String({ minLength: 1 })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1000, maximum: 600000 })),
    pluginId: Type.Optional(Type.String({ minLength: 1 })),
    params: Type.Optional(
      Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()])),
    ),
    autoForwardPort: Type.Optional(Type.Boolean()),
    localPort: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
    remotePort: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
    tunnelId: Type.Optional(Type.String({ minLength: 1 })),
    localPath: Type.Optional(Type.String({ minLength: 1 })),
    remotePath: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);

function jsonResult(payload: unknown, isError = false): ToolExecutionResult {
  return {
    output: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    isError,
  };
}

/** Exposes managed cloud compute (Colab runtimes, CU usage, tunnels, plugins) as an agent tool. */
export function createComputeExtension(manager: ComputeManager): Extension {
  const tool = defineTool({
    name: "compute",
    description: [
      "Manage cloud compute resources (Google Colab accounts, CU balance, GPU/TPU runtimes, remote Python execution, file transfer, local port forwards, and runtime plugins such as 'deploy-gguf').",
      "Use action='status' (with optional refresh:true) to inspect connected accounts, CU balance, burn rate, active sessions, tunnels, and available plugins.",
      "Use action='create_session' to provision a CPU/GPU/TPU runtime (supports highMem, minVramGb, and maxRetries for automatic release-and-retry if allocated VRAM is below target).",
      "Use action='exec' to run Python code on an active session, action='inspect_hardware' to check live GPU/VRAM, action='run_plugin' (e.g. pluginId='deploy-gguf') to deploy models or services, action='start_tunnel'/'stop_tunnel' to forward remote ports to 127.0.0.1, action='upload'/'download' for files, and action='stop_session' to release resources promptly when done.",
    ].join(" "),
    parameters: computeParameters,
    replay: "unsafe",
    executionMode: "sequential",
    execute: async (args): Promise<ToolExecutionResult> => {
      try {
        switch (args.action) {
          case "status": {
            const snap = args.refresh
              ? await manager.refresh(args.accountId)
              : await manager.snapshot();
            return jsonResult({ ok: true, snapshot: snap });
          }
          case "create_session": {
            const snap = await manager.createSession({
              ...(args.accountId ? { accountId: args.accountId } : {}),
              ...(args.sessionName ? { name: args.sessionName } : {}),
              ...(args.gpu ? { gpu: args.gpu as ComputeGpuVariant } : {}),
              ...(args.tpu ? { tpu: args.tpu as ComputeTpuVariant } : {}),
              ...(args.highMem ? { highMem: true } : {}),
              ...(args.minVramGb !== undefined ? { minVramGb: args.minVramGb } : {}),
              ...(args.maxRetries !== undefined ? { maxRetries: args.maxRetries } : {}),
            });
            return jsonResult({ ok: true, snapshot: snap });
          }
          case "stop_session": {
            const snap = await manager.snapshot();
            const accountId = args.accountId ?? snap.activeAccountId;
            if (!accountId || !args.sessionName) {
              return jsonResult(
                { ok: false, error: "accountId (or active account) and sessionName are required." },
                true,
              );
            }
            const next = await manager.stopSession(accountId, args.sessionName);
            return jsonResult({ ok: true, snapshot: next });
          }
          case "exec": {
            if (!args.sessionName || !args.code) {
              return jsonResult({ ok: false, error: "sessionName and code are required." }, true);
            }
            const result = await manager.execCode({
              ...(args.accountId ? { accountId: args.accountId } : {}),
              sessionName: args.sessionName,
              code: args.code,
              ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
            });
            return jsonResult({ ok: result.exitCode === 0, result }, result.exitCode !== 0);
          }
          case "inspect_hardware": {
            const snap = await manager.snapshot();
            const accountId = args.accountId ?? snap.activeAccountId;
            if (!accountId || !args.sessionName) {
              return jsonResult(
                { ok: false, error: "accountId (or active account) and sessionName are required." },
                true,
              );
            }
            const hardware = await manager.inspectSessionHardware(accountId, args.sessionName);
            return jsonResult({ ok: true, hardware });
          }
          case "run_plugin": {
            if (!args.sessionName || !args.pluginId) {
              return jsonResult(
                { ok: false, error: "sessionName and pluginId are required." },
                true,
              );
            }
            const run = await manager.runPlugin({
              ...(args.accountId ? { accountId: args.accountId } : {}),
              sessionName: args.sessionName,
              pluginId: args.pluginId,
              params: args.params ?? {},
              ...(args.autoForwardPort !== undefined
                ? { autoForwardPort: args.autoForwardPort }
                : {}),
              ...(args.localPort !== undefined ? { localPort: args.localPort } : {}),
            });
            return jsonResult({ ok: run.status === "succeeded", run }, run.status !== "succeeded");
          }
          case "start_tunnel": {
            if (
              !args.sessionName ||
              args.localPort === undefined ||
              args.remotePort === undefined
            ) {
              return jsonResult(
                { ok: false, error: "sessionName, localPort, and remotePort are required." },
                true,
              );
            }
            const tunnel = await manager.startTunnel({
              ...(args.accountId ? { accountId: args.accountId } : {}),
              sessionName: args.sessionName,
              localPort: args.localPort,
              remotePort: args.remotePort,
            });
            return jsonResult({ ok: true, tunnel });
          }
          case "stop_tunnel": {
            if (!args.tunnelId) {
              return jsonResult({ ok: false, error: "tunnelId is required." }, true);
            }
            const next = await manager.stopTunnel(args.tunnelId);
            return jsonResult({ ok: true, tunnels: next.tunnels });
          }
          case "upload": {
            if (!args.sessionName || !args.localPath || !args.remotePath) {
              return jsonResult(
                { ok: false, error: "sessionName, localPath, and remotePath are required." },
                true,
              );
            }
            await manager.uploadFile({
              ...(args.accountId ? { accountId: args.accountId } : {}),
              sessionName: args.sessionName,
              localPath: args.localPath,
              remotePath: args.remotePath,
            });
            return jsonResult({ ok: true });
          }
          case "download": {
            if (!args.sessionName || !args.localPath || !args.remotePath) {
              return jsonResult(
                { ok: false, error: "sessionName, localPath, and remotePath are required." },
                true,
              );
            }
            await manager.downloadFile({
              ...(args.accountId ? { accountId: args.accountId } : {}),
              sessionName: args.sessionName,
              localPath: args.localPath,
              remotePath: args.remotePath,
            });
            return jsonResult({ ok: true });
          }
          case "check_cost_guard": {
            const next = await manager.checkCostGuard(args.accountId);
            return jsonResult({ ok: true, guardEvents: next.guardEvents, sessions: next.sessions });
          }
        }
      } catch (error) {
        return jsonResult(
          { ok: false, error: error instanceof Error ? error.message : String(error) },
          true,
        );
      }
    },
  });

  return {
    name: "compute",
    tools: [tool],
  };
}
