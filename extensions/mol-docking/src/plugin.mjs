import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EXTENSION_ROOT = path.resolve(__dirname, "..");
export const PIXI_MANIFEST = path.join(EXTENSION_ROOT, "pixi.toml");
export const PIXI_ENV_DIR = path.join(EXTENSION_ROOT, ".pixi");

let hostRuntimeDir;
let hostPixiBin;

export function getActiveRuntimeDir() {
  if (hostRuntimeDir && fs.existsSync(path.join(hostRuntimeDir, ".pixi"))) {
    return hostRuntimeDir;
  }
  if (fs.existsSync(PIXI_ENV_DIR)) {
    return EXTENSION_ROOT;
  }
  return hostRuntimeDir ?? EXTENSION_ROOT;
}

export function findPixiBinary() {
  const candidates = [
    hostPixiBin,
    process.env.ETA_PLUGIN_PIXI_BIN,
    process.env.ETA_MOL_PIXI_BIN,
    path.join(os.homedir(), ".pixi", "bin", process.platform === "win32" ? "pixi.exe" : "pixi"),
    "/opt/homebrew/bin/pixi",
    "/usr/local/bin/pixi",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

export function isRuntimeInstalled() {
  return fs.existsSync(path.join(getActiveRuntimeDir(), ".pixi"));
}

async function callHttpWorker(baseUrl, command, payload, signal) {
  const endpoint = command === "health" ? `${baseUrl}/health` : `${baseUrl}/rpc/${command}`;
  try {
    const resp = await fetch(endpoint, {
      method: command === "health" ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: command === "health" ? undefined : JSON.stringify(payload),
      signal,
    });
    const body = await resp.json();
    if (!resp.ok) {
      return { ok: false, error: body.detail || body.error || `HTTP ${resp.status}` };
    }
    return body;
  } catch {
    return undefined;
  }
}

function resolveDirectPython(runtimeDir) {
  const envPrefix = path.join(runtimeDir, ".pixi", "envs", "default");
  const candidates =
    process.platform === "win32"
      ? [
          {
            python: path.join(envPrefix, "python.exe"),
            binDirs: [
              envPrefix,
              path.join(envPrefix, "Library", "bin"),
              path.join(envPrefix, "Scripts"),
            ],
          },
        ]
      : [
          {
            python: path.join(envPrefix, "bin", "python"),
            binDirs: [path.join(envPrefix, "bin")],
          },
        ];
  for (const entry of candidates) {
    if (fs.existsSync(entry.python)) {
      return { ...entry, envPrefix };
    }
  }
  return undefined;
}

export async function callWorker(command, payload = {}, options = {}) {
  const workerUrl = process.env.ETA_MOL_WORKER_URL?.replace(/\/+$/, "");
  if (workerUrl) {
    const httpRes = await callHttpWorker(workerUrl, command, payload, options.signal);
    if (httpRes) {
      if (!httpRes.ok || httpRes.data === undefined) {
        throw new Error(httpRes.error || `Worker command '${command}' failed`);
      }
      return httpRes.data;
    }
  }

  const runtimeDir = getActiveRuntimeDir();
  const activeManifest = fs.existsSync(path.join(runtimeDir, "pixi.toml"))
    ? path.join(runtimeDir, "pixi.toml")
    : PIXI_MANIFEST;
  const pixiBin = findPixiBinary() ?? "pixi";
  if (!fs.existsSync(path.join(runtimeDir, ".pixi"))) {
    throw new Error(
      `Molecular docking runtime is not installed yet at ${path.join(runtimeDir, ".pixi")}. ` +
        `Click "Install Runtime" in Eta Plugins to download it automatically (~2.5 GB, isolated from Eta).`,
    );
  }

  const direct = resolveDirectPython(runtimeDir);
  const spawnCmd = direct ? direct.python : pixiBin;
  const args = direct
    ? ["-m", "worker.cli", command, "--payload", JSON.stringify(payload)]
    : [
        "run",
        "--manifest-path",
        activeManifest,
        "--no-progress",
        "python",
        "-m",
        "worker.cli",
        command,
        "--payload",
        JSON.stringify(payload),
      ];

  const envPath = direct
    ? [...direct.binDirs, process.env.PATH ?? ""].filter(Boolean).join(path.delimiter)
    : process.env.PATH;

  return await new Promise((resolve, reject) => {
    const child = spawn(spawnCmd, args, {
      cwd: EXTENSION_ROOT,
      env: {
        ...process.env,
        ...(envPath ? { PATH: envPath } : {}),
        ...(direct ? { CONDA_PREFIX: direct.envPrefix } : {}),
        PYTHONPATH: EXTENSION_ROOT,
        ETA_PLUGIN_RUNTIME_DIR: runtimeDir,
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

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(value);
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
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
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
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(line);
          if (typeof parsed.ok === "boolean") {
            if (parsed.ok && parsed.data !== undefined) {
              finish(undefined, parsed.data);
              return;
            }
            finish(new Error(parsed.error || `Worker command '${command}' failed`));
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

function loadImageContentBlock(imagePath) {
  if (!imagePath || !fs.existsSync(imagePath)) return null;
  const bytes = fs.readFileSync(imagePath);
  return {
    type: "image",
    data: bytes.toString("base64"),
    mimeType: "image/png",
  };
}

function toolResponse(data, imagePath) {
  const content = [{ type: "text", text: JSON.stringify(data, null, 2) }];
  const img = loadImageContentBlock(imagePath);
  if (img) content.push(img);
  return {
    content,
    details: {
      ...(typeof data === "object" && data !== null ? data : {}),
      ...(imagePath ? { previewImagePath: imagePath } : {}),
    },
  };
}

/**
 * Pure zero-dependency plugin registrar compatible with both Eta's native plugin host
 * and standalone Pi CLI extensions.
 */
export default function registerMolDocking(api) {
  if (api?.runtimeDir) hostRuntimeDir = api.runtimeDir;
  if (api?.pixiBin) hostPixiBin = api.pixiBin;
  api.registerTool({
    name: "mol_resolve_structures",
    label: "Resolve Molecular Structures",
    description:
      "Stage 1A: Resolve a ligand (Chinese/English name, PubChem CID, SMILES, or local SDF/MOL2/PDB) and a protein target (gene symbol like EGFR, UniProt ID, PDB ID like 1M17, or local PDB/CIF). Automatically ranks X-ray Holo structures, strips crystallization buffers/additives, extracts the co-crystal pocket box, or falls back to AlphaFold DB.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["ligand_query", "target_query"],
      properties: {
        ligand_query: {
          type: "string",
          description:
            "Compound name (e.g. 'Quercetin', '槲皮素'), PubChem CID, SMILES, or local file path.",
        },
        target_query: {
          type: "string",
          description:
            "Target gene/protein name (e.g. 'EGFR', 'AKT1'), PDB ID (e.g. '1M17'), UniProt ID, or local PDB/CIF path.",
        },
        species: {
          type: "string",
          description: "Target organism filter (default: 'Homo sapiens').",
        },
        preferred_pdb_id: {
          type: "string",
          description: "Optional explicit 4-character PDB ID override (e.g. '1M17').",
        },
        job_id: {
          type: "string",
          description: "Optional custom job identifier.",
        },
      },
    },
    async execute(_toolCallId, params, signal) {
      const data = await callWorker("resolve", params, { signal });
      return toolResponse(data);
    },
  });

  api.registerTool({
    name: "mol_run_docking",
    label: "Run Molecular Docking",
    description:
      "Stage 1B & 2: Clean & protonate receptor with PDBFixer, determine binding pocket (co-crystal Holo box or P2Rank ML pocket prediction), parameterize with Meeko, run AutoDock Vina, and filter poses through the PoseBusters physical plausibility gate.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["job_id"],
      properties: {
        job_id: { type: "string", description: "Job ID returned by mol_resolve_structures." },
        pocket_mode: {
          type: "string",
          enum: ["auto", "holo", "p2rank", "custom"],
          description:
            "Pocket detection strategy: 'auto' (Holo if available else P2Rank), 'holo', 'p2rank', or 'custom'.",
        },
        exhaustiveness: {
          type: "integer",
          minimum: 1,
          maximum: 32,
          description: "AutoDock Vina exhaustiveness (default: 8).",
        },
        n_poses: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "Number of binding modes to sample (default: 9).",
        },
        custom_center: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          description: "Custom box center [x, y, z] in Å.",
        },
        custom_size: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          description: "Custom box size [sx, sy, sz] in Å.",
        },
      },
    },
    async execute(_toolCallId, params, signal) {
      const data = await callWorker("dock", params, { signal, timeoutMs: 420_000 });
      return toolResponse(data);
    },
  });

  api.registerTool({
    name: "mol_analyze_interactions",
    label: "Analyze Protein-Ligand Interactions",
    description:
      "Stage 3: Extract atomic & aromatic-ring non-covalent interactions (H-bonds, hydrophobic, pi-stacking, pi-cation, salt bridges, halogen, van der Waals) via ProLIF and generate the canonical Interaction IR shared by both 3D and 2D renderers.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["job_id"],
      properties: {
        job_id: { type: "string", description: "Job ID from mol_run_docking." },
        max_vdw_residues: {
          type: "integer",
          minimum: 0,
          maximum: 16,
          description:
            "Maximum number of van der Waals contact circles shown in the 2D diagram (default: 8).",
        },
      },
    },
    async execute(_toolCallId, params, signal) {
      const data = await callWorker("interactions", params, { signal });
      return toolResponse(data);
    },
  });

  api.registerTool({
    name: "mol_render_preview",
    label: "Render 3D/2D Triptych Preview",
    description:
      "Stage 4: Render headless Open-Source PyMOL 3D views (Viewpoint Entropy camera + foreground occlusion stripping + 3D-to-2D external zero-overlap vector labels) and Discovery Studio style vector 2D SVG diagram. Runs deterministic Pre-QA and returns the preview triptych image directly for visual inspection.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["job_id"],
      properties: {
        job_id: { type: "string", description: "Job ID from mol_analyze_interactions." },
        style_preset: {
          type: "string",
          enum: [
            "sci_blue",
            "sci_pink",
            "sci_mint",
            "nature_pastel",
            "science_clean",
            "cell_vibrant",
          ],
          description:
            "SCI publication color palette: 'sci_blue' (blue protein + green ligand, default), 'sci_pink' (rose protein + indigo ligand), or 'sci_mint' (mint protein + coral ligand).",
        },
        ray_trace: {
          type: "boolean",
          description:
            "Enable ray tracing on preview (default: false for speed; export always ray-traces).",
        },
      },
    },
    async execute(_toolCallId, params, signal) {
      const data = await callWorker("render_preview", params, { signal });
      return toolResponse(data, data?.preview_image_path);
    },
  });

  api.registerTool({
    name: "mol_adjust_scene",
    label: "Adjust 3D/2D Scene (Restricted QA Actions)",
    description:
      "Stage 4 QA Loop: Apply ONE whitelisted discrete visual fix after visually inspecting the preview image. Capped at 3 rounds to prevent VLM self-correction drift; includes 'rollback_best' to restore the highest-scoring frame.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["job_id", "action"],
      properties: {
        job_id: { type: "string", description: "Job ID from mol_render_preview." },
        action: {
          type: "string",
          enum: [
            "rotate_camera",
            "zoom_adjust",
            "hide_foreground",
            "prune_2d_vdw",
            "switch_style",
            "hide_residue",
            "show_residue",
            "rollback_best",
          ],
          description: "Whitelisted visual correction action.",
        },
        axis: {
          type: "string",
          enum: ["x", "y", "z"],
          description: "Rotation axis for rotate_camera.",
        },
        deg: {
          type: "number",
          minimum: -180,
          maximum: 180,
          description: "Rotation angle in degrees for rotate_camera.",
        },
        zoom_factor: {
          type: "number",
          minimum: 0.6,
          maximum: 1.8,
          description: "Zoom multiplier (>1 zooms in, <1 zooms out).",
        },
        slab_angstrom: {
          type: "number",
          minimum: 2,
          maximum: 14,
          description: "Foreground stripping cylinder radius in Å.",
        },
        max_vdw_count: {
          type: "integer",
          minimum: 0,
          maximum: 16,
          description: "Max 2D van der Waals circles for prune_2d_vdw.",
        },
        style_preset: {
          type: "string",
          enum: [
            "sci_blue",
            "sci_pink",
            "sci_mint",
            "nature_pastel",
            "science_clean",
            "cell_vibrant",
          ],
        },
        hide_residue: {
          type: "string",
          description: "Residue ID to hide (e.g. 'LEU718') for hide_residue.",
        },
        show_residue: {
          type: "string",
          description: "Residue ID to restore for show_residue.",
        },
      },
    },
    async execute(_toolCallId, params, signal) {
      const data = await callWorker("adjust_scene", params, { signal });
      return toolResponse(data, data?.preview_image_path);
    },
  });

  api.registerTool({
    name: "mol_export_deliverables",
    label: "Export Publication Deliverables",
    description:
      "Stage 5: Ray-trace final high-resolution 3D panels and compose the SCI publication-grade vector triptych (300/500 DPI PNG, lossless PDF, editable SVG), PyMOL .pse source session, standalone Mol* interactive 3D HTML, and drag-to-edit 2D SVG HTML.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["job_id"],
      properties: {
        job_id: { type: "string", description: "Job ID ready for final export." },
        dpi: {
          type: "integer",
          enum: [300, 500],
          description: "Output PNG resolution in DPI (300 or 500, default: 300).",
        },
      },
    },
    async execute(_toolCallId, params, signal) {
      const data = await callWorker("export", params, { signal, timeoutMs: 360_000 });
      return toolResponse(data, data?.deliverables?.triptych_preview_png_path);
    },
  });
}

export async function checkHealth(signal) {
  return await callWorker("health", {}, { signal, timeoutMs: 30_000 });
}
