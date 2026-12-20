import { defineTool } from "@eta/agent";
import type { Extension, ToolExecutionResult } from "@eta/agent";
import { Type } from "typebox";
import { COLAB_TPU_VARIANTS, type ComputeManager, type ComputeTpuVariant } from "@eta/compute";

const computeParameters = Type.Object(
  {
    action: Type.Union([
      Type.Literal("status"),
      Type.Literal("create_session"),
      Type.Literal("start_session"),
      Type.Literal("stop_session"),
      Type.Literal("restart_kernel"),
      Type.Literal("session_url"),
      Type.Literal("exec"),
      Type.Literal("inspect_hardware"),
      Type.Literal("run_plugin"),
      Type.Literal("start_tunnel"),
      Type.Literal("stop_tunnel"),
      Type.Literal("upload"),
      Type.Literal("download"),
      Type.Literal("check_cost_guard"),
    ]),
    accountId: Type.Optional(
      Type.String({
        minLength: 1,
        description: "Compute account ID. Omit to use the active account.",
      }),
    ),
    refresh: Type.Optional(
      Type.Boolean({
        description: "For status: force a live CLI refresh instead of cached state.",
      }),
    ),
    sessionName: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "Canonical session name (e.g. 'svp-challenge' from snapshot.sessions[accountId][i].name). Optional when exactly one active session exists; required when multiple sessions are active.",
      }),
    ),
    gpu: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "Provider-specific GPU variant/spec ID (e.g. Colab 'L4'/'A100', AutoDL 'v-48g'/'h800', RunPod 'NVIDIA GeForce RTX 4090', Vast.ai 'RTX 4090').",
      }),
    ),
    tpu: Type.Optional(Type.Union(COLAB_TPU_VARIANTS.map((variant) => Type.Literal(variant)))),
    gpuCount: Type.Optional(Type.Integer({ minimum: 1, maximum: 16 })),
    image: Type.Optional(
      Type.String({
        minLength: 1,
        description:
          "Container image tag or provider image UUID (required by AutoDL when no account default is set).",
      }),
    ),
    diskGb: Type.Optional(Type.Integer({ minimum: 0, maximum: 2000 })),
    region: Type.Optional(Type.String({ minLength: 1 })),
    highMem: Type.Optional(Type.Boolean()),
    minVramGb: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
    maxRetries: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
    code: Type.Optional(
      Type.String({
        minLength: 1,
        description: "Python code to run (required for action='exec').",
      }),
    ),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1000, maximum: 600000 })),
    pluginId: Type.Optional(
      Type.String({
        minLength: 1,
        description: "Plugin ID such as 'deploy-gguf', 'jupyter-lab', or 'gpu-benchmark'.",
      }),
    ),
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

const computeResultSchema = Type.Object(
  {
    ok: Type.Boolean(),
    action: Type.Optional(Type.String()),
    sessionName: Type.Optional(Type.String()),
    availableSessions: Type.Optional(Type.Array(Type.String())),
    snapshot: Type.Optional(Type.Unknown()),
    result: Type.Optional(Type.Unknown()),
    hardware: Type.Optional(Type.Unknown()),
    run: Type.Optional(Type.Unknown()),
    tunnel: Type.Optional(Type.Unknown()),
    tunnels: Type.Optional(Type.Unknown()),
    url: Type.Optional(Type.String()),
    guardEvents: Type.Optional(Type.Unknown()),
    sessions: Type.Optional(Type.Unknown()),
    error: Type.Optional(Type.String()),
    hint: Type.Optional(Type.String()),
  },
  { additionalProperties: true },
);

function structuredResult(payload: Record<string, unknown>, isError = false): ToolExecutionResult {
  const text = JSON.stringify(payload, null, 2);
  return {
    output: [{ type: "text", text }],
    structuredOutput: JSON.parse(text),
    isError,
  };
}

