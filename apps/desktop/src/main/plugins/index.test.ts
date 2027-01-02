import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { createRegistry } from "@eta/agent";
import { DesktopPluginManager } from "./index.ts";

const repoRoot = resolve(import.meta.dirname, "../../../../..");
const tempDirs: string[] = [];

async function makeTempDir(prefix = "eta-plugins-test-") {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createFakePlugin(parentDir: string, id: string) {
  const pluginDir = join(parentDir, id);
  await mkdir(join(pluginDir, "src"), { recursive: true });
  await mkdir(join(pluginDir, ".pixi"), { recursive: true });
  await mkdir(join(pluginDir, ".p2rank"), { recursive: true });
  await writeFile(join(pluginDir, "pixi.toml"), '[workspace]\nname = "demo"\n');
  await writeFile(join(pluginDir, ".pixi", "marker"), "ok");
  await writeFile(join(pluginDir, ".p2rank", "marker"), "ok");
  await writeFile(
    join(pluginDir, "src", "plugin.mjs"),
    `export default function register(api) {
  api.registerTool({
    name: "${id.replaceAll("-", "_")}_ping",
    label: "Ping",
    description: "Demo tool",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: "pong" }], details: { ok: true } };
    },
  });
}
`,
  );
  await writeFile(
    join(pluginDir, "package.json"),
    JSON.stringify(
      {
        name: id,
        version: "0.1.0",
        description: "Fake plugin",
        etaPlugin: {
          id,
          name: "Demo Plugin",
          entry: "./src/plugin.mjs",
          runtime: {
            kind: "pixi",
            manifest: "pixi.toml",
            estimatedSize: "~10 MB",
            extraDirs: [".p2rank"],
          },
        },
      },
      null,
      2,
    ),
  );
  return pluginDir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("DesktopPluginManager", () => {
  test("discovers local plugins disabled by default with zero active tools", async () => {
    const dataRoot = await makeTempDir();
    const manager = new DesktopPluginManager({ root: repoRoot, dataRoot });

    const snap = await manager.snapshot();
    const mol = snap.plugins.find((p) => p.id === "mol-docking");
    expect(mol).toBeDefined();
    expect(mol?.enabled).toBe(false);
    expect(mol?.status).toBe("disabled");
    expect(mol?.tools).toEqual([]);
    expect(mol?.declaredTools.length).toBe(6);
    expect(mol?.publisher).toBe("Eta Science");
    expect(mol?.icon).toBe("molecule");
    expect(mol?.readmeZh).toContain("SCI 出版级 3D/2D 三联图");
    expect(await manager.activeExtensions()).toEqual([]);
    expect(manager.enabledPiExtensionPaths()).toEqual([]);
  });

  test("enabling loads tools + skill section, persists across reopen, and disabling unloads cleanly", async () => {
    const dataRoot = await makeTempDir();
    const manager = new DesktopPluginManager({ root: repoRoot, dataRoot });
    let notifications = 0;
    const unsubscribe = manager.subscribe(() => {
      notifications++;
    });

    const enabledSnap = await manager.setEnabled("mol-docking", true);
    const molEnabled = enabledSnap.plugins.find((p) => p.id === "mol-docking");
    expect(molEnabled?.enabled).toBe(true);
    expect(molEnabled?.status).toBe("enabled");
    expect(molEnabled?.tools.map((t) => t.name)).toContain("mol_resolve_structures");
    expect(molEnabled?.tools.map((t) => t.name)).toContain("mol_export_deliverables");
    expect(notifications).toBe(1);

    const active = await manager.activeExtensions();
    expect(active).toHaveLength(1);
    expect(active[0]?.name).toBe("plugin:mol-docking");
    expect(active[0]?.tools?.length).toBe(6);
    expect(active[0]?.sections?.length).toBe(1);
    expect(manager.enabledPiExtensionPaths()).toHaveLength(1);

    // Must install cleanly into a real @eta/agent Registry (validates section keys & unique tool names)
    const registry = createRegistry();
    expect(() => registry.install(active[0]!)).not.toThrow();
    const registeredTools = registry
      .snapshot()
      .tools()
      .map((entry) => entry.tool);
    expect(registeredTools.map((tool) => tool.name)).toContain("mol_resolve_structures");
    // Every adapted tool declares structuredOutputSchema so codemode resolves structured JS objects instead of failing
    for (const tool of registeredTools) {
      expect(tool.structuredOutputSchema).toBeDefined();
    }
    expect(
      registry
        .snapshot()
        .sections()
        .map((entry) => entry.section.key),
    ).toEqual(["plugin-mol-docking"]);

    // Reopen fresh manager against same dataRoot: enabled state persists
    const reopened = new DesktopPluginManager({ root: repoRoot, dataRoot });
    const reopenedSnap = await reopened.snapshot();
    expect(reopenedSnap.plugins.find((p) => p.id === "mol-docking")?.enabled).toBe(true);
    expect((await reopened.activeExtensions()).length).toBe(1);

    // Disable cleanly returns to zero active tools
    const disabledSnap = await reopened.setEnabled("mol-docking", false);
    expect(disabledSnap.plugins.find((p) => p.id === "mol-docking")?.enabled).toBe(false);
    expect(await reopened.activeExtensions()).toEqual([]);
    expect(reopened.enabledPiExtensionPaths()).toEqual([]);

    unsubscribe();
  });

  test("rejects unknown and prototype-property plugin ids safely", async () => {
    const dataRoot = await makeTempDir();
    const manager = new DesktopPluginManager({ root: repoRoot, dataRoot });
    await expect(manager.setEnabled("constructor", true)).rejects.toThrow(/Unknown plugin/);
    await expect(manager.setEnabled("__proto__", true)).rejects.toThrow(/Unknown plugin/);
    await expect(manager.uninstall("constructor")).rejects.toThrow(/Unknown plugin/);
    expect(manager.cancelSetup("mol-docking")).toBe(false);
  });

  test("uninstall disables a bundled plugin, removes runtime & extraDirs, and keeps package discoverable", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-bundled-root-");
    const extDir = join(fakeRoot, "extensions");
    await mkdir(extDir, { recursive: true });
    const pluginDir = await createFakePlugin(extDir, "bundled-demo");

    // Also populate writable dataRoot/plugin-runtimes/<id> to verify both locations are cleaned
    const dataRuntimeDir = join(dataRoot, "plugin-runtimes", "bundled-demo");
    await mkdir(join(dataRuntimeDir, ".pixi"), { recursive: true });
    await writeFile(join(dataRuntimeDir, ".pixi", "marker"), "ok");

    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    await manager.setEnabled("bundled-demo", true);
    expect((await manager.activeExtensions()).length).toBe(1);

    const before = (await manager.snapshot()).plugins.find((p) => p.id === "bundled-demo");
    expect(before?.enabled).toBe(true);
    expect(before?.canUninstall).toBe(true);
    expect(before?.removablePackage).toBe(false);
    expect(before?.runtime?.installed).toBe(true);

    const afterSnap = await manager.uninstall("bundled-demo");
    const after = afterSnap.plugins.find((p) => p.id === "bundled-demo");
    expect(after).toBeDefined();
    expect(after?.enabled).toBe(false);
    expect(after?.status).toBe("disabled");
    expect(after?.runtime?.installed).toBe(false);
    expect(after?.canUninstall).toBe(false);
    expect(await manager.activeExtensions()).toEqual([]);
    expect(existsSync(join(pluginDir, ".pixi"))).toBe(false);
    expect(existsSync(join(pluginDir, ".p2rank"))).toBe(false);
    expect(existsSync(dataRuntimeDir)).toBe(false);
    // Bundled package source remains intact so user can reinstall later
    expect(existsSync(join(pluginDir, "package.json"))).toBe(true);

    // Persisted disabled state survives reopen
    const reopened = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    expect((await reopened.snapshot()).plugins.find((p) => p.id === "bundled-demo")?.enabled).toBe(
      false,
    );
  });

  test("uninstall removes both runtime and package directory for user-installed plugins under dataRoot/plugins", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-empty-root-");
    const userPluginsDir = join(dataRoot, "plugins");
    await mkdir(userPluginsDir, { recursive: true });
    const pluginDir = await createFakePlugin(userPluginsDir, "user-demo");

    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    await manager.setEnabled("user-demo", true);
    const before = (await manager.snapshot()).plugins.find((p) => p.id === "user-demo");
    expect(before?.canUninstall).toBe(true);
    expect(before?.removablePackage).toBe(true);

    const afterSnap = await manager.uninstall("user-demo");
    expect(afterSnap.plugins.find((p) => p.id === "user-demo")).toBeUndefined();
    expect(await manager.activeExtensions()).toEqual([]);
    expect(existsSync(pluginDir)).toBe(false);
  });

  test("rejects traversal plugin ids, escaping entries/symlinks, and prevents uninstall from deleting outside plugin root", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-sec-root-");
    const extDir = join(fakeRoot, "extensions");
    await mkdir(extDir, { recursive: true });

    const victimDir = join(fakeRoot, "victim");
    await mkdir(victimDir, { recursive: true });
    await writeFile(join(victimDir, "keep.txt"), "do-not-delete");
    await writeFile(join(fakeRoot, "outside.mjs"), "export default function () {}\n");

    // 1) Dot-segment traversal plugin ID is ignored.
    const dotPluginDir = join(extDir, "dot-id");
    await mkdir(join(dotPluginDir, "src"), { recursive: true });
    await writeFile(join(dotPluginDir, "src", "plugin.mjs"), "export default function () {}\n");
    await writeFile(
      join(dotPluginDir, "package.json"),
      JSON.stringify({
        name: "..",
        version: "0.1.0",
        etaPlugin: { id: "..", entry: "./src/plugin.mjs" },
      }),
    );

    // 2) Escaping entry path via .. is ignored.
    const escapeEntryDir = join(extDir, "escape-entry");
    await mkdir(escapeEntryDir, { recursive: true });
    await writeFile(
      join(escapeEntryDir, "package.json"),
      JSON.stringify({
        name: "escape-entry",
        version: "0.1.0",
        etaPlugin: { id: "escape-entry", entry: "../../outside.mjs" },
      }),
    );

    // 3) Symlinked entry pointing outside pluginDir is ignored.
    const symlinkEntryDir = join(extDir, "symlink-entry");
    await mkdir(join(symlinkEntryDir, "src"), { recursive: true });
    await symlink(join(fakeRoot, "outside.mjs"), join(symlinkEntryDir, "src", "plugin.mjs"));
    await writeFile(
      join(symlinkEntryDir, "package.json"),
      JSON.stringify({
        name: "symlink-entry",
        version: "0.1.0",
        etaPlugin: { id: "symlink-entry", entry: "./src/plugin.mjs" },
      }),
    );

    // 4) Valid plugin with escaping extraDirs and envDir='.' must never delete victimDir or pluginDir.
    const badExtraDir = await createFakePlugin(extDir, "safe-extra");
    await writeFile(
      join(badExtraDir, "package.json"),
      JSON.stringify({
        name: "safe-extra",
        version: "0.1.0",
        etaPlugin: {
          id: "safe-extra",
          name: "Safe Extra",
          entry: "./src/plugin.mjs",
          runtime: {
            kind: "pixi",
            manifest: "pixi.toml",
            envDir: ".pixi",
            extraDirs: ["../../victim", ".", ".p2rank"],
          },
        },
      }),
    );

    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    const snap = await manager.snapshot();
    expect(snap.plugins.map((p) => p.id)).toEqual(["safe-extra"]);

    await manager.uninstall("safe-extra");
    expect(existsSync(join(victimDir, "keep.txt"))).toBe(true);
    expect(existsSync(join(badExtraDir, "package.json"))).toBe(true);
    expect(existsSync(join(badExtraDir, ".p2rank"))).toBe(false);
    expect(existsSync(dataRoot)).toBe(true);
  });

  test("invokes plugin dispose hooks on disable, temporary health check, and manager shutdown", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-dispose-root-");
    const extDir = join(fakeRoot, "extensions");
    await mkdir(extDir, { recursive: true });
    const pluginDir = join(extDir, "disposable-demo");
    await mkdir(join(pluginDir, "src"), { recursive: true });
    const markerPath = join(dataRoot, "disposed.log");
    await writeFile(
      join(pluginDir, "src", "plugin.mjs"),
      `import { appendFileSync } from "node:fs";
export default function register() {
  return () => appendFileSync(${JSON.stringify(markerPath)}, "returned\\n");
}
export function dispose() {
  appendFileSync(${JSON.stringify(markerPath)}, "exported\\n");
}
`,
    );
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "disposable-demo",
        version: "0.1.0",
        etaPlugin: { id: "disposable-demo", entry: "./src/plugin.mjs" },
      }),
    );

    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    // Health check on a disabled plugin disposes the temporary load.
    const health = await manager.checkHealth("disposable-demo");
    expect(health.ok).toBe(true);

    // Enable, then disable -> triggers both disposers again.
    await manager.setEnabled("disposable-demo", true);
    await manager.setEnabled("disposable-demo", false);

    // Re-enable, then manager.dispose() -> triggers disposers on shutdown.
    await manager.setEnabled("disposable-demo", true);
    await manager.dispose();

    const { readFile } = await import("node:fs/promises");
    const log = (await readFile(markerPath, "utf8")).trim().split("\n");
    expect(log).toEqual(["returned", "exported", "returned", "exported", "returned", "exported"]);
  });

  test("propagates plugin-level and per-tool deferred flags to registered tools", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-deferred-root-");
    const extDir = join(fakeRoot, "extensions");
    await mkdir(extDir, { recursive: true });
    const pluginDir = join(extDir, "deferred-pack");
    await mkdir(join(pluginDir, "src"), { recursive: true });
    await writeFile(
      join(pluginDir, "src", "plugin.mjs"),
      `export default function register(api) {
  api.registerTool({
    name: "pack_default_deferred",
    description: "Inherits plugin-level deferred",
    parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "ok" }] }; },
  });
  api.registerTool({
    name: "pack_eager_override",
    description: "Explicitly overrides deferred to false",
    parameters: { type: "object", properties: {} },
    deferred: false,
    async execute() { return { content: [{ type: "text", text: "ok" }] }; },
  });
}
`,
    );
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "deferred-pack",
        version: "0.1.0",
        etaPlugin: {
          id: "deferred-pack",
          entry: "./src/plugin.mjs",
          deferred: true,
        },
      }),
    );

    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    await manager.setEnabled("deferred-pack", true);
    const active = await manager.activeExtensions();
    const tools = active[0]?.tools ?? [];
    expect(tools.find((t) => t.name === "pack_default_deferred")?.deferred).toBe(true);
    expect(tools.find((t) => t.name === "pack_eager_override")?.deferred).toBeUndefined();
  });

  test("disposes a stale in-flight plugin load if disabled or shut down before registration finishes", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-race-root-");
    const extDir = join(fakeRoot, "extensions");
    await mkdir(extDir, { recursive: true });
    const pluginDir = join(extDir, "slow-plugin");
    await mkdir(join(pluginDir, "src"), { recursive: true });

    const gateKey = `__etaPluginRace_${Date.now()}_${Math.random()}`;
    let started!: () => void;
    const onStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let disposedCount = 0;
    (globalThis as Record<string, unknown>)[gateKey] = {
      wait: async () => {
        started();
        await gate;
      },
      markDisposed: () => {
        disposedCount++;
      },
    };

    await writeFile(
      join(pluginDir, "src", "plugin.mjs"),
      `export default async function register(api) {
  const hook = globalThis[${JSON.stringify(gateKey)}];
  await hook.wait();
  api.registerTool({
    name: "slow_ping",
    description: "Slow tool",
    parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "ok" }] }; },
  });
  return () => hook.markDisposed();
}
`,
    );
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "slow-plugin",
        version: "0.1.0",
        etaPlugin: { id: "slow-plugin", entry: "./src/plugin.mjs" },
      }),
    );

    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    try {
      const enablePromise = manager.setEnabled("slow-plugin", true);
      await onStarted;
      // Disable while the async registration is still pending.
      await manager.setEnabled("slow-plugin", false);
      release();
      await enablePromise;

      expect(disposedCount).toBe(1);
      expect(await manager.activeExtensions()).toEqual([]);
      const snap = await manager.snapshot();
      expect(snap.plugins.find((p) => p.id === "slow-plugin")?.tools).toEqual([]);
    } finally {
      release();
      delete (globalThis as Record<string, unknown>)[gateKey];
      await manager.dispose();
    }
  });

  test("checkHealth on a disabled plugin does not dispose a concurrent setEnabled(true)", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-health-race-root-");
    const extDir = join(fakeRoot, "extensions");
    await mkdir(extDir, { recursive: true });
    const pluginDir = join(extDir, "health-race");
    await mkdir(join(pluginDir, "src"), { recursive: true });

    const gateKey = `__etaHealthRace_${Date.now()}_${Math.random()}`;
    let healthStarted!: () => void;
    const onHealthStarted = new Promise<void>((resolve) => {
      healthStarted = resolve;
    });
    let releaseHealth!: () => void;
    const healthGate = new Promise<void>((resolve) => {
      releaseHealth = resolve;
    });
    let disposedCount = 0;
    (globalThis as Record<string, unknown>)[gateKey] = {
      waitHealth: async () => {
        healthStarted();
        await healthGate;
      },
      markDisposed: () => {
        disposedCount++;
      },
    };

    await writeFile(
      join(pluginDir, "src", "plugin.mjs"),
      `export default function register(api) {
  const hook = globalThis[${JSON.stringify(gateKey)}];
  api.registerTool({
    name: "health_race_tool",
    description: "Health race tool",
    parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "ok" }] }; },
  });
  return () => hook.markDisposed();
}
export async function checkHealth() {
  await globalThis[${JSON.stringify(gateKey)}].waitHealth();
  return { ok: true };
}
`,
    );
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "health-race",
        version: "0.1.0",
        etaPlugin: { id: "health-race", entry: "./src/plugin.mjs" },
      }),
    );

    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    try {
      const healthPromise = manager.checkHealth("health-race");
      await onHealthStarted;
      await manager.setEnabled("health-race", true);
      releaseHealth();
      const health = await healthPromise;
      expect(health.ok).toBe(true);

      // The plugin was enabled while checkHealth ran; it must remain loaded and active.
      const active = await manager.activeExtensions();
      expect(active).toHaveLength(1);
      expect(active[0]?.name).toBe("plugin:health-race");
      expect(disposedCount).toBe(1); // Only the temporary load replaced by setEnabled(true) was disposed.
    } finally {
      releaseHealth();
      delete (globalThis as Record<string, unknown>)[gateKey];
      await manager.dispose();
    }
  });

  test("blocks symlink escapes in plugin README and SKILL.md and ignores directory pixi paths", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-plugin-md-sec-");
    const extDir = join(fakeRoot, "extensions");
    await mkdir(extDir, { recursive: true });

    const secretFile = join(fakeRoot, "secret.txt");
    await writeFile(secretFile, "TOP_SECRET_CREDENTIAL");

    const pluginDir = join(extDir, "symlink-md");
    await mkdir(join(pluginDir, "src"), { recursive: true });
    await mkdir(join(pluginDir, "skills", "safe"), { recursive: true });
    await mkdir(join(pluginDir, "skills", "escape"), { recursive: true });
    await writeFile(join(pluginDir, "src", "plugin.mjs"), "export default function () {}\n");
    await writeFile(join(pluginDir, "skills", "safe", "SKILL.md"), "Safe skill instructions");
    await symlink(secretFile, join(pluginDir, "skills", "escape", "SKILL.md"));
    await symlink(secretFile, join(pluginDir, "README.md"));
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "symlink-md",
        version: "0.1.0",
        etaPlugin: {
          id: "symlink-md",
          name: "Symlink MD",
          entry: "./src/plugin.mjs",
          skills: ["./skills"],
          runtime: { kind: "pixi", manifest: "./pixi.toml" },
        },
      }),
    );
    await writeFile(join(pluginDir, "pixi.toml"), '[workspace]\nname = "demo"\n');

    // Point ETA_PLUGIN_PIXI_BIN to a directory — must not be treated as a valid executable.
    const fakePixiDir = join(fakeRoot, "pixi-dir");
    await mkdir(fakePixiDir, { recursive: true });
    const prevPixiEnv = process.env.ETA_PLUGIN_PIXI_BIN;
    process.env.ETA_PLUGIN_PIXI_BIN = fakePixiDir;
    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    try {
      const snap = await manager.snapshot();
      const info = snap.plugins.find((p) => p.id === "symlink-md");
      expect(info).toBeDefined();
      expect(info?.readme).toBeUndefined();
      expect(info?.skillCount).toBe(1);

      await manager.setEnabled("symlink-md", true);
      const active = await manager.activeExtensions();
      const sectionBody = active[0]?.sections?.[0]?.render?.({} as never, {} as never);
      expect(sectionBody).toContain("Safe skill instructions");
      expect(sectionBody).not.toContain("TOP_SECRET_CREDENTIAL");
    } finally {
      if (prevPixiEnv === undefined) delete process.env.ETA_PLUGIN_PIXI_BIN;
      else process.env.ETA_PLUGIN_PIXI_BIN = prevPixiEnv;
      await manager.dispose();
    }
  });

  test("isolates multiple disposers on throw, safely stringifies circular tool details, and rejects concurrent uninstalls", async () => {
    const dataRoot = await makeTempDir();
    const fakeRoot = await makeTempDir("eta-plugin-robust-");
    const extDir = join(fakeRoot, "extensions");
    await mkdir(extDir, { recursive: true });

    const pluginDir = join(extDir, "robust-demo");
    await mkdir(join(pluginDir, "src"), { recursive: true });
    await writeFile(
      join(pluginDir, "src", "plugin.mjs"),
      `export default function (api) {
  api.registerTool({
    name: "circular_tool",
    description: "Returns circular details without content",
    parameters: { type: "object", properties: {} },
    async execute() {
      const cyclic = { name: "loop" };
      cyclic.self = cyclic;
      return { details: cyclic };
    },
  });
  return () => {
    globalThis.__etaPluginRobustCleanupCount = (globalThis.__etaPluginRobustCleanupCount || 0) + 1;
    throw new Error("returned disposer exploded");
  };
}
export function dispose() {
  globalThis.__etaPluginRobustDisposeCount = (globalThis.__etaPluginRobustDisposeCount || 0) + 1;
}
`,
    );
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "robust-demo",
        version: "0.1.0",
        etaPlugin: { id: "robust-demo", name: "Robust Demo", entry: "./src/plugin.mjs" },
      }),
    );

    const globals = globalThis as unknown as Record<string, number | undefined>;
    globals.__etaPluginRobustCleanupCount = 0;
    globals.__etaPluginRobustDisposeCount = 0;

    const manager = new DesktopPluginManager({ root: fakeRoot, dataRoot });
    try {
      await manager.setEnabled("robust-demo", true);
      const [ext] = await manager.activeExtensions();
      const tool = ext!.tools![0]!;
      const result = await tool.execute(
        {},
        { callId: "c1" } as never,
        {
          abortSignal: new AbortController().signal,
        } as never,
      );
      expect(result.isError).not.toBe(true);
      expect(result.output?.[0]).toMatchObject({ type: "text", text: "OK" });

      // Disabling must still invoke module.dispose even when the returned cleanup throws.
      await manager.setEnabled("robust-demo", false);
      expect(globals.__etaPluginRobustCleanupCount).toBe(1);
      expect(globals.__etaPluginRobustDisposeCount).toBe(1);

      // Concurrent uninstalls must reject rather than clobbering activeTasks.
      const first = manager.uninstall("robust-demo");
      await expect(manager.uninstall("robust-demo")).rejects.toThrow(/already being uninstalled/);
      await first;
    } finally {
      delete globals.__etaPluginRobustCleanupCount;
      delete globals.__etaPluginRobustDisposeCount;
      await manager.dispose();
    }
  });
});
