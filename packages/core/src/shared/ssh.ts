import { Schema } from "effect";
import { isValidSshToken } from "@eta/ssh/parse";
import type {
  SshAgentKey,
  SshAuthKind,
  SshBinding,
  SshDiscoverySnapshot,
  SshKeyFile,
  SshProbeErrorCode,
  SshProbeResult,
  SshSourceKind,
  SshTarget,
} from "@eta/ssh/types";

export type {
  SshAgentKey,
  SshAuthKind,
  SshBinding,
  SshDiscoverySnapshot,
  SshKeyFile,
  SshProbeErrorCode,
  SshProbeResult,
  SshSourceKind,
  SshTarget,
};

export const sshSourceKinds = [
  "ssh-config",
  "vscode",
  "cursor",
  "windsurf",
  "trae",
  "jetbrains",
  "tabby",
  "windterm",
  "iterm2",
  "finalshell",
  "xshell",
  "mobaxterm",
  "known-hosts",
  "manual",
] as const satisfies readonly SshSourceKind[];

export const SshSourceKindSchema = Schema.Literals(sshSourceKinds);

const SshTokenSchema = Schema.NonEmptyString.check(
  Schema.makeFilter(isValidSshToken, {
    message:
      "Expected a valid SSH identifier without whitespace, control characters, or leading '-'",
  }),
);

const SshProxyJumpSchema = Schema.NonEmptyString.check(
  Schema.makeFilter((value) => value.split(",").every((hop) => isValidSshToken(hop.trim())), {
    message: "Expected valid comma-separated SSH proxy jump hosts",
  }),
);

const SshSafePathSchema = Schema.NonEmptyString.check(
  Schema.makeFilter((value) => !/[\0\r\n]/.test(value), {
    message: "Expected path without control characters",
  }),
);

const SshPortSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(
  Schema.isLessThanOrEqualTo(65535),
);

export const SshBindingSchema = Schema.Struct({
  target: SshTokenSchema,
  label: Schema.optionalKey(SshSafePathSchema),
  host: Schema.optionalKey(SshTokenSchema),
  user: Schema.optionalKey(SshTokenSchema),
  port: Schema.optionalKey(SshPortSchema),
  identityFile: Schema.optionalKey(SshSafePathSchema),
  proxyJump: Schema.optionalKey(SshProxyJumpSchema),
  configFile: Schema.optionalKey(SshSafePathSchema),
  remoteCwd: Schema.optionalKey(SshSafePathSchema),
  source: Schema.optionalKey(SshSourceKindSchema),
});

export function sshBindingEquals(a: SshBinding | undefined, b: SshBinding | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.target === b.target &&
    (a.host ?? undefined) === (b.host ?? undefined) &&
    (a.user ?? undefined) === (b.user ?? undefined) &&
    (a.port ?? undefined) === (b.port ?? undefined) &&
    (a.identityFile ?? undefined) === (b.identityFile ?? undefined) &&
    (a.proxyJump ?? undefined) === (b.proxyJump ?? undefined) &&
    (a.configFile ?? undefined) === (b.configFile ?? undefined) &&
    (a.remoteCwd ?? undefined) === (b.remoteCwd ?? undefined)
  );
}
