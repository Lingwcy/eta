import { Schema } from "effect";
import { COMPUTE_PROVIDERS } from "@eta/compute/types";
import type { DesktopApplication } from "./bootstrap.ts";

const Id = Schema.NonEmptyString;
const AuthStrategy = Schema.Literals(["oauth2", "adc", "token"]);
const TpuVariant = Schema.Literals(["V5E1", "V6E1"]);
const PluginCategory = Schema.Literals(["model-serving", "workspace", "diagnostics", "custom"]);
const PluginParamValue = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]);

export const ComputeCommandSchemas = [
  Schema.Struct({ type: Schema.Literal("compute-snapshot") }),
  Schema.Struct({ type: Schema.Literal("compute-refresh"), accountId: Schema.optional(Id) }),
  Schema.Struct({ type: Schema.Literal("compute-preview-switch"), toAccountId: Id }),
  Schema.Struct({
    type: Schema.Literal("compute-add-account"),
    input: Schema.Struct({
      provider: Schema.Literals(COMPUTE_PROVIDERS),
      label: Id,
      authStrategy: Schema.optional(AuthStrategy),
      configPath: Schema.optional(Id),
      oauthConfigPath: Schema.optional(Id),
      apiKey: Schema.optional(Id),
      apiBaseUrl: Schema.optional(Id),
      defaultImage: Schema.optional(Id),
      defaultRegion: Schema.optional(Id),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("compute-update-account"),
    input: Schema.Struct({
      accountId: Id,
      label: Schema.optional(Id),
      authStrategy: Schema.optional(AuthStrategy),
      configPath: Schema.optional(Id),
      oauthConfigPath: Schema.optional(Schema.NullOr(Schema.String)),
      apiKey: Schema.optional(Schema.NullOr(Schema.String)),
      apiBaseUrl: Schema.optional(Schema.NullOr(Schema.String)),
      defaultImage: Schema.optional(Schema.NullOr(Schema.String)),
      defaultRegion: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  }),
  Schema.Struct({ type: Schema.Literal("compute-remove-account"), accountId: Id }),
  Schema.Struct({ type: Schema.Literal("compute-select-account"), accountId: Id }),
  Schema.Struct({
    type: Schema.Literal("compute-update-cost-guard"),
    accountId: Id,
    patch: Schema.Struct({
      enabled: Schema.optional(Schema.Boolean),
      pollIntervalSec: Schema.optional(Schema.Finite),
      balanceFloorCu: Schema.optional(Schema.NullOr(Schema.Finite)),
      sessionSpendCapCu: Schema.optional(Schema.NullOr(Schema.Finite)),
      maxRuntimeMinutes: Schema.optional(Schema.NullOr(Schema.Finite)),
      idleStopMinutes: Schema.optional(Schema.NullOr(Schema.Finite)),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("compute-check-cost-guard"),
    accountId: Schema.optional(Id),
  }),
  Schema.Struct({
    type: Schema.Literal("compute-create-session"),
    input: Schema.Struct({
      accountId: Schema.optional(Id),
      name: Schema.optional(Id),
      gpu: Schema.optional(Id),
      tpu: Schema.optional(TpuVariant),
      gpuCount: Schema.optional(Schema.Int),
      image: Schema.optional(Id),
      diskGb: Schema.optional(Schema.Int),
      region: Schema.optional(Id),
      highMem: Schema.optional(Schema.Boolean),
      minVramGb: Schema.optional(Schema.Finite),
      maxRetries: Schema.optional(Schema.Finite),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("compute-start-session"),
    accountId: Id,
    sessionName: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("compute-stop-session"),
    accountId: Id,
    sessionName: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("compute-restart-kernel"),
    accountId: Id,
    sessionName: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("compute-session-url"),
    accountId: Id,
    sessionName: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("compute-inspect-hardware"),
    accountId: Id,
    sessionName: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("compute-exec"),
    input: Schema.Struct({
      accountId: Schema.optional(Id),
      sessionName: Schema.optional(Id),
      code: Id,
      timeoutMs: Schema.optional(Schema.Finite),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("compute-upload-file"),
    input: Schema.Struct({
      accountId: Schema.optional(Id),
      sessionName: Schema.optional(Id),
      localPath: Id,
      remotePath: Id,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("compute-download-file"),
    input: Schema.Struct({
      accountId: Schema.optional(Id),
      sessionName: Schema.optional(Id),
      localPath: Id,
      remotePath: Id,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("compute-start-tunnel"),
    input: Schema.Struct({
      accountId: Schema.optional(Id),
      sessionName: Schema.optional(Id),
      localPort: Schema.Int,
      remotePort: Schema.Int,
    }),
  }),
  Schema.Struct({ type: Schema.Literal("compute-stop-tunnel"), tunnelId: Id }),
  Schema.Struct({
    type: Schema.Literal("compute-run-plugin"),
    input: Schema.Struct({
      accountId: Schema.optional(Id),
      sessionName: Schema.optional(Id),
      pluginId: Id,
      params: Schema.Record(Schema.String, PluginParamValue),
      autoForwardPort: Schema.optional(Schema.Boolean),
      localPort: Schema.optional(Schema.Int),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("compute-save-custom-plugin"),
    input: Schema.Struct({
      id: Schema.optional(Id),
      name: Id,
      description: Schema.String,
      category: Schema.optional(PluginCategory),
      defaultRemotePort: Schema.optional(Schema.Int),
      scriptTemplate: Id,
      parameters: Schema.optional(
        Schema.Array(
          Schema.Struct({
            key: Id,
            label: Id,
            description: Schema.optional(Schema.String),
            type: Schema.Literals(["string", "number", "boolean", "select"]),
            required: Schema.optional(Schema.Boolean),
            defaultValue: Schema.optional(PluginParamValue),
            placeholder: Schema.optional(Schema.String),
            options: Schema.optional(Schema.Array(Schema.String)),
          }),
        ),
      ),
    }),
  }),
  Schema.Struct({ type: Schema.Literal("compute-remove-custom-plugin"), pluginId: Id }),
] as const;

export const ComputeCommandUnion = Schema.Union(ComputeCommandSchemas);
export type ComputeCommand = typeof ComputeCommandUnion.Type;

export function isComputeCommand(command: { type: string }): command is ComputeCommand {
  return command.type.startsWith("compute-");
}

export function dispatchComputeCommand(
  application: DesktopApplication,
  command: ComputeCommand,
): Promise<unknown> {
  switch (command.type) {
    case "compute-snapshot":
      return application.computeSnapshot();
    case "compute-refresh":
      return application.computeRefresh(command.accountId);
    case "compute-preview-switch":
      return application.computePreviewSwitch(command.toAccountId);
    case "compute-add-account":
      return application.computeAddAccount(command.input);
    case "compute-update-account":
      return application.computeUpdateAccount(command.input);
    case "compute-remove-account":
      return application.computeRemoveAccount(command.accountId);
    case "compute-select-account":
      return application.computeSelectAccount(command.accountId);
    case "compute-update-cost-guard":
      return application.computeUpdateCostGuard(command.accountId, command.patch);
    case "compute-check-cost-guard":
      return application.computeCheckCostGuard(command.accountId);
    case "compute-create-session":
      return application.computeCreateSession(command.input);
    case "compute-start-session":
      return application.computeStartSession(command.accountId, command.sessionName);
    case "compute-stop-session":
      return application.computeStopSession(command.accountId, command.sessionName);
    case "compute-restart-kernel":
      return application.computeRestartKernel(command.accountId, command.sessionName);
    case "compute-session-url":
      return application.computeSessionUrl(command.accountId, command.sessionName);
    case "compute-inspect-hardware":
      return application.computeInspectHardware(command.accountId, command.sessionName);
    case "compute-exec":
      return application.computeExec(command.input);
    case "compute-upload-file":
      return application.computeUploadFile(command.input);
    case "compute-download-file":
      return application.computeDownloadFile(command.input);
    case "compute-start-tunnel":
      return application.computeStartTunnel(command.input);
    case "compute-stop-tunnel":
      return application.computeStopTunnel(command.tunnelId);
    case "compute-run-plugin":
      return application.computeRunPlugin(command.input);
    case "compute-save-custom-plugin":
      return application.computeSaveCustomPlugin(command.input);
    case "compute-remove-custom-plugin":
      return application.computeRemoveCustomPlugin(command.pluginId);
  }
}
