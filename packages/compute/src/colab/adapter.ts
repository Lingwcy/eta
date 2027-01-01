import {
  COLAB_GPU_VARIANTS,
  COLAB_TPU_VARIANTS,
  COMPUTE_PROVIDER_CAPABILITIES,
  ComputeError,
  type ComputeAccount,
  type ComputeCliStatus,
  type ComputeExecResult,
  type ComputeGpuVariant,
  type ComputeHardwareInfo,
  type ComputeProviderAdapter,
  type ComputeSession,
  type ComputeUsage,
  type CreateComputeSessionInput,
} from "../types.ts";
import {
  normalizeColabSessionName,
  parseColabCreatedSessionName,
  parseColabSessions,
  parseColabUrl,
  parseColabUsage,
  parseColabVersion,
  parseHardwareProbeJson,
  stripColabNoise,
} from "./parser.ts";
import { nodeCommandRunner, resolveColabBinary, type CommandRunner } from "./runner.ts";

export interface ColabAdapterOptions {
  binaryPath?: string;
  runner?: CommandRunner;
  timeoutMs?: number;
}

const SESSION_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

const HARDWARE_PROBE_PYTHON = `
import json, os, shutil, subprocess
out = {}
try:
    raw = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=name,memory.total,memory.used,utilization.gpu", "--format=csv,noheader,nounits"],
        text=True, stderr=subprocess.DEVNULL, timeout=10
    ).strip().splitlines()
    if raw:
        parts = [p.strip() for p in raw[0].split(",")]
        if len(parts) >= 2:
            out["gpuName"] = parts[0]
            out["vramTotalMb"] = float(parts[1])
        if len(parts) >= 3:
            out["vramUsedMb"] = float(parts[2])
        if len(parts) >= 4:
            out["gpuUtilizationPct"] = float(parts[3])
except Exception:
    pass
try:
    with open("/proc/meminfo") as f:
        for line in f:
            if line.startswith("MemTotal:"):
                out["ramTotalGb"] = int(line.split()[1]) / (1024 * 1024)
                break
except Exception:
    pass
try:
    usage = shutil.disk_usage("/content" if os.path.exists("/content") else "/")
    out["diskFreeGb"] = usage.free / (1024 ** 3)
except Exception:
    pass
print("__ETA_HW__" + json.dumps(out) + "__ETA_HW__")
`.trim();

function quoteSshProxyCommandArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new ComputeError(
      "InvalidInput",
      "SSH ProxyCommand arguments must not contain NUL or newline characters.",
    );
  }
  // OpenSSH expands `%` tokens in ProxyCommand before passing the string to /bin/sh.
  return `'${arg.replaceAll("%", "%%").replaceAll("'", "'\\''")}'`;
}

function buildGlobalArgs(account: ComputeAccount): string[] {
  const args: string[] = ["--auth", account.authStrategy];
  if (account.configPath) {
    args.push("--config", account.configPath);
  }
  if (account.oauthConfigPath) {
    args.push("--client-oauth-config", account.oauthConfigPath);
  }
  return args;
}

function failureDiagnostic(stdout: string, stderr: string): string {
  const cleanErr = stripColabNoise(stderr);
  const cleanOut = stripColabNoise(stdout);
  return [cleanErr, cleanOut].filter(Boolean).join("\n").slice(0, 2000);
}

function assertSessionName(rawName: string): string {
  const normalized = normalizeColabSessionName(rawName);
  if (!normalized || !SESSION_NAME_PATTERN.test(normalized)) {
    throw new ComputeError(
      "InvalidInput",
      `Invalid session name ${JSON.stringify(rawName)}. Session name may only contain letters, digits, dots, underscores, and hyphens.`,
    );
  }
  return normalized;
}

export class ColabAdapter implements ComputeProviderAdapter {
  readonly provider = "colab" as const;
  readonly capabilities = COMPUTE_PROVIDER_CAPABILITIES.colab;
  readonly binaryPath: string;
  private readonly runner: CommandRunner;
  private readonly timeoutMs: number;