/** Exposes managed cloud compute (Colab, AutoDL, RunPod, Vast.ai) as an agent tool. */
export function createComputeExtension(manager: ComputeManager): Extension {
  const tool = defineTool({
    name: "compute",
    description: [
      "Manage cloud compute resources across Google Colab, AutoDL, RunPod, and Vast.ai (accounts, balances/CU, GPU/TPU instances, start/stop lifecycle, remote Python execution on supported providers, file transfer, SSH port forwards, and runtime plugins such as 'deploy-gguf').",
      "Returns a structured JSON object directly (no JSON.parse needed in Code mode).",
      "Use action='status' (with optional refresh:true) to inspect connected accounts, balances and currencies (CU/CNY/USD), burn rate, active/stopped sessions (each session's `name` is the canonical ID accepted by follow-up calls), tunnels, and plugins.",
      "For single-session actions (exec, inspect_hardware, start_session, stop_session, restart_kernel, session_url, run_plugin, start_tunnel, upload, download), `sessionName` can be omitted when exactly one active session exists — it will be selected automatically. When multiple sessions exist, pass the canonical `session.name`.",
      "Use action='create_session' to provision a runtime (supports gpu, tpu, gpuCount, image, diskGb, region, highMem, minVramGb, and maxRetries). Use action='start_session' to power on a stopped AutoDL/RunPod/Vast.ai instance. Always stop unused runtimes with stop_session to save balance/CU.",
    ].join(" "),
    parameters: computeParameters,
    structuredOutputSchema: computeResultSchema,
    replay: "unsafe",
    executionMode: "sequential",
    execute: async (args): Promise<ToolExecutionResult> => {
      try {
        switch (args.action) {
          case "status": {
            const snap = args.refresh
              ? await manager.refresh(args.accountId)
              : await manager.snapshot();
            const activeId = args.accountId ?? snap.activeAccountId ?? undefined;
            const availableSessions = await manager.availableSessionNames(activeId);
            return structuredResult({
              ok: true,
              action: args.action,
              availableSessions,
              snapshot: snap,
            });
          }
          case "create_session": {
            const snap = await manager.createSession({
              ...(args.accountId ? { accountId: args.accountId } : {}),
              ...(args.sessionName ? { name: args.sessionName } : {}),
              ...(args.gpu ? { gpu: args.gpu } : {}),
              ...(args.tpu ? { tpu: args.tpu as ComputeTpuVariant } : {}),
              ...(args.gpuCount !== undefined ? { gpuCount: args.gpuCount } : {}),
              ...(args.image ? { image: args.image } : {}),
              ...(args.diskGb !== undefined ? { diskGb: args.diskGb } : {}),
              ...(args.region ? { region: args.region } : {}),
              ...(args.highMem ? { highMem: true } : {}),
              ...(args.minVramGb !== undefined ? { minVramGb: args.minVramGb } : {}),
              ...(args.maxRetries !== undefined ? { maxRetries: args.maxRetries } : {}),
            });
            const availableSessions = await manager.availableSessionNames(
              args.accountId ?? snap.activeAccountId ?? undefined,
            );
            return structuredResult({
              ok: true,
              action: args.action,
              ...(availableSessions[0] ? { sessionName: availableSessions[0] } : {}),
              availableSessions,
              snapshot: snap,
            });
          }
          case "start_session": {
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            const next = await manager.startSession(account.id, sessionName);
            const availableSessions = await manager.availableSessionNames(account.id);
            return structuredResult({
              ok: true,
              action: args.action,
              sessionName,
              availableSessions,
              snapshot: next,
            });
          }
          case "stop_session": {
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            const next = await manager.stopSession(account.id, sessionName);
            const availableSessions = await manager.availableSessionNames(account.id);
            return structuredResult({
              ok: true,
              action: args.action,
              sessionName,
              availableSessions,
              snapshot: next,
            });
          }
          case "restart_kernel": {
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            const next = await manager.restartKernel(account.id, sessionName);
            return structuredResult({
              ok: true,
              action: args.action,
              sessionName,
              snapshot: next,
            });
          }
          case "session_url": {
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            const url = await manager.getSessionUrl(account.id, sessionName);
            return structuredResult({ ok: true, action: args.action, sessionName, url });
          }
          case "exec": {
            if (!args.code) {
              const availableSessions = await manager.availableSessionNames(args.accountId);
              return structuredResult(
                {
                  ok: false,
                  action: args.action,
                  error: "Parameter 'code' is required for action='exec'.",
                  availableSessions,
                },
                true,
              );
            }
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            const result = await manager.execCode({
              accountId: account.id,
              sessionName,
              code: args.code,
              ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
            });
            return structuredResult(
              { ok: result.exitCode === 0, action: args.action, sessionName, result },
              result.exitCode !== 0,
            );
          }
          case "inspect_hardware": {
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            const hardware = await manager.inspectSessionHardware(account.id, sessionName);
            return structuredResult({ ok: true, action: args.action, sessionName, hardware });
          }
          case "run_plugin": {
            if (!args.pluginId) {
              return structuredResult(
                {
                  ok: false,
                  action: args.action,
                  error: "Parameter 'pluginId' is required for action='run_plugin'.",
                  hint: "Available built-in plugins: deploy-gguf, jupyter-lab, gpu-benchmark.",
                },
                true,
              );
            }
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            const run = await manager.runPlugin({
              accountId: account.id,
              sessionName,
              pluginId: args.pluginId,
              params: args.params ?? {},
              ...(args.autoForwardPort !== undefined
                ? { autoForwardPort: args.autoForwardPort }
                : {}),
              ...(args.localPort !== undefined ? { localPort: args.localPort } : {}),
            });
            return structuredResult(
              { ok: run.status === "succeeded", action: args.action, sessionName, run },
              run.status !== "succeeded",
            );
          }
          case "start_tunnel": {
            if (args.localPort === undefined || args.remotePort === undefined) {
              return structuredResult(
                {
                  ok: false,
                  action: args.action,
                  error: "Parameters 'localPort' and 'remotePort' are required for start_tunnel.",
                },
                true,
              );
            }
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            const tunnel = await manager.startTunnel({
              accountId: account.id,
              sessionName,
              localPort: args.localPort,
              remotePort: args.remotePort,
            });
            return structuredResult({ ok: true, action: args.action, sessionName, tunnel });
          }
          case "stop_tunnel": {
            if (!args.tunnelId) {
              return structuredResult(
                { ok: false, action: args.action, error: "Parameter 'tunnelId' is required." },
                true,
              );
            }
            const next = await manager.stopTunnel(args.tunnelId);
            return structuredResult({ ok: true, action: args.action, tunnels: next.tunnels });
          }
          case "upload": {
            if (!args.localPath || !args.remotePath) {
              return structuredResult(
                {
                  ok: false,
                  action: args.action,
                  error: "Parameters 'localPath' and 'remotePath' are required for upload.",
                },
                true,
              );
            }
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            await manager.uploadFile({
              accountId: account.id,
              sessionName,
              localPath: args.localPath,
              remotePath: args.remotePath,
            });
            return structuredResult({ ok: true, action: args.action, sessionName });
          }
          case "download": {
            if (!args.localPath || !args.remotePath) {
              return structuredResult(
                {
                  ok: false,
                  action: args.action,
                  error: "Parameters 'localPath' and 'remotePath' are required for download.",
                },
                true,
              );
            }
            const { account, sessionName } = await manager.resolveSession(
              args.accountId,
              args.sessionName,
            );
            await manager.downloadFile({
              accountId: account.id,
              sessionName,
              localPath: args.localPath,
              remotePath: args.remotePath,
            });
            return structuredResult({ ok: true, action: args.action, sessionName });
          }
          case "check_cost_guard": {
            const next = await manager.checkCostGuard(args.accountId);
            return structuredResult({
              ok: true,
              action: args.action,
              guardEvents: next.guardEvents,
              sessions: next.sessions,
            });
          }
        }
      } catch (error) {
        const availableSessions = await manager
          .availableSessionNames(args.accountId)
          .catch(() => [] as string[]);
        const message = error instanceof Error ? error.message : String(error);
        const hint =
          availableSessions.length > 0
            ? `Pass one of availableSessions as sessionName (or omit sessionName when only one is active): ${availableSessions.join(", ")}.`
            : "Call compute({ action: 'status', refresh: true }) or create_session first.";
        return structuredResult(
          {
            ok: false,
            action: args.action,
            error: message,
            availableSessions,
            hint,
          },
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
