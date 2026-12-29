import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ComputeError,
  type ComputePluginManifest,
  type ComputePluginParameter,
  type SaveCustomPluginInput,
} from "./types.ts";

const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-_]{1,62}$/;

function validatePort(value: unknown, fallback: number, label = "port"): number {
  if (value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new ComputeError(
      "InvalidInput",
      `Invalid ${label}: must be an integer between 1 and 65535.`,
    );
  }
  return parsed;
}

function validatePositiveInt(value: unknown, fallback: number, label: string): number {
  if (value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ComputeError("InvalidInput", `Invalid ${label}: must be a positive integer.`);
  }
  return parsed;
}

function pyLiteral(value: string | number | boolean | undefined): string {
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0";
  return JSON.stringify(String(value ?? ""));
}

export const BUILTIN_PLUGINS: readonly ComputePluginManifest[] = [
  {
    id: "deploy-gguf",
    name: "Deploy a GGUF model",
    description:
      "Serve a Hugging Face GGUF model via llama.cpp with an OpenAI-compatible API and web chat UI. Auto-selects quantization to fit allocated GPU VRAM.",
    version: "1.0.0",
    category: "model-serving",
    builtin: true,
    defaultRemotePort: 8080,
    parameters: [
      {
        key: "repoId",
        label: "Hugging Face Repo",
        description: "GGUF repository ID on Hugging Face",
        type: "string",
        required: true,
        defaultValue: "Qwen/Qwen2.5-7B-Instruct-GGUF",
        placeholder: "Qwen/Qwen2.5-7B-Instruct-GGUF",
      },
      {
        key: "filename",
        label: "GGUF Filename (or auto)",
        description: "Leave as 'auto' to pick the best quantization for the allocated GPU VRAM",
        type: "string",
        required: false,
        defaultValue: "auto",
        placeholder: "auto",
      },
      {
        key: "ctxSize",
        label: "Context Size",
        type: "number",
        required: false,
        defaultValue: 8192,
      },
      {
        key: "port",
        label: "Remote Port",
        type: "number",
        required: false,
        defaultValue: 8080,
      },
      {
        key: "hfToken",
        label: "HF Token (optional)",
        description: "Required only for gated repositories",
        type: "string",
        required: false,
        defaultValue: "",
      },
    ],
  },
  {
    id: "jupyter-lab",
    name: "Start JupyterLab Server",
    description:
      "Launch a headless JupyterLab server on the Colab runtime so you can connect locally via port forwarding.",
    version: "1.0.0",
    category: "workspace",
    builtin: true,
    defaultRemotePort: 8888,
    parameters: [
      {
        key: "port",
        label: "Remote Port",
        type: "number",
        required: false,
        defaultValue: 8888,
      },
      {
        key: "notebookDir",
        label: "Working Directory",
        type: "string",
        required: false,
        defaultValue: "/content",
      },
    ],
  },
  {
    id: "gpu-benchmark",
    name: "Inspect GPU & Runtime Environment",
    description:
      "Collect GPU model, VRAM, CUDA/PyTorch status, CPU cores, RAM, and disk space on the active runtime.",
    version: "1.0.0",
    category: "diagnostics",
    builtin: true,
    parameters: [],
  },
];