  constructor(options: ColabAdapterOptions = {}) {
    this.binaryPath = resolveColabBinary(options.binaryPath);
    this.runner = options.runner ?? nodeCommandRunner;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private classifyRunnerError(error: unknown): ComputeError {
    if (error instanceof ComputeError) return error;
    const message = error instanceof Error ? error.message : String(error);
    if (/ENOENT/i.test(message)) {
      return new ComputeError(
        "CliUnavailable",
        "Colab CLI is not installed or not executable.",
        message,
      );
    }
    if (/timed out/i.test(message)) {
      return new ComputeError("Timeout", message, message);
    }
    return new ComputeError("CommandFailed", message, message);
  }

  private async runRaw(
    args: readonly string[],
    options: { signal?: AbortSignal; timeoutMs?: number; stdin?: string } = {},
  ) {
    try {
      return await this.runner(this.binaryPath, args, {
        timeoutMs: options.timeoutMs ?? this.timeoutMs,
        signal: options.signal,
        stdin: options.stdin,
      });
    } catch (error) {
      throw this.classifyRunnerError(error);
    }
  }

  private async run(
    args: readonly string[],
    options: { signal?: AbortSignal; timeoutMs?: number; stdin?: string } = {},
  ) {
    const result = await this.runRaw(args, options);
    if (result.exitCode !== 0) {
      const diagnostic = failureDiagnostic(result.stdout, result.stderr);
      throw new ComputeError(
        "CommandFailed",
        diagnostic || `colab exited with code ${result.exitCode}`,
        diagnostic || undefined,
      );
    }
    return result;
  }

  async probe(): Promise<ComputeCliStatus> {
    try {
      const result = await this.runner(this.binaryPath, ["version"], { timeoutMs: 10_000 });
      if (result.exitCode !== 0) {
        const diagnostic = failureDiagnostic(result.stdout, result.stderr);
        return {
          available: false,
          path: this.binaryPath,
          error: diagnostic || `colab version exited with code ${result.exitCode}`,
        };
      }
      return {
        available: true,
        path: this.binaryPath,
        version: parseColabVersion(`${result.stdout}\n${result.stderr}`),
      };
    } catch (error) {
      return {
        available: false,
        path: this.binaryPath,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async getUsage(account: ComputeAccount, signal?: AbortSignal): Promise<ComputeUsage> {
    const args = [...buildGlobalArgs(account), "usage"];
    const result = await this.run(args, { signal });
    return parseColabUsage(result.stdout);
  }

  async listSessions(account: ComputeAccount, signal?: AbortSignal): Promise<ComputeSession[]> {
    const args = [...buildGlobalArgs(account), "sessions"];
    const result = await this.run(args, { signal });
    return parseColabSessions(result.stdout, account.id);
  }

  async createSession(
    account: ComputeAccount,
    input: CreateComputeSessionInput,
    signal?: AbortSignal,
  ): Promise<ComputeSession> {
    if (input.gpu && input.tpu) {
      throw new ComputeError(
        "InvalidInput",
        "Cannot specify both GPU and TPU for a Colab runtime.",
      );
    }
    if (input.gpu && !COLAB_GPU_VARIANTS.includes(input.gpu as ComputeGpuVariant)) {
      throw new ComputeError("InvalidInput", `Unsupported GPU variant: ${input.gpu}`);
    }
    if (input.tpu && !COLAB_TPU_VARIANTS.includes(input.tpu)) {
      throw new ComputeError("InvalidInput", `Unsupported TPU variant: ${input.tpu}`);
    }
    const targetName = input.name !== undefined ? assertSessionName(input.name) : undefined;
    if (
      input.minVramGb !== undefined &&
      (!Number.isFinite(input.minVramGb) || input.minVramGb <= 0)
    ) {
      throw new ComputeError("InvalidInput", "minVramGb must be a positive number.");
    }

    const maxRetries =
      input.minVramGb !== undefined
        ? Math.min(Math.max(1, Math.floor(input.maxRetries ?? 3)), 10)
        : 1;

    let lastHardware: ComputeHardwareInfo | undefined;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const args = [...buildGlobalArgs(account), "new"];
      if (targetName) args.push("-s", targetName);
      if (input.gpu) args.push("--gpu", input.gpu);
      if (input.tpu) args.push("--tpu", input.tpu);
      if (input.highMem) args.push("--high-mem");

      const result = await this.run(args, { signal, timeoutMs: 120_000 });
      const name =
        parseColabCreatedSessionName(result.stdout, targetName) ?? `session-${Date.now()}`;

      let hardware: ComputeHardwareInfo | undefined;
      if (input.minVramGb !== undefined) {
        hardware = await this.inspectHardware(account, name, signal);
        lastHardware = hardware;
        const allocatedGb = hardware.vramTotalGb ?? 0;
        if (allocatedGb < input.minVramGb) {
          // Release undersized GPU before retrying or failing.
          await this.stopSession(account, name, signal).catch(() => {});
          if (attempt < maxRetries) continue;
          throw new ComputeError(
            "HardwareMismatch",
            `Allocated GPU (${hardware.gpuName ?? "none"}, ${allocatedGb} GB VRAM) did not meet minimum ${input.minVramGb} GB after ${maxRetries} attempt(s).`,
          );
        }
      }

      const now = Date.now();
      return {
        id: `${account.id}:${name}`,
        name,
        provider: "colab",
        accountId: account.id,
        status: "running",
        accelerator: input.gpu
          ? { kind: "gpu", variant: input.gpu, ...(input.highMem ? { highMem: true } : {}) }
          : input.tpu
            ? { kind: "tpu", variant: input.tpu, ...(input.highMem ? { highMem: true } : {}) }
            : { kind: "cpu", ...(input.highMem ? { highMem: true } : {}) },
        startedAt: now,
        lastActivityAt: now,
        ...(hardware ? { hardware } : {}),
        provisionAttempts: attempt,
        rawText: stripColabNoise(result.stdout) || undefined,
      };
    }

    throw new ComputeError(
      "HardwareMismatch",
      `Unable to allocate GPU meeting ${input.minVramGb} GB VRAM (last seen: ${lastHardware?.gpuName ?? "unknown"}).`,
    );
  }

  async stopSession(
    account: ComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const name = assertSessionName(sessionName);
    const args = [...buildGlobalArgs(account), "stop", "-s", name];
    await this.run(args, { signal, timeoutMs: 60_000 });
  }

  async restartKernel(
    account: ComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const name = assertSessionName(sessionName);
    const args = [...buildGlobalArgs(account), "restart-kernel", "-s", name];
    await this.run(args, { signal, timeoutMs: 60_000 });
  }

  async getSessionUrl(
    account: ComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const name = assertSessionName(sessionName);
    const args = [...buildGlobalArgs(account), "url", "-s", name];
    const result = await this.run(args, { signal });
    const url = parseColabUrl(`${result.stdout}\n${result.stderr}`);
    if (!url) {
      throw new ComputeError("CommandFailed", "Colab CLI did not return a valid session URL.");
    }
    return url;
  }

  async execCode(
    account: ComputeAccount,
    sessionName: string,
    code: string,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<ComputeExecResult> {
    const name = assertSessionName(sessionName);
    if (!code.trim()) {
      throw new ComputeError("InvalidInput", "Code to execute cannot be empty.");
    }
    const started = Date.now();
    const args = [...buildGlobalArgs(account), "exec", "-s", name];
    const result = await this.runRaw(args, {
      timeoutMs: options.timeoutMs ?? 120_000,
      signal: options.signal,
      stdin: code,
    });
    return {
      exitCode: result.exitCode,
      stdout: stripColabNoise(result.stdout),
      stderr: stripColabNoise(result.stderr),
      durationMs: Date.now() - started,
    };
  }

  async uploadFile(
    account: ComputeAccount,
    sessionName: string,
    localPath: string,
    remotePath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const name = assertSessionName(sessionName);
    if (
      !localPath.trim() ||
      !remotePath.trim() ||
      localPath.includes("\0") ||
      remotePath.includes("\0")
    ) {
      throw new ComputeError("InvalidInput", "Both localPath and remotePath are required.");
    }
    const args = [...buildGlobalArgs(account), "upload", "-s", name, localPath, remotePath];
    await this.run(args, { signal, timeoutMs: 120_000 });
  }

  async downloadFile(
    account: ComputeAccount,
    sessionName: string,
    remotePath: string,
    localPath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const name = assertSessionName(sessionName);
    if (
      !localPath.trim() ||
      !remotePath.trim() ||
      localPath.includes("\0") ||
      remotePath.includes("\0")
    ) {
      throw new ComputeError("InvalidInput", "Both remotePath and localPath are required.");
    }
    const args = [...buildGlobalArgs(account), "download", "-s", name, remotePath, localPath];
    await this.run(args, { signal, timeoutMs: 120_000 });
  }

  async inspectHardware(
    account: ComputeAccount,
    sessionName: string,
    signal?: AbortSignal,
  ): Promise<ComputeHardwareInfo> {
    const name = assertSessionName(sessionName);
    const result = await this.execCode(account, name, HARDWARE_PROBE_PYTHON, {
      timeoutMs: 25_000,
      signal,
    });
    if (result.exitCode !== 0) {
      throw new ComputeError(
        "CommandFailed",
        result.stderr || result.stdout || "Hardware inspection failed.",
      );
    }
    return parseHardwareProbeJson(result.stdout);
  }

  buildSshProxyCommand(account: ComputeAccount, sessionName: string): string {
    const name = assertSessionName(sessionName);
    const parts = [this.binaryPath, ...buildGlobalArgs(account), "ssh", "--proxy-mode", "-s", name];
    return parts.map(quoteSshProxyCommandArg).join(" ");
  }
}
