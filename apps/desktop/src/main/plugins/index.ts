import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineExtension, defineTool, section } from "@eta/agent";
import type { Extension, ToolExecutionResult, ToolRegistration } from "@eta/agent";
import type {
  DesktopPluginHealthResult,
  DesktopPluginInfo,
  DesktopPluginRuntimeInfo,
  DesktopPluginsSnapshot,
  DesktopPluginTaskProgress,
  DesktopPluginToolInfo,
} from "../../shared/plugins.ts";

interface RawRuntimeManifest {
  readonly kind?: string;
  readonly manifest?: string;
  readonly envDir?: string;
  readonly postInstallTask?: string;
  readonly extraDirs?: readonly string[];
  readonly estimatedSize?: string;
}

interface RawEtaPluginManifest {
  readonly id?: string;
  readonly name?: string;
  readonly nameZh?: string;
  readonly publisher?: string;
  readonly license?: string;
  readonly icon?: string;
  readonly description?: string;
  readonly descriptionZh?: string;
  readonly category?: string;
  readonly tags?: readonly string[];
  readonly entry?: string;
  readonly skills?: readonly string[];
  readonly deferred?: boolean;
  readonly samplePrompt?: string;
  readonly samplePromptZh?: string;
  readonly tools?: readonly DesktopPluginToolInfo[];
  readonly runtime?: RawRuntimeManifest;
}

interface RawPackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly description?: string;
  readonly author?: string | { readonly name?: string };
  readonly license?: string;
  readonly keywords?: readonly string[];
  readonly etaPlugin?: RawEtaPluginManifest;
  readonly pi?: {
    readonly extensions?: readonly string[];
    readonly skills?: readonly string[];
  };
}

interface RegisteredPluginTool {
  readonly name: string;
  readonly label?: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly deferred?: boolean;
  readonly execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{
    readonly content?: ReadonlyArray<
      | { readonly type: "text"; readonly text: string }
      | { readonly type: "image"; readonly data: string; readonly mimeType: string }
    >;
    readonly details?: unknown;
    readonly isError?: boolean;
  }>;
}

interface DiscoveredPlugin {
  readonly id: string;
  readonly name: string;
  readonly nameZh?: string;
  readonly version: string;
  readonly publisher?: string;
  readonly license?: string;
  readonly icon?: string;
  readonly description: string;
  readonly descriptionZh?: string;
  readonly category?: string;
  readonly tags: readonly string[];
  readonly readme?: string;
  readonly readmeZh?: string;
  readonly declaredTools: readonly DesktopPluginToolInfo[];
  readonly deferred: boolean;
  readonly rootDir: string;
  readonly removablePackage: boolean;
  readonly entryPath: string;
  readonly piExtensionDir?: string;
  readonly skillDirs: readonly string[];
  readonly samplePrompt?: string;
  readonly samplePromptZh?: string;
  readonly runtime?: {
    readonly kind: "pixi";
    readonly manifestPath: string;
    readonly envDir: string;
    readonly postInstallTask?: string;
    readonly extraDirs: readonly string[];
    readonly estimatedSize?: string;
  };
}

interface LoadedPlugin {
  readonly extension: Extension;
  readonly tools: readonly DesktopPluginToolInfo[];
  readonly checkHealth?: (signal?: AbortSignal) => Promise<unknown>;
  readonly dispose?: () => void | Promise<void>;
}

interface ActiveTask {
  readonly token: symbol;
  readonly controller: AbortController;
  readonly done: Promise<void>;
  progress: DesktopPluginTaskProgress;
}

const MAX_PLUGIN_MARKDOWN_BYTES = 1024 * 1024;
const MAX_PLUGIN_SKILL_BYTES = 256 * 1024;
const MAX_PIXI_ARCHIVE_BYTES = 150 * 1024 * 1024;