function buildDeployGgufScript(params: Record<string, string | number | boolean>): string {
  const repoId = String(params.repoId ?? "").trim();
  if (!repoId) {
    throw new ComputeError("InvalidInput", "Hugging Face Repo (repoId) is required.");
  }
  const filename = String(params.filename ?? "auto").trim() || "auto";
  const ctxSize = validatePositiveInt(params.ctxSize, 8192, "ctxSize");
  const port = validatePort(params.port, 8080, "port");
  const hfToken = String(params.hfToken ?? "").trim();

  return [
    "import os, shutil, subprocess, sys, time",
    `REPO_ID = ${pyLiteral(repoId)}`,
    `FILENAME = ${pyLiteral(filename)}`,
    `CTX_SIZE = ${pyLiteral(ctxSize)}`,
    `PORT = ${pyLiteral(port)}`,
    `HF_TOKEN = ${pyLiteral(hfToken)} or None`,
    "",
    "def run(cmd):",
    "    print('$ ' + ' '.join(cmd), flush=True)",
    "    subprocess.check_call(cmd)",
    "",
    "# 1. Detect available GPU VRAM in GB",
    "vram_gb = 0.0",
    "try:",
    "    raw = subprocess.check_output(['nvidia-smi', '--query-gpu=memory.total', '--format=csv,noheader,nounits'], text=True).strip().splitlines()",
    "    if raw: vram_gb = float(raw[0].strip()) / 1024.0",
    "except Exception:",
    "    pass",
    "print(f'Detected GPU VRAM: {vram_gb:.1f} GB', flush=True)",
    "",
    "# 2. Ensure huggingface_hub is installed",
    "try:",
    "    import huggingface_hub",
    "except ImportError:",
    "    run([sys.executable, '-m', 'pip', 'install', '-q', 'huggingface_hub'])",
    "from huggingface_hub import HfApi, hf_hub_download",
    "",
    "# 3. Resolve best GGUF file matching GPU VRAM if FILENAME == 'auto'",
    "api = HfApi(token=HF_TOKEN)",
    "selected = FILENAME",
    "if selected.lower() == 'auto':",
    "    info = api.model_info(REPO_ID, files_metadata=True)",
    "    ggufs = [s for s in (info.siblings or []) if s.rfilename.lower().endswith('.gguf') and 'mmproj' not in s.rfilename.lower()]",
    "    if not ggufs:",
    "        raise RuntimeError(f'No .gguf files found in {REPO_ID}')",
    "    budget_bytes = (vram_gb * 0.78 if vram_gb > 0 else 8.0) * (1024 ** 3)",
    "    pref = ['q8_0', 'q6_k', 'q5_k_m', 'q4_k_m', 'q4_k_s', 'q3_k_m']",
    "    def score(s):",
    "        name = s.rfilename.lower()",
    "        size = s.size or 0",
    "        fits = 1 if (size == 0 or size <= budget_bytes) else 0",
    "        rank = next((len(pref) - i for i, tag in enumerate(pref) if tag in name), 0)",
    "        return (fits, rank, -size)",
    "    ggufs.sort(key=score, reverse=True)",
    "    selected = ggufs[0].rfilename",
    "print(f'Selected GGUF file: {selected}', flush=True)",
    "model_path = hf_hub_download(repo_id=REPO_ID, filename=selected, token=HF_TOKEN)",
    "print(f'Model downloaded to: {model_path}', flush=True)",
    "",
    "# 4. Ensure llama-server binary is available",
    "server_bin = shutil.which('llama-server') or '/content/llama.cpp/build/bin/llama-server'",
    "if not os.path.exists(server_bin):",
    "    if not os.path.exists('/content/llama.cpp'):",
    "        run(['git', 'clone', '--depth', '1', 'https://github.com/ggml-org/llama.cpp.git', '/content/llama.cpp'])",
    "    cmake_args = ['cmake', '-B', '/content/llama.cpp/build', '/content/llama.cpp', '-DGGML_CUDA=ON' if vram_gb > 0 else '-DGGML_CUDA=OFF']",
    "    run(cmake_args)",
    "    run(['cmake', '--build', '/content/llama.cpp/build', '--config', 'Release', '--target', 'llama-server', '-j'])",
    "",
    "# 5. Restart llama-server in background",
    "subprocess.call(['pkill', '-f', f'llama-server.*--port {PORT}'])",
    "log_path = f'/tmp/eta-llama-server-{PORT}.log'",
    "cmd = [server_bin, '-m', model_path, '--host', '127.0.0.1', '--port', str(PORT), '--ctx-size', str(CTX_SIZE), '-ngl', '99' if vram_gb > 0 else '0']",
    "with open(log_path, 'w') as log_f:",
    "    proc = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT, start_new_session=True)",
    "time.sleep(2)",
    "print(f'Started llama-server (PID {proc.pid}) on 127.0.0.1:{PORT}', flush=True)",
    "print(f'OpenAI API: http://127.0.0.1:{PORT}/v1/chat/completions', flush=True)",
    "print(f'Web Chat UI: http://127.0.0.1:{PORT}/', flush=True)",
    "print(f'Logs: {log_path}', flush=True)",
  ].join("\n");
}

