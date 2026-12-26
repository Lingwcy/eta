export type SshSourceKind = "ssh-config" | "manual";

export interface SshTarget {
  readonly id: string;
  readonly label: string;
  readonly target: string;
  readonly alias: string;
  readonly host: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFiles: readonly string[];
  readonly proxyJump?: string;
  /** Set only when loaded from a non-default SSH config file (passed via `ssh -F`). */
  readonly configFile?: string;
  readonly sourceFile: string;
}

export interface SshDiscoverySnapshot {
  readonly configPath: string;
  readonly defaultConfigPath: string;
  readonly isDefaultConfig: boolean;
  readonly targets: readonly SshTarget[];
  readonly sshAvailable: boolean;
  readonly scannedAt: number;
  readonly error?: string;
}

export interface SshBinding {
  readonly target: string;
  readonly label?: string;
  readonly host?: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFile?: string;
  readonly proxyJump?: string;
  readonly configFile?: string;
  readonly remoteCwd?: string;
  /** Accepts legacy persisted source tokens from older catalogs alongside `"ssh-config" | "manual"`. */
  readonly source?: SshSourceKind | (string & {});
}

export type SshProbeErrorCode =
  | "unreachable"
  | "auth_failed"
  | "host_key"
  | "timeout"
  | "invalid_target"
  | "ssh_unavailable"
  | "unknown";

export interface SshProbeResult {
  readonly ok: boolean;
  readonly target: string;
  readonly latencyMs: number;
  readonly homeDir?: string;
  readonly hostname?: string;
  readonly platform?: string;
  readonly cwd?: string;
  readonly error?: string;
  readonly errorCode?: SshProbeErrorCode;
}

export interface SshAuthPrompt {
  readonly id: string;
  readonly message: string;
  /** True for passwords/passphrases/OTPs; false for yes/no host-key confirmations. */
  readonly secret: boolean;
}

export type SshConnectState =
  | { readonly id: string; readonly status: "connecting"; readonly target: string }
  | {
      readonly id: string;
      readonly status: "prompt";
      readonly target: string;
      readonly prompt: SshAuthPrompt;
    }
  | {
      readonly id: string;
      readonly status: "connected";
      readonly target: string;
      readonly result: SshProbeResult;
    }
  | {
      readonly id: string;
      readonly status: "failed";
      readonly target: string;
      readonly error: string;
      readonly errorCode?: SshProbeErrorCode;
    }
  | { readonly id: string; readonly status: "cancelled"; readonly target: string };

export interface SshRemoteDirEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "dir" | "file";
  readonly hidden: boolean;
}

export interface SshRemoteDirListing {
  readonly path: string;
  readonly parent?: string;
  readonly entries: readonly SshRemoteDirEntry[];
}