function isRegularFileSync(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function pixiExecutableName(): string {
  return process.platform === "win32" ? "pixi.exe" : "pixi";
}

function pixiReleaseArchiveName(): string {
  const { platform, arch } = process;
  if (platform === "darwin" && arch === "arm64") return "pixi-aarch64-apple-darwin.tar.gz";
  if (platform === "darwin" && arch === "x64") return "pixi-x86_64-apple-darwin.tar.gz";
  if (platform === "linux" && arch === "x64") return "pixi-x86_64-unknown-linux-musl.tar.gz";
  if (platform === "linux" && arch === "arm64") return "pixi-aarch64-unknown-linux-musl.tar.gz";
  if (platform === "win32" && arch === "x64") return "pixi-x86_64-pc-windows-msvc.zip";
  throw new Error(`Automatic Pixi download is not supported on ${platform}/${arch}.`);
}

function toSectionKey(pluginId: string): string {
  const safe = pluginId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `plugin-${safe || "ext"}`;
}

function normalizePluginId(raw: string): string {
  const id = raw
    .trim()
    .replace(/^@[^/]+\//, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .toLowerCase();
  if (!id || id.includes("..")) return "";
  return id;
}

function isInsideBase(base: string, candidate: string, allowBase: boolean): boolean {
  const rel = relative(base, candidate);
  if (rel === "") return allowBase;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function canonicalExistingSync(target: string): string {
  const abs = resolve(target);
  try {
    return realpathSync(abs);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(canonicalExistingSync(parent), basename(abs));
  }
}

/** Resolve a manifest-declared path strictly inside `baseDir`, rejecting lexical and symlink escapes. */
function resolveContainedPath(
  baseDir: string,
  rawPath: string,
  options: { allowBase?: boolean } = {},
): string | undefined {
  if (typeof rawPath !== "string" || !rawPath.trim()) return undefined;
  const base = resolve(baseDir);
  const candidate = resolve(base, rawPath);
  const allowBase = options.allowBase === true;
  if (!isInsideBase(base, candidate, allowBase)) return undefined;
  try {
    const realBase = canonicalExistingSync(base);
    const realCandidate = canonicalExistingSync(candidate);
    if (!isInsideBase(realBase, realCandidate, allowBase)) return undefined;
  } catch {
    return undefined;
  }
  return candidate;
}

function readOptionalMarkdown(
  pluginDir: string,
  relativePath: string,
  maxChars = 32_768,
): string | undefined {
  const safePath = resolveContainedPath(pluginDir, relativePath);
  if (!safePath) return undefined;
  try {
    const info = statSync(safePath);
    if (!info.isFile() || info.size > MAX_PLUGIN_MARKDOWN_BYTES) return undefined;
    const text = readFileSync(safePath, "utf8").trim();
    return text ? text.slice(0, maxChars) : undefined;
  } catch {
    return undefined;
  }
}

function collectSkillMarkdown(
  pluginDir: string,
  skillDirs: readonly string[],
): { count: number; body: string } {
  const sections: string[] = [];
  for (const dir of skillDirs) {
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const safeSkillFile = resolveContainedPath(pluginDir, join(dir, entry.name, "SKILL.md"));
        if (!safeSkillFile) continue;
        const info = statSync(safeSkillFile);
        if (!info.isFile() || info.size > MAX_PLUGIN_SKILL_BYTES) continue;
        const raw = readFileSync(safeSkillFile, "utf8").trim();
        if (raw) sections.push(raw);
      }
    } catch {
      // Ignore unreadable skill folder
    }
  }
  return { count: sections.length, body: sections.join("\n\n---\n\n") };
}

function toToolExecutionResult(
  raw: Awaited<ReturnType<RegisteredPluginTool["execute"]>>,
): ToolExecutionResult {
  const output: ToolExecutionResult["output"] = [];
  if (Array.isArray(raw?.content)) {
    for (const part of raw.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        output.push({ type: "text", text: part.text });
      } else if (
        part?.type === "image" &&
        typeof part.data === "string" &&
        typeof part.mimeType === "string"
      ) {
        output.push({ type: "image", data: part.data, mimeType: part.mimeType });
      }
    }
  }
  if (output.length === 0) {
    let fallbackText = "OK";
    if (raw?.details !== undefined) {
      try {
        fallbackText = JSON.stringify(raw.details, null, 2) ?? "OK";
      } catch {
        fallbackText = "OK";
      }
    }
    output.push({ type: "text", text: fallbackText });
  }
  if (raw?.isError) {
    return { output, isError: true };
  }
  let structuredOutput: Record<string, JsonValue> = { ok: true };
  if (raw?.details !== undefined) {
    try {
      const cloned = JSON.parse(JSON.stringify(raw.details)) as JsonValue;
      structuredOutput =
        cloned !== null && typeof cloned === "object" && !Array.isArray(cloned)
          ? (cloned as Record<string, JsonValue>)
          : { ok: true, data: cloned };
    } catch {
      structuredOutput = { ok: true };
    }
  } else {
    const firstText = output.find((part) => part.type === "text")?.text;
    if (firstText) structuredOutput = { ok: true, text: firstText };
  }
  return {
    output,
    structuredOutput,
  };
}

const MAX_SPAWN_OUTPUT_CHARS = 16_384;

function normalizePostInstallTask(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("-") || /[\s\0]/.test(trimmed)) return undefined;
  return trimmed;
}

function runSpawnedCommand(
  cmd: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
    readonly onLine?: (line: string) => void;
  },
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (options.signal?.aborted) {
      rejectPromise(new Error("Operation cancelled"));
      return;
    }
    const child = spawn(cmd, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      if (err) rejectPromise(err);
      else resolvePromise(output);
    };
    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if already exited.
      }
      finish(new Error("Operation cancelled"));
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const handleChunk = (buf: Buffer) => {
      const text = buf.toString("utf8");
      output =
        output.length + text.length > MAX_SPAWN_OUTPUT_CHARS
          ? (output + text).slice(-MAX_SPAWN_OUTPUT_CHARS)
          : output + text;
      if (options.onLine) {
        const lines = text
          .split(/[\r\n]+/)
          .map((line) => line.trim())
          .filter(Boolean);
        const latest = lines.at(-1);
        if (latest) options.onLine(latest.slice(0, 140));
      }
    };
    child.stdout.on("data", handleChunk);
    child.stderr.on("data", handleChunk);
    child.on("error", (err) => finish(err));
    child.on("close", (code) => {
      if (code === 0) finish();
      else finish(new Error(`Command failed (exit ${code ?? "unknown"}): ${output.slice(-900)}`));
    });
  });
}