function buildJupyterLabScript(params: Record<string, string | number | boolean>): string {
  const port = validatePort(params.port, 8888, "port");
  const dir = String(params.notebookDir ?? "/content").trim() || "/content";
  return [
    "import subprocess, sys, time",
    `PORT = ${pyLiteral(port)}`,
    `DIR = ${pyLiteral(dir)}`,
    "subprocess.call(['pkill', '-f', f'jupyter-lab.*--port={PORT}'])",
    "log_path = f'/tmp/eta-jupyter-{PORT}.log'",
    "cmd = [sys.executable, '-m', 'jupyterlab', '--no-browser', '--ip=127.0.0.1', f'--port={PORT}', f'--notebook-dir={DIR}', '--ServerApp.token=', '--ServerApp.password=']",
    "with open(log_path, 'w') as log_f:",
    "    proc = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT, start_new_session=True)",
    "time.sleep(2)",
    "print(f'Started JupyterLab (PID {proc.pid}) on 127.0.0.1:{PORT} (dir: {DIR})', flush=True)",
    "print(f'Logs: {log_path}', flush=True)",
  ].join("\n");
}

function buildGpuBenchmarkScript(): string {
  return [
    "import os, platform, shutil, subprocess",
    "print('=== System ===')",
    "print(f'Python: {platform.python_version()} | OS: {platform.platform()} | CPUs: {os.cpu_count()}')",
    "disk = shutil.disk_usage('/content' if os.path.exists('/content') else '/')",
    "print(f'Disk Free: {disk.free / (1024**3):.1f} GB / {disk.total / (1024**3):.1f} GB')",
    "print('\\n=== GPU (nvidia-smi) ===')",
    "try:",
    "    print(subprocess.check_output(['nvidia-smi', '--query-gpu=name,driver_version,memory.total,memory.used,utilization.gpu', '--format=csv'], text=True).strip())",
    "except Exception as e:",
    "    print('No NVIDIA GPU detected:', e)",
    "print('\\n=== PyTorch ===')",
    "try:",
    "    import torch",
    "    print(f'PyTorch: {torch.__version__} | CUDA available: {torch.cuda.is_available()}')",
    "    if torch.cuda.is_available():",
    "        print('CUDA device:', torch.cuda.get_device_name(0))",
    "except Exception as e:",
    "    print('PyTorch check skipped:', e)",
  ].join("\n");
}

export function buildBuiltinPluginScript(
  pluginId: string,
  params: Record<string, string | number | boolean>,
): string | null {
  switch (pluginId) {
    case "deploy-gguf":
      return buildDeployGgufScript(params);
    case "jupyter-lab":
      return buildJupyterLabScript(params);
    case "gpu-benchmark":
      return buildGpuBenchmarkScript();
    default:
      return null;
  }
}

export function renderCustomPluginScript(
  manifest: ComputePluginManifest,
  params: Record<string, string | number | boolean>,
): string {
  const template = manifest.scriptTemplate ?? "";
  if (!template.trim()) {
    throw new ComputeError("InvalidInput", `Plugin '${manifest.id}' has an empty script template.`);
  }
  const preambleLines = Object.entries(params).map(
    ([key, value]) =>
      `PARAM_${key.replace(/[^A-Za-z0-9_]/g, "_").toUpperCase()} = ${pyLiteral(value)}`,
  );
  const rendered = template.replace(/\{\{([^}]+)\}\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  );
  return preambleLines.length > 0 ? `${preambleLines.join("\n")}\n\n${rendered}` : rendered;
}

function isValidParam(value: unknown): value is ComputePluginParameter {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.key === "string" &&
    r.key.length > 0 &&
    typeof r.label === "string" &&
    r.label.length > 0 &&
    (r.type === "string" || r.type === "number" || r.type === "boolean" || r.type === "select")
  );
}

export class ComputePluginStore {
  readonly dirPath: string;

  constructor(dataRoot: string) {
    this.dirPath = join(dataRoot, "compute", "plugins");
  }

