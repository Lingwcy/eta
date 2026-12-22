import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EXTENSION_ROOT = path.resolve(__dirname, "..");
export const PIXI_MANIFEST = path.join(EXTENSION_ROOT, "pixi.toml");
export const PIXI_ENV_DIR = path.join(EXTENSION_ROOT, ".pixi");

export function findPixiBinary(): string | undefined {
  const candidates = [
    process.env.ETA_MOL_PIXI_BIN,
    path.join(os.homedir(), ".pixi", "bin", process.platform === "win32" ? "pixi.exe" : "pixi"),
    "/opt/homebrew/bin/pixi",
    "/usr/local/bin/pixi",
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function isRuntimeInstalled(): boolean {
  return fs.existsSync(PIXI_ENV_DIR);
}

export interface WorkerEnvelope<T = Record<string, unknown>> {
  readonly ok: boolean;
  readonly data?: T;
  readonly error?: string;
  readonly traceback?: string;
}

async function callHttpWorker<T>(
  baseUrl: string,
  command: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<WorkerEnvelope<T> | undefined> {
  const endpoint = command === "health" ? `${baseUrl}/health` : `${baseUrl}/rpc/${command}`;
  try {
    const resp = await fetch(endpoint, {
      method: command === "health" ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: command === "health" ? undefined : JSON.stringify(payload),
      signal,
    });
    const body = (await resp.json()) as WorkerEnvelope<T> & { detail?: string };
    if (!resp.ok) {
      return { ok: false, error: body.detail || body.error || `HTTP ${resp.status}` };
    }
    return body;
  } catch {
    return undefined;
  }
}

export async function callWorker<T = Record<string, unknown>>(
  command: string,
  payload: Record<string, unknown> = {},
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
  const workerUrl = process.env.ETA_MOL_WORKER_URL?.replace(/\/+$/, "");
  if (workerUrl) {
    const httpRes = await callHttpWorker<T>(workerUrl, command, payload, options.signal);
    if (httpRes) {
      if (!httpRes.ok || httpRes.data === undefined) {
        throw new Error(httpRes.error || `Worker command '${command}' failed`);
      }
      return httpRes.data;
    }
  }

  const pixiBin = findPixiBinary() ?? "pixi";
  if (!isRuntimeInstalled()) {
    throw new Error(
      `Molecular docking runtime is not installed yet at ${PIXI_ENV_DIR}. ` +
        `Run '/mol-setup' in Pi or execute 'cd "${EXTENSION_ROOT}" && pixi install' once (~2.2 GB, isolated from Eta).`,
    );
  }

  return await new Promise<T>((resolve, reject) => {
    const args = [
      "run",
      "--manifest-path",
      PIXI_MANIFEST,
      "--no-progress",
      "python",
      "-m",
      "worker.cli",
      command,
      "--payload",
      JSON.stringify(payload),
    ];

    const child = spawn(pixiBin, args, {
      cwd: EXTENSION_ROOT,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        PYMOL_HEADLESS: "1",
        QT_QPA_PLATFORM: "offscreen",
        MPLBACKEND: "Agg",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (err?: Error, value?: T) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(value as T);
    };

    const onAbort = () => {
      child.kill("SIGTERM");
      finish(new Error(`Cancelled mol-docking worker command '${command}'`));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const timeoutMs = options.timeoutMs ?? 300_000;
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(
        new Error(
          `mol-docking worker command '${command}' timed out after ${Math.round(timeoutMs / 1000)}s`,
        ),
      );
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      finish(
        new Error(
          `Failed to launch pixi (${pixiBin}): ${err.message}. Install Pixi from https://pixi.sh or set ETA_MOL_PIXI_BIN.`,
        ),
      );
    });

    child.on("close", (code) => {
      // Parse the last valid JSON envelope emitted on stdout (libraries occasionally print warnings earlier)
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!;
        if (!line.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(line) as WorkerEnvelope<T>;
          if (typeof parsed.ok === "boolean") {
            if (parsed.ok && parsed.data !== undefined) {
              finish(undefined, parsed.data);
              return;
            }
            const detail = parsed.error || `Worker command '${command}' failed`;
            finish(new Error(detail));
            return;
          }
        } catch {
          // Keep scanning upwards
        }
      }
      finish(
        new Error(
          `mol-docking worker '${command}' exited with code ${code ?? "unknown"} without JSON output.\n` +
            (stderr.trim() || stdout.trim()).slice(0, 1200),
        ),
      );
    });
  });
}

export async function runPixiBootstrap(signal?: AbortSignal): Promise<string> {
  const pixiBin = findPixiBinary() ?? "pixi";
  return await new Promise<string>((resolve, reject) => {
    const child = spawn(pixiBin, ["install", "--manifest-path", PIXI_MANIFEST], {
      cwd: EXTENSION_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const onAbort = () => {
      child.kill("SIGTERM");
      reject(new Error("Bootstrap aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d: Buffer) => {
      output += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      output += d.toString("utf8");
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (code === 0) resolve(output.trim() || "Pixi molecular runtime installed.");
      else reject(new Error(`pixi install failed (code ${code}):\n${output.slice(-1500)}`));
    });
  });
}

export function loadImageContentBlock(imagePath: string | undefined): {
  type: "image";
  data: string;
  mimeType: "image/png";
} | null {
  if (!imagePath || !fs.existsSync(imagePath)) return null;
  const bytes = fs.readFileSync(imagePath);
  return {
    type: "image",
    data: bytes.toString("base64"),
    mimeType: "image/png",
  };
}
