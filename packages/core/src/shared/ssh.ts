import { Schema } from "effect";
import { isValidSshToken } from "@eta/ssh/parse";
import type {
  SshAuthPrompt,
  SshBinding,
  SshConnectState,
  SshDiscoverySnapshot,
  SshProbeErrorCode,
  SshProbeResult,
  SshRemoteDirEntry,
  SshRemoteDirListing,
  SshSourceKind,
  SshTarget,
} from "@eta/ssh/types";

export type {
  SshAuthPrompt,
  SshBinding,
  SshConnectState,
  SshDiscoverySnapshot,
  SshProbeErrorCode,
  SshProbeResult,
  SshRemoteDirEntry,
  SshRemoteDirListing,
  SshSourceKind,
  SshTarget,
};

export const sshSourceKinds = ["ssh-config", "manual"] as const satisfies readonly SshSourceKind[];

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
  // Keep open token validation so legacy persisted catalogs with older source labels still decode.
  source: Schema.optionalKey(SshTokenSchema),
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