/**
 * Generic, lazy-loaded plugin host for Eta.
 * Disabled plugins never import code, register tools, inject prompt tokens, or spawn processes.
 */
export class DesktopPluginManager {
  private readonly dataRoot: string;
  private readonly userPluginsRoot: string;
  private readonly runtimesRoot: string;
  private readonly managedBinDir: string;
  private readonly searchRoots: readonly string[];
  private readonly storePath: string;
  private readonly discovered = new Map<string, DiscoveredPlugin>();
  private readonly enabledIds = new Set<string>();
  private readonly loaded = new Map<string, LoadedPlugin>();
  private readonly loadEpochs = new Map<string, number>();
  private readonly errors = new Map<string, string>();
  private readonly activeTasks = new Map<string, ActiveTask>();
  private readonly listeners = new Set<() => void>();
  private persistTail: Promise<void> = Promise.resolve();
  private disposed = false;
  private initialized = false;
  private initPromise: Promise<void> | undefined;

  constructor(options: {
    readonly root: string;
    readonly dataRoot: string;
    readonly extraRoots?: readonly string[];
  }) {
    this.dataRoot = resolve(options.dataRoot);
    this.userPluginsRoot = join(this.dataRoot, "plugins");
    this.runtimesRoot = join(this.dataRoot, "plugin-runtimes");
    this.managedBinDir = join(this.dataRoot, "bin");
    this.storePath = join(this.dataRoot, "plugins.json");
    const unpackedRoot = options.root.endsWith(".asar") ? `${options.root}.unpacked` : undefined;
    const roots = [
      ...(unpackedRoot ? [join(unpackedRoot, "extensions")] : []),
      join(options.root, "extensions"),
      this.userPluginsRoot,
      ...(options.extraRoots ?? []),
    ];
    this.searchRoots = [...new Set(roots.map((r) => resolve(r)))];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Keep other listeners running
      }
    }
  }

  private findPixiBinary(): string | undefined {
    const exe = pixiExecutableName();
    const candidates = [
      process.env.ETA_PLUGIN_PIXI_BIN,
      process.env.ETA_MOL_PIXI_BIN,
      join(this.managedBinDir, exe),
      join(homedir(), ".pixi", "bin", exe),
      "/opt/homebrew/bin/pixi",
      "/usr/local/bin/pixi",
    ].filter((value): value is string => Boolean(value));
    for (const candidate of candidates) {
      if (isRegularFileSync(candidate)) return candidate;
    }
    return undefined;
  }

  private async ensurePixiBinary(signal: AbortSignal): Promise<string> {
    const existing = this.findPixiBinary();
    if (existing) return existing;

    const archiveName = pixiReleaseArchiveName();
    const url = `https://github.com/prefix-dev/pixi/releases/latest/download/${archiveName}`;
    await mkdir(this.managedBinDir, { recursive: true });
    const stageDir = await mkdtemp(join(this.managedBinDir, ".pixi-dl-"));
    const archivePath = join(stageDir, archiveName);

    try {
      const resp = await fetch(url, { signal, redirect: "follow" });
      if (!resp.ok) {
        void resp.body?.cancel().catch(() => {});
        throw new Error(`Failed to download Pixi (${resp.status} ${resp.statusText}) from ${url}`);
      }
      if (resp.url && !resp.url.startsWith("https://")) {
        void resp.body?.cancel().catch(() => {});
        throw new Error(`Refused insecure Pixi download redirect: ${resp.url}`);
      }
      const declaredLength = Number(resp.headers.get("content-length") ?? "0");
      if (Number.isFinite(declaredLength) && declaredLength > MAX_PIXI_ARCHIVE_BYTES) {
        void resp.body?.cancel().catch(() => {});
        throw new Error("Pixi release archive exceeds maximum allowed size.");
      }
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      if (resp.body) {
        const reader = resp.body.getReader();
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            totalBytes += part.value.byteLength;
            if (totalBytes > MAX_PIXI_ARCHIVE_BYTES) {
              throw new Error("Pixi release archive exceeds maximum allowed size.");
            }
            chunks.push(part.value);
          }
        } finally {
          void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      }
      await writeFile(archivePath, Buffer.concat(chunks, totalBytes));

      if (archiveName.endsWith(".tar.gz")) {
        await runSpawnedCommand("tar", ["-xzf", archivePath, "-C", stageDir], {
          cwd: stageDir,
          signal,
        });
      } else {
        await runSpawnedCommand(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            "Expand-Archive -Force -LiteralPath $env:ETA_PIXI_ARCHIVE -DestinationPath $env:ETA_PIXI_DEST",
          ],
          {
            cwd: stageDir,
            env: {
              ...process.env,
              ETA_PIXI_ARCHIVE: archivePath,
              ETA_PIXI_DEST: stageDir,
            },
            signal,
          },
        );
      }

      const extractedBin = resolveContainedPath(stageDir, pixiExecutableName());
      if (!extractedBin || !isRegularFileSync(extractedBin)) {
        throw new Error(`Pixi archive extracted but binary was not found in ${stageDir}`);
      }
      if (process.platform !== "win32") {
        await chmod(extractedBin, 0o755);
      }
      const installedBin = join(this.managedBinDir, pixiExecutableName());
      try {
        await rename(extractedBin, installedBin);
      } catch (error) {
        if (!isRegularFileSync(installedBin)) throw error;
      }
      return installedBin;
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Resolves where this plugin's Pixi runtime lives (existing dev env or writable userData dir). */
  private resolveRuntimeLocation(plugin: DiscoveredPlugin): {
    readonly runtimeDir: string;
    readonly installed: boolean;
  } {
    const managedDir = join(this.runtimesRoot, plugin.id);
    if (existsSync(join(managedDir, ".pixi"))) {
      return { runtimeDir: managedDir, installed: true };
    }
    if (plugin.runtime && existsSync(plugin.runtime.envDir)) {
      return { runtimeDir: plugin.rootDir, installed: true };
    }
    return { runtimeDir: managedDir, installed: false };
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = this.initialize().finally(() => {
        this.initPromise = undefined;
      });
    }
    await this.initPromise;
  }

  private async initialize(): Promise<void> {
    await this.readPersistedState();
    this.scanCatalog();
    for (const id of this.enabledIds) {
      if (this.discovered.has(id)) {
        await this.loadPlugin(id);
      }
    }
    this.initialized = true;
  }

  private async readPersistedState(): Promise<void> {
    this.enabledIds.clear();
    try {
      const raw = JSON.parse(await readFile(this.storePath, "utf8")) as { enabled?: unknown };
      if (Array.isArray(raw?.enabled)) {
        for (const entry of raw.enabled) {
          if (typeof entry === "string" && entry.trim()) {
            this.enabledIds.add(entry.trim());
          }
        }
      }
    } catch {
      // Missing or unreadable store defaults to empty enabled set (zero burden)
    }
  }

  private writePersistedState(): Promise<void> {
    const next = this.persistTail.then(async () => {
      await mkdir(this.dataRoot, { recursive: true });
      const tmp = `${this.storePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(
          tmp,
          `${JSON.stringify({ enabled: [...this.enabledIds].sort() }, null, 2)}\n`,
          { encoding: "utf8", flag: "wx", mode: 0o600 },
        );
        await rename(tmp, this.storePath);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
    });
    this.persistTail = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private scanCatalog(): void {
    this.discovered.clear();
    for (const rootDir of this.searchRoots) {
      if (!existsSync(rootDir)) continue;
      let entries;
      try {
        entries = readdirSync(rootDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const pluginDir = join(rootDir, entry.name);
        const manifestPath = join(pluginDir, "package.json");
        if (!existsSync(manifestPath)) continue;
        let pkg: RawPackageJson;
        try {
          pkg = JSON.parse(readFileSync(manifestPath, "utf8")) as RawPackageJson;
        } catch {
          continue;
        }
        const meta = pkg.etaPlugin;
        const piExtEntry = pkg.pi?.extensions?.[0];
        if (!meta && !piExtEntry) continue;

        const id = normalizePluginId(meta?.id || pkg.name || basename(pluginDir));
        if (!id || this.discovered.has(id)) continue;

        const entryRel = meta?.entry || piExtEntry;
        if (!entryRel) continue;
        const entryPath = resolveContainedPath(pluginDir, entryRel);
        if (!entryPath || !existsSync(entryPath)) continue;

        const rawSkillDirs = meta?.skills ?? pkg.pi?.skills ?? [];
        const skillDirs = rawSkillDirs
          .map((rel) => resolveContainedPath(pluginDir, rel, { allowBase: true }))
          .filter((dir): dir is string => Boolean(dir));

        let runtime: DiscoveredPlugin["runtime"];
        if (meta?.runtime?.kind === "pixi") {
          const resolvedManifest = resolveContainedPath(
            pluginDir,
            meta.runtime.manifest || "./pixi.toml",
          );
          const resolvedEnvDir = resolveContainedPath(pluginDir, meta.runtime.envDir || "./.pixi");
          if (resolvedManifest && resolvedEnvDir) {
            runtime = {
              kind: "pixi",
              manifestPath: resolvedManifest,
              envDir: resolvedEnvDir,
              postInstallTask: normalizePostInstallTask(meta.runtime.postInstallTask),
              extraDirs: (meta.runtime.extraDirs ?? [])
                .map((rel) => resolveContainedPath(pluginDir, rel))
                .filter((dir): dir is string => Boolean(dir)),
              estimatedSize: meta.runtime.estimatedSize,
            };
          }
        }

        const rawPublisher =
          meta?.publisher ||
          (typeof pkg.author === "string" ? pkg.author : pkg.author?.name) ||
          "Eta Extensions";
        const rawTags = (meta?.tags ?? pkg.keywords ?? []).filter(
          (tag): tag is string =>
            typeof tag === "string" &&
            tag.trim().length > 0 &&
            tag !== "pi-package" &&
            tag !== "eta-plugin",
        );
        const declaredTools: DesktopPluginToolInfo[] = (meta?.tools ?? [])
          .filter((tool): tool is DesktopPluginToolInfo =>
            Boolean(tool && typeof tool.name === "string" && typeof tool.description === "string"),
          )
          .map((tool) => ({
            name: tool.name,
            ...(tool.label ? { label: tool.label } : {}),
            description: tool.description,
          }));

        this.discovered.set(id, {
          id,
          name: meta?.name || pkg.name || id,
          nameZh: meta?.nameZh,
          version: pkg.version || "0.0.0",
          publisher: rawPublisher,
          license: meta?.license || pkg.license,
          icon: meta?.icon,
          description: meta?.description || pkg.description || "",
          descriptionZh: meta?.descriptionZh,
          category: meta?.category,
          tags: rawTags,
          readme: readOptionalMarkdown(pluginDir, "README.md"),
          readmeZh: readOptionalMarkdown(pluginDir, "README.zh-CN.md"),
          declaredTools,
          deferred: meta?.deferred === true,
          rootDir: pluginDir,
          removablePackage: resolve(rootDir) === resolve(this.userPluginsRoot),
          entryPath,
          piExtensionDir: pkg.pi?.extensions?.length ? pluginDir : undefined,
          skillDirs,
          samplePrompt: meta?.samplePrompt,
          samplePromptZh: meta?.samplePromptZh,
          runtime,
        });
      }
    }
  }

  private bumpLoadEpoch(id: string): number {
    const next = (this.loadEpochs.get(id) ?? 0) + 1;
    this.loadEpochs.set(id, next);
    return next;
  }

  private async runDisposer(dispose: (() => void | Promise<void>) | undefined): Promise<void> {
    if (!dispose) return;
    try {
      await dispose();
    } catch {
      // Never allow a faulty plugin disposer to block disabling, reloading, or shutdown.
    }
  }

  private async disposeLoadedPlugin(id: string, bumpEpoch = true): Promise<void> {
    if (bumpEpoch) this.bumpLoadEpoch(id);
    const existing = this.loaded.get(id);
    if (!existing) return;
    this.loaded.delete(id);
    await this.runDisposer(existing.dispose);
  }

  private async loadPlugin(id: string, options: { temporary?: boolean } = {}): Promise<void> {
    const plugin = this.discovered.get(id);
    if (!plugin || this.disposed) return;
    const temporary = options.temporary === true;
    const epoch = this.bumpLoadEpoch(id);
    await this.disposeLoadedPlugin(id, false);
    if (this.disposed || this.loadEpochs.get(id) !== epoch) return;
    this.errors.delete(id);
    let dispose: (() => Promise<void>) | undefined;
    try {
      const safeEntryPath = resolveContainedPath(plugin.rootDir, plugin.entryPath);
      if (!safeEntryPath) {
        throw new Error(`Plugin entry '${plugin.entryPath}' escapes plugin directory.`);
      }
      const modUrl = `${pathToFileURL(safeEntryPath).href}?v=${Date.now()}`;
      const mod = (await import(modUrl)) as {
        default?: (api: {
          readonly runtimeDir?: string;
          readonly pixiBin?: string;
          registerTool: (tool: RegisteredPluginTool) => void;
          registerCommand?: (...args: unknown[]) => void;
          on?: (...args: unknown[]) => void;
          registerShortcut?: (...args: unknown[]) => void;
          registerFlag?: (...args: unknown[]) => void;
        }) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
        checkHealth?: (signal?: AbortSignal) => Promise<unknown>;
        dispose?: () => void | Promise<void>;
      };
      if (this.disposed || this.loadEpochs.get(id) !== epoch) return;
      if (typeof mod.default !== "function") {
        throw new Error(
          `Plugin entry '${plugin.entryPath}' does not export a default registrar function.`,
        );
      }
      const collected: RegisteredPluginTool[] = [];
      const runtimeLocation = plugin.runtime ? this.resolveRuntimeLocation(plugin) : undefined;
      const returnedCleanup = await mod.default({
        runtimeDir: runtimeLocation?.runtimeDir,
        pixiBin: this.findPixiBinary(),
        registerTool: (tool) => {
          collected.push(tool);
        },
        registerCommand: () => {},
        on: () => {},
        registerShortcut: () => {},
        registerFlag: () => {},
      });
      const cleanupFns = [
        typeof returnedCleanup === "function" ? returnedCleanup : undefined,
        typeof mod.dispose === "function" ? mod.dispose : undefined,
      ].filter((fn): fn is () => void | Promise<void> => Boolean(fn));
      dispose =
        cleanupFns.length > 0
          ? async () => {
              for (const fn of cleanupFns) {
                await this.runDisposer(fn);
              }
            }
          : undefined;

      // Validate load ownership after async registration; dispose retired instances immediately.
      if (
        this.disposed ||
        this.loadEpochs.get(id) !== epoch ||
        (!temporary && !this.enabledIds.has(id))
      ) {
        await this.runDisposer(dispose);
        return;
      }

      const etaTools: ToolRegistration[] = collected.map((tool) => {
        const deferred = tool.deferred ?? plugin.deferred;
        return defineTool({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          ...(deferred ? { deferred: true } : {}),
          structuredOutputSchema: { type: "object", additionalProperties: true },
          replay: "unsafe",
          executionMode: "sequential",
          execute: async (args, api, context) => {
            try {
              const raw = await tool.execute(
                api.callId,
                (args && typeof args === "object" ? args : {}) as Record<string, unknown>,
                context.abortSignal,
              );
              return toToolExecutionResult(raw);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              return {
                output: [{ type: "text", text: `Error executing ${tool.name}: ${message}` }],
                isError: true,
              };
            }
          },
        });
      });

      const skills = collectSkillMarkdown(plugin.rootDir, plugin.skillDirs);
      const extSections = skills.body
        ? [
            section(
              toSectionKey(plugin.id),
              () => `# Plugin Guide: ${plugin.name}\n\n${skills.body}`,
            ),
          ]
        : [];

      const extension = defineExtension({
        name: `plugin:${plugin.id}`,
        tools: etaTools,
        ...(extSections.length ? { sections: extSections } : {}),
      });

      this.loaded.set(id, {
        extension,
        tools: collected.map((t) => ({
          name: t.name,
          ...(t.label ? { label: t.label } : {}),
          description: t.description,
        })),
        checkHealth: typeof mod.checkHealth === "function" ? mod.checkHealth : undefined,
        ...(dispose ? { dispose } : {}),
      });
    } catch (error) {
      await this.runDisposer(dispose);
      if (
        !this.disposed &&
        this.loadEpochs.get(id) === epoch &&
        (temporary || this.enabledIds.has(id))
      ) {
        this.loaded.delete(id);
        this.errors.set(id, error instanceof Error ? error.message : String(error));
      }
    }
  }

  private buildPluginInfo(plugin: DiscoveredPlugin): DesktopPluginInfo {
    const enabled = this.enabledIds.has(plugin.id);
    const loaded = this.loaded.get(plugin.id);
    const error = this.errors.get(plugin.id);
    const skills = collectSkillMarkdown(plugin.rootDir, plugin.skillDirs);
    const runtimeLoc = plugin.runtime ? this.resolveRuntimeLocation(plugin) : undefined;
    const runtime: DesktopPluginRuntimeInfo | undefined = plugin.runtime
      ? {
          kind: "pixi",
          installed: runtimeLoc?.installed ?? false,
          binaryAvailable: this.findPixiBinary() !== undefined,
          estimatedSize: plugin.runtime.estimatedSize,
          manifestPath: plugin.runtime.manifestPath,
          runtimeDir: runtimeLoc?.runtimeDir,
        }
      : undefined;
    const activeTask = this.activeTasks.get(plugin.id);

    return {
      id: plugin.id,
      name: plugin.name,
      ...(plugin.nameZh ? { nameZh: plugin.nameZh } : {}),
      version: plugin.version,
      ...(plugin.publisher ? { publisher: plugin.publisher } : {}),
      ...(plugin.license ? { license: plugin.license } : {}),
      ...(plugin.icon ? { icon: plugin.icon } : {}),
      description: plugin.description,
      ...(plugin.descriptionZh ? { descriptionZh: plugin.descriptionZh } : {}),
      ...(plugin.category ? { category: plugin.category } : {}),
      tags: plugin.tags,
      ...(plugin.readme ? { readme: plugin.readme } : {}),
      ...(plugin.readmeZh ? { readmeZh: plugin.readmeZh } : {}),
      rootDir: plugin.rootDir,
      enabled,
      status: error ? "error" : enabled ? "enabled" : "disabled",
      ...(error ? { error } : {}),
      ...(plugin.samplePrompt ? { samplePrompt: plugin.samplePrompt } : {}),
      ...(plugin.samplePromptZh ? { samplePromptZh: plugin.samplePromptZh } : {}),
      tools: loaded?.tools ?? [],
      declaredTools: plugin.declaredTools,
      skillCount: skills.count,
      supportsHealthCheck: Boolean(loaded?.checkHealth || plugin.runtime),
      canUninstall: Boolean(plugin.removablePackage || runtime?.installed || enabled),
      removablePackage: plugin.removablePackage,
      ...(runtime ? { runtime } : {}),
      ...(activeTask ? { task: activeTask.progress } : {}),
    };
  }

  private updateTaskProgress(
    pluginId: string,
    token: symbol,
    progress: DesktopPluginTaskProgress,
  ): void {
    const active = this.activeTasks.get(pluginId);
    if (!active || active.token !== token) return;
    active.progress = progress;
    this.notify();
  }

  async snapshot(): Promise<DesktopPluginsSnapshot> {
    await this.ensureInitialized();
    const plugins = [...this.discovered.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((plugin) => this.buildPluginInfo(plugin));
    return {
      plugins,
      searchRoots: [...this.searchRoots],
    };
  }

  async refresh(): Promise<DesktopPluginsSnapshot> {
    await this.ensureInitialized();
    this.scanCatalog();
    for (const id of this.enabledIds) {
      if (this.discovered.has(id) && !this.loaded.has(id)) {
        await this.loadPlugin(id);
      } else if (!this.discovered.has(id)) {
        await this.disposeLoadedPlugin(id);
      }
    }
    this.notify();
    return this.snapshot();
  }

  async setEnabled(pluginId: string, enabled: boolean): Promise<DesktopPluginsSnapshot> {
    await this.ensureInitialized();
    if (!this.discovered.has(pluginId)) {
      throw new Error(`Unknown plugin: ${pluginId}`);
    }
    if (enabled) {
      this.enabledIds.add(pluginId);
      await this.loadPlugin(pluginId);
    } else {
      this.enabledIds.delete(pluginId);
      await this.disposeLoadedPlugin(pluginId);
      this.errors.delete(pluginId);
    }
    await this.writePersistedState();
    this.notify();
    return this.snapshot();
  }

  async setupRuntime(pluginId: string): Promise<DesktopPluginsSnapshot> {
    await this.ensureInitialized();
    const plugin = this.discovered.get(pluginId);
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`);
    if (!plugin.runtime) return this.snapshot();
    if (this.activeTasks.has(pluginId)) {
      throw new Error(`Another operation is already running for plugin '${pluginId}'.`);
    }

    const totalSteps = plugin.runtime.postInstallTask ? 3 : 2;
    const token = Symbol("plugin-install");
    const controller = new AbortController();
    const done = Promise.withResolvers<void>();
    this.activeTasks.set(pluginId, {
      token,
      controller,
      done: done.promise,
      progress: {
        kind: "install",
        phase: "downloading-pixi",
        step: 1,
        totalSteps,
      },
    });
    this.errors.delete(pluginId);
    this.notify();

    try {
      // Step 1: Ensure Pixi binary exists (auto-download into userData/bin if missing)
      const pixiBin = await this.ensurePixiBinary(controller.signal);

      // Step 2: Prepare writable runtime directory and install Pixi environment
      const runtimeDir = this.resolveRuntimeLocation(plugin).runtimeDir;
      await mkdir(runtimeDir, { recursive: true });
      const targetManifest = join(runtimeDir, "pixi.toml");
      if (resolve(targetManifest) !== resolve(plugin.runtime.manifestPath)) {
        await copyFile(plugin.runtime.manifestPath, targetManifest);
        const srcLock = join(plugin.rootDir, "pixi.lock");
        if (existsSync(srcLock)) {
          await copyFile(srcLock, join(runtimeDir, "pixi.lock"));
        }
      }

      let lastPush = 0;
      this.updateTaskProgress(pluginId, token, {
        kind: "install",
        phase: "installing-env",
        step: 2,
        totalSteps,
      });

      await runSpawnedCommand(pixiBin, ["install", "--manifest-path", targetManifest], {
        cwd: runtimeDir,
        signal: controller.signal,
        onLine: (line) => {
          const now = Date.now();
          if (now - lastPush >= 400) {
            lastPush = now;
            this.updateTaskProgress(pluginId, token, {
              kind: "install",
              phase: "installing-env",
              step: 2,
              totalSteps,
              detail: line,
            });
          }
        },
      });

      // Step 3: Optional post-install asset bootstrap (e.g. P2Rank)
      if (plugin.runtime.postInstallTask) {
        this.updateTaskProgress(pluginId, token, {
          kind: "install",
          phase: "post-install",
          step: 3,
          totalSteps,
        });
        await runSpawnedCommand(
          pixiBin,
          [
            "run",
            "--manifest-path",
            targetManifest,
            "--no-progress",
            plugin.runtime.postInstallTask,
          ],
          {
            cwd: plugin.rootDir,
            env: {
              ...process.env,
              PYTHONPATH: plugin.rootDir,
              ETA_PLUGIN_RUNTIME_DIR: runtimeDir,
            },
            signal: controller.signal,
            onLine: (line) => {
              const now = Date.now();
              if (now - lastPush >= 400) {
                lastPush = now;
                this.updateTaskProgress(pluginId, token, {
                  kind: "install",
                  phase: "post-install",
                  step: 3,
                  totalSteps,
                  detail: line,
                });
              }
            },
          },
        );
      }

      // Reload plugin if already enabled so it picks up the newly installed runtimeDir & pixiBin
      if (this.enabledIds.has(pluginId)) {
        await this.loadPlugin(pluginId);
      }
      return this.snapshot();
    } finally {
      if (this.activeTasks.get(pluginId)?.token === token) {
        this.activeTasks.delete(pluginId);
        this.notify();
      }
      done.resolve();
    }
  }

  cancelSetup(pluginId: string): boolean {
    const active = this.activeTasks.get(pluginId);
    if (!active || active.progress.kind !== "install") return false;
    active.controller.abort();
    return true;
  }

  /**
   * One-click uninstall: disables plugin (zero tools/tokens), deletes its isolated runtime &
   * downloaded assets, and removes the package folder if it was user-installed in userData/plugins.
   */
  async uninstall(pluginId: string): Promise<DesktopPluginsSnapshot> {
    await this.ensureInitialized();
    const plugin = this.discovered.get(pluginId);
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`);

    // Reject overlapping uninstalls; cancel any in-flight install and wait for it to stop first.
    const previousTask = this.activeTasks.get(pluginId);
    if (previousTask?.progress.kind === "uninstall") {
      throw new Error(`Plugin '${pluginId}' is already being uninstalled.`);
    }
    this.cancelSetup(pluginId);

    const token = Symbol("plugin-uninstall");
    const controller = new AbortController();
    const done = Promise.withResolvers<void>();
    this.activeTasks.set(pluginId, {
      token,
      controller,
      done: done.promise,
      progress: {
        kind: "uninstall",
        phase: "uninstalling",
        step: 1,
        totalSteps: 1,
      },
    });
    this.notify();

    try {
      if (previousTask?.progress.kind === "install") {
        await previousTask.done;
      }
      // 1) Disable immediately so open threads unload tools & skill prompt sections
      this.enabledIds.delete(pluginId);
      await this.disposeLoadedPlugin(pluginId);
      this.errors.delete(pluginId);
      await this.writePersistedState();

      // 2) Delete managed writable runtime dir (<dataRoot>/plugin-runtimes/<id>)
      const managedRuntimeDir = resolveContainedPath(this.runtimesRoot, plugin.id);
      if (managedRuntimeDir) {
        await rm(managedRuntimeDir, { recursive: true, force: true });
      }

      // 3) Delete in-place runtime dirs strictly inside plugin root (dev checkout .pixi / extraDirs)
      if (plugin.runtime) {
        const safeEnvDir = resolveContainedPath(plugin.rootDir, plugin.runtime.envDir);
        if (safeEnvDir) {
          await rm(safeEnvDir, { recursive: true, force: true });
        }
        for (const extraDir of plugin.runtime.extraDirs) {
          const safeExtraDir = resolveContainedPath(plugin.rootDir, extraDir);
          if (safeExtraDir) {
            await rm(safeExtraDir, { recursive: true, force: true });
          }
        }
      }

      // 4) If user-installed under userData/plugins/<id>, remove the plugin package folder too
      if (plugin.removablePackage) {
        const safePackageDir = resolveContainedPath(this.userPluginsRoot, plugin.rootDir);
        if (safePackageDir) {
          await rm(safePackageDir, { recursive: true, force: true });
        }
        this.scanCatalog();
      }

      return this.snapshot();
    } finally {
      if (this.activeTasks.get(pluginId)?.token === token) {
        this.activeTasks.delete(pluginId);
      }
      done.resolve();
      this.notify();
    }
  }

  async checkHealth(pluginId: string): Promise<DesktopPluginHealthResult> {
    await this.ensureInitialized();
    const plugin = this.discovered.get(pluginId);
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`);
    const wasLoaded = this.loaded.has(pluginId);
    if (!wasLoaded) {
      await this.loadPlugin(pluginId, { temporary: true });
    }
    const loaded = this.loaded.get(pluginId);
    const loadErr = this.errors.get(pluginId);
    try {
      if (loadErr) {
        return { ok: false, summary: loadErr };
      }
      if (loaded?.checkHealth) {
        try {
          const res = (await loaded.checkHealth(AbortSignal.timeout(25_000))) as Record<
            string,
            unknown
          >;
          return {
            ok: true,
            summary: "Runtime healthy",
            details: res,
          };
        } catch (error) {
          return {
            ok: false,
            summary: error instanceof Error ? error.message : String(error),
          };
        }
      }
      return { ok: true, summary: `Loaded ${loaded?.tools.length ?? 0} tool(s)` };
    } finally {
      if (
        !wasLoaded &&
        !this.enabledIds.has(pluginId) &&
        loaded &&
        this.loaded.get(pluginId) === loaded
      ) {
        await this.disposeLoadedPlugin(pluginId);
        this.errors.delete(pluginId);
      }
    }
  }

  pluginDirectory(pluginId: string): string {
    const plugin = this.discovered.get(pluginId);
    if (!plugin) throw new Error(`Unknown plugin: ${pluginId}`);
    return plugin.rootDir;
  }

  /** Returns active `@eta/agent` extensions for currently enabled plugins (empty when none enabled). */
  async activeExtensions(): Promise<readonly Extension[]> {
    await this.ensureInitialized();
    const result: Extension[] = [];
    for (const id of this.enabledIds) {
      const loaded = this.loaded.get(id);
      if (loaded) result.push(loaded.extension);
    }
    return result;
  }

  /** Returns Pi extension paths for currently enabled plugins (empty when none enabled). */
  enabledPiExtensionPaths(): readonly string[] {
    if (!this.initialized) return [];
    const paths: string[] = [];
    for (const id of this.enabledIds) {
      const plugin = this.discovered.get(id);
      if (plugin?.piExtensionDir) paths.push(plugin.piExtensionDir);
    }
    return paths;
  }

  /** Cancels in-flight tasks and runs dispose hooks for all loaded plugins on shutdown. */
  async dispose(): Promise<void> {
    this.disposed = true;
    for (const active of this.activeTasks.values()) {
      active.controller.abort();
    }
    this.activeTasks.clear();
    for (const id of new Set([...this.discovered.keys(), ...this.loaded.keys()])) {
      await this.disposeLoadedPlugin(id);
    }
  }
}
