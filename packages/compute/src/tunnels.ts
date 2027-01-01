import { randomUUID } from "node:crypto";
import {
  ComputeError,
  type ComputeProviderAdapter,
  type ComputeTunnel,
  type StoredComputeAccount,
} from "./types.ts";
import {
  nodeTunnelSpawner,
  type SpawnedTunnelProcess,
  type TunnelSpawner,
} from "./colab/runner.ts";

interface ManagedTunnel {
  info: ComputeTunnel;
  process: SpawnedTunnelProcess;
  readyTimer?: ReturnType<typeof setTimeout>;
}

const MAX_LOG_LINES = 50;
const MAX_TERMINATED_TUNNELS = 50;

function validatePort(port: number, label: string): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ComputeError("InvalidInput", `${label} must be an integer between 1 and 65535.`);
  }
  return port;
}

export class TunnelManager {
  private readonly spawner: TunnelSpawner;
  private readonly tunnels = new Map<string, ManagedTunnel>();
  private readonly onChange: () => void;

  constructor(options: { spawner?: TunnelSpawner; onChange: () => void }) {
    this.spawner = options.spawner ?? nodeTunnelSpawner;
    this.onChange = options.onChange;
  }

  list(): ComputeTunnel[] {
    return [...this.tunnels.values()].map((entry) => ({
      ...entry.info,
      logs: [...entry.info.logs],
    }));
  }

  activeSessionNames(accountId: string): Set<string> {
    const names = new Set<string>();
    for (const entry of this.tunnels.values()) {
      if (
        entry.info.accountId === accountId &&
        (entry.info.status === "starting" || entry.info.status === "active")
      ) {
        names.add(entry.info.sessionName);
      }
    }
    return names;
  }

  start(input: {
    account: StoredComputeAccount;
    adapter: ComputeProviderAdapter;
    sessionName: string;
    localPort: number;
    remotePort: number;
  }): ComputeTunnel {
    const localPort = validatePort(input.localPort, "Local port");
    const remotePort = validatePort(input.remotePort, "Remote port");

    for (const existing of this.tunnels.values()) {
      if (
        existing.info.localPort === localPort &&
        (existing.info.status === "starting" || existing.info.status === "active")
      ) {
        throw new ComputeError(
          "TunnelFailed",
          `Local port 127.0.0.1:${localPort} is already forwarded to ${existing.info.sessionName}:${existing.info.remotePort}.`,
        );
      }
    }

    let sshArgs: string[];
    if (input.adapter.buildSshTunnelArgs) {
      sshArgs = input.adapter.buildSshTunnelArgs(
        input.account,
        input.sessionName,
        localPort,
        remotePort,
      );
    } else if (input.adapter.buildSshProxyCommand) {
      const proxyCommand = input.adapter.buildSshProxyCommand(input.account, input.sessionName);
      sshArgs = [
        "-N",
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ServerAliveInterval=30",
        "-o",
        "ServerAliveCountMax=3",
        "-o",
        "StrictHostKeyChecking=no",
        "-o",
        "UserKnownHostsFile=/dev/null",
        "-o",
        `ProxyCommand=${proxyCommand}`,
        "-L",
        `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
        "--",
        `root@${input.account.provider}`,
      ];
    } else {
      throw new ComputeError(
        "TunnelFailed",
        `Provider '${input.account.provider}' does not support SSH port forwarding.`,
      );
    }

    const id = `tunnel-${randomUUID().slice(0, 8)}`;
    const proc = this.spawner("ssh", sshArgs);
    const logs: string[] = [];

    const info: ComputeTunnel = {
      id,
      accountId: input.account.id,
      sessionName: input.sessionName,
      localHost: "127.0.0.1",
      localPort,
      remotePort,
      status: "starting",
      url: `http://127.0.0.1:${localPort}`,
      startedAt: Date.now(),
      logs,
    };

    const managed: ManagedTunnel = { info, process: proc };
    // Register before attaching listeners so synchronous error/exit events are observed.
    this.tunnels.set(id, managed);

    const isActiveEntry = () =>
      this.tunnels.get(id) === managed && (info.status === "starting" || info.status === "active");

    const pushLogLines = (chunk: string): boolean => {
      const lines = chunk
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (!lines.length) return false;
      logs.push(...lines);
      if (logs.length > MAX_LOG_LINES) {
        logs.splice(0, logs.length - MAX_LOG_LINES);
      }
      return true;
    };

    const appendLog = (chunk: string) => {
      if (!isActiveEntry()) return;
      if (pushLogLines(chunk)) this.onChange();
    };

    // If ssh stays alive past the initial handshake window without exiting, mark active.
    managed.readyTimer = setTimeout(() => {
      if (this.tunnels.get(id) === managed && info.status === "starting") {
        info.status = "active";
        this.onChange();
      }
    }, 1500);
    managed.readyTimer.unref?.();

    proc.onStdout(appendLog);
    proc.onStderr(appendLog);
    proc.onError((error) => {
      clearTimeout(managed.readyTimer);
      if (!isActiveEntry()) return;
      info.status = "error";
      info.lastError = error.message;
      pushLogLines(error.message);
      this.pruneTerminated();
      this.onChange();
    });
    proc.onExit((code, signal) => {
      clearTimeout(managed.readyTimer);
      if (!isActiveEntry()) return;
      if (code === 0 || signal === "SIGTERM") {
        info.status = "stopped";
      } else {
        info.status = "error";
        info.lastError = logs.at(-1) ?? `SSH tunnel exited unexpectedly (code ${code ?? "null"})`;
      }
      this.pruneTerminated();
      this.onChange();
    });

    this.onChange();
    return { ...info, logs: [...logs] };
  }

  private pruneTerminated(): void {
    const terminatedIds: string[] = [];
    for (const [id, entry] of this.tunnels) {
      if (entry.info.status === "stopped" || entry.info.status === "error") {
        terminatedIds.push(id);
      }
    }
    const excess = terminatedIds.length - MAX_TERMINATED_TUNNELS;
    for (let i = 0; i < excess; i++) {
      this.tunnels.delete(terminatedIds[i]!);
    }
  }

  private teardownEntry(id: string, entry: ManagedTunnel): void {
    clearTimeout(entry.readyTimer);
    entry.info.status = "stopped";
    this.tunnels.delete(id);
    try {
      entry.process.kill();
    } catch {
      // Process may have already exited.
    }
  }

  stop(tunnelId: string): boolean {
    const entry = this.tunnels.get(tunnelId);
    if (!entry) return false;
    this.teardownEntry(tunnelId, entry);
    this.onChange();
    return true;
  }

  stopForSession(accountId: string, sessionName: string): void {
    let changed = false;
    for (const [id, entry] of this.tunnels) {
      if (entry.info.accountId === accountId && entry.info.sessionName === sessionName) {
        this.teardownEntry(id, entry);
        changed = true;
      }
    }
    if (changed) this.onChange();
  }

  stopForAccount(accountId: string): void {
    let changed = false;
    for (const [id, entry] of this.tunnels) {
      if (entry.info.accountId === accountId) {
        this.teardownEntry(id, entry);
        changed = true;
      }
    }
    if (changed) this.onChange();
  }

  dispose(): void {
    for (const [id, entry] of this.tunnels) {
      this.teardownEntry(id, entry);
    }
  }
}