  async loadCustom(): Promise<ComputePluginManifest[]> {
    let files: string[];
    try {
      files = await readdir(this.dirPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const manifests: ComputePluginManifest[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = await readFile(join(this.dirPath, file), "utf8");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (
          typeof parsed.id === "string" &&
          PLUGIN_ID_PATTERN.test(parsed.id) &&
          typeof parsed.name === "string" &&
          typeof parsed.description === "string" &&
          typeof parsed.scriptTemplate === "string" &&
          Array.isArray(parsed.parameters) &&
          parsed.parameters.every(isValidParam)
        ) {
          manifests.push({
            id: parsed.id,
            name: parsed.name,
            description: parsed.description,
            version: typeof parsed.version === "string" ? parsed.version : "1.0.0",
            category:
              parsed.category === "model-serving" ||
              parsed.category === "workspace" ||
              parsed.category === "diagnostics"
                ? parsed.category
                : "custom",
            builtin: false,
            defaultRemotePort:
              typeof parsed.defaultRemotePort === "number" &&
              Number.isInteger(parsed.defaultRemotePort) &&
              parsed.defaultRemotePort >= 1 &&
              parsed.defaultRemotePort <= 65535
                ? parsed.defaultRemotePort
                : undefined,
            parameters: parsed.parameters,
            scriptTemplate: parsed.scriptTemplate,
          });
        }
      } catch {
        // Skip corrupt individual plugin manifest without breaking healthy plugins.
      }
    }
    return manifests;
  }

  async saveCustom(input: SaveCustomPluginInput): Promise<ComputePluginManifest> {
    const name = input.name.trim();
    if (!name) throw new ComputeError("InvalidInput", "Plugin name cannot be empty.");
    const scriptTemplate = input.scriptTemplate.trim();
    if (!scriptTemplate) {
      throw new ComputeError("InvalidInput", "Plugin script template cannot be empty.");
    }
    const rawId =
      input.id?.trim().toLowerCase() ||
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
    if (!PLUGIN_ID_PATTERN.test(rawId)) {
      throw new ComputeError(
        "InvalidInput",
        "Plugin ID must be 2-63 lowercase letters, digits, hyphens, or underscores.",
      );
    }
    if (BUILTIN_PLUGINS.some((plugin) => plugin.id === rawId)) {
      throw new ComputeError("InvalidInput", `Cannot overwrite built-in plugin '${rawId}'.`);
    }

    const defaultRemotePort =
      input.defaultRemotePort !== undefined
        ? validatePort(input.defaultRemotePort, 0, "defaultRemotePort")
        : undefined;
    const parameters = input.parameters ? [...input.parameters] : [];
    const seenKeys = new Set<string>();
    for (const param of parameters) {
      if (!isValidParam(param) || !param.key.trim() || !param.label.trim()) {
        throw new ComputeError("InvalidInput", "Plugin parameter definition is invalid.");
      }
      if (seenKeys.has(param.key)) {
        throw new ComputeError("InvalidInput", `Duplicate plugin parameter key '${param.key}'.`);
      }
      seenKeys.add(param.key);
    }

    const manifest: ComputePluginManifest = {
      id: rawId,
      name,
      description: input.description.trim() || "Custom Colab runtime plugin",
      version: "1.0.0",
      category: input.category ?? "custom",
      builtin: false,
      ...(defaultRemotePort !== undefined ? { defaultRemotePort } : {}),
      parameters,
      scriptTemplate,
    };

    await mkdir(this.dirPath, { recursive: true });
    const targetPath = join(this.dirPath, `${manifest.id}.json`);
    const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(tmpPath, targetPath);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => {});
      throw error;
    }
    return manifest;
  }

  async removeCustom(pluginId: string): Promise<void> {
    if (!PLUGIN_ID_PATTERN.test(pluginId)) {
      throw new ComputeError("InvalidInput", "Invalid plugin ID.");
    }
    if (BUILTIN_PLUGINS.some((plugin) => plugin.id === pluginId)) {
      throw new ComputeError("InvalidInput", "Built-in plugins cannot be removed.");
    }
    await rm(join(this.dirPath, `${pluginId}.json`), { force: true });
  }
}
