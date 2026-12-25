export type SshSourceKind =
  | "ssh-config"
  | "vscode"
  | "cursor"
  | "windsurf"
  | "trae"
  | "jetbrains"
  | "tabby"
  | "windterm"
  | "iterm2"
  | "finalshell"
  | "xshell"
  | "mobaxterm"
  | "known-hosts"
  | "manual";

export type SshAuthKind = "agent" | "identity-file" | "ssh-config" | "unknown";

export interface SshKeyFile {
  readonly path: string;
  readonly name: string;
  readonly encrypted: boolean;
  readonly type?: string;
}

export interface SshAgentKey {
  readonly fingerprint: string;
  readonly type: string;
  readonly comment?: string;
}

export interface SshTarget {
  readonly id: string;
  readonly label: string;
  readonly target: string;
  readonly alias?: string;
  readonly host: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFiles: readonly string[];
  readonly proxyJump?: string;
  readonly configFile?: string;
  readonly sources: readonly SshSourceKind[];
  readonly sourceDetail?: string;
  readonly remotePaths: readonly string[];
  readonly authKind: SshAuthKind;
}

export interface SshDiscoverySnapshot {
  readonly targets: readonly SshTarget[];
  readonly keys: readonly SshKeyFile[];
  readonly agentKeys: readonly SshAgentKey[];
  readonly agentAvailable: boolean;
  readonly sshAvailable: boolean;
  readonly scannedAt: number;
  readonly scannedSources: readonly SshSourceKind[];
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
  readonly source?: SshSourceKind;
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
