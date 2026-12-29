import { publishedPiAliases } from "../../scripts/published-pi-aliases.ts";
import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

const packAliases = {
  // Core and Agent use workspace source; published Chord has no source files.
  ...Object.fromEntries(
    globSync("packages/core/src/**/*.ts", {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
    })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => !path.endsWith(".test.ts"))
      .map((path) => [
        `@eta/core/${path.replace("packages/core/src/", "").replace(/\.ts$/, "")}$`,
        fileURLToPath(new URL(`../../${path}`, import.meta.url)),
      ]),
  ),
  ...Object.fromEntries(
    globSync("packages/compute/src/**/*.ts", {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
    })
      .map((path) => path.replaceAll("\\", "/"))
      .map((path) => [
        `@eta/compute/${path.replace("packages/compute/src/", "").replace(/\.ts$/, "")}$`,
        fileURLToPath(new URL(`../../${path}`, import.meta.url)),
      ]),
  ),
  "@eta/compute$": fileURLToPath(new URL("../../packages/compute/src/index.ts", import.meta.url)),
  ...Object.fromEntries(
    globSync("packages/harness/src/**/*.ts", {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
    })
      .map((path) => path.replaceAll("\\", "/"))
      .map((path) => [
        `@eta/harness/${path.replace("packages/harness/src/", "").replace(/\.ts$/, "")}$`,
        fileURLToPath(new URL(`../../${path}`, import.meta.url)),
      ]),
  ),
  "@eta/harness$": fileURLToPath(new URL("../../packages/harness/src/index.ts", import.meta.url)),
  ...Object.fromEntries(
    globSync("packages/ssh/src/**/*.ts", {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
    })
      .map((path) => path.replaceAll("\\", "/"))
      .map((path) => [
        `@eta/ssh/${path.replace("packages/ssh/src/", "").replace(/\.ts$/, "")}$`,
        fileURLToPath(new URL(`../../${path}`, import.meta.url)),
      ]),
  ),
  "@eta/ssh$": fileURLToPath(new URL("../../packages/ssh/src/index.ts", import.meta.url)),
  ...Object.fromEntries(
    globSync("packages/browser-use/src/**/*.ts", {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
    })
      .map((path) => path.replaceAll("\\", "/"))
      .map((path) => [
        `@eta/browser-use/${path.replace("packages/browser-use/src/", "").replace(/\.ts$/, "")}$`,
        fileURLToPath(new URL(`../../${path}`, import.meta.url)),
      ]),
  ),
  ...Object.fromEntries(
    globSync("packages/computer-use/src/**/*.ts", {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
    })
      .map((path) => path.replaceAll("\\", "/"))
      .map((path) => [
        `@eta/computer-use/${path.replace("packages/computer-use/src/", "").replace(/\.ts$/, "")}$`,
        fileURLToPath(new URL(`../../${path}`, import.meta.url)),
      ]),
  ),
  "@eta/computer-use$": fileURLToPath(
    new URL("../../packages/computer-use/src/index.ts", import.meta.url),
  ),
  "@eta/core$": fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
  "@eta/agent$": fileURLToPath(new URL("../../packages/agent/src/index.ts", import.meta.url)),
  "@eta/agent/codemode$": fileURLToPath(
    new URL("../../packages/agent/src/codemode/index.ts", import.meta.url),
  ),
  "@eta/agent/env$": fileURLToPath(
    new URL("../../packages/agent/src/env/index.ts", import.meta.url),
  ),
  "@eta/agent/env/node$": fileURLToPath(
    new URL("../../packages/agent/src/env/node.ts", import.meta.url),
  ),
  "@eta/agent/tool-search$": fileURLToPath(
    new URL("../../packages/agent/src/tool-search/index.ts", import.meta.url),
  ),
  "@eta/agent/tools$": fileURLToPath(
    new URL("../../packages/agent/src/tools/index.ts", import.meta.url),
  ),
  "@eta/agent/storage/jsonl/node$": fileURLToPath(
    new URL("../../packages/agent/src/storage/jsonl/node.ts", import.meta.url),
  ),
};

/** Fails the build, rather than opening a blank window, when a sandboxed preload needs a local file. */
const selfContainedPreload = {
  name: "eta:self-contained-preload",
  generateBundle(_options: unknown, bundle: Record<string, object>) {
    for (const output of Object.values(bundle)) {
      if (!("imports" in output) || !("dynamicImports" in output)) continue;
      const local = [output.imports, output.dynamicImports]
        .flat()
        .filter((id) => id !== "electron");
      if (local.length > 0)
        throw new Error(`Sandboxed preloads can only require electron, not ${local.join(", ")}`);
    }
  },
};

export default defineConfig({
  resolve: {
    conditions: [],
    alias: [
      {
        find: /^@eta\/core$/,
        replacement: fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
      },
      {
        find: /^@eta\/core\/(.+)$/,
        replacement: `${fileURLToPath(new URL("../../packages/core/src/", import.meta.url))}$1.ts`,
      },
      {
        find: /^@eta\/browser-use\/(.+)$/,
        replacement: `${fileURLToPath(new URL("../../packages/browser-use/src/", import.meta.url))}$1.ts`,
      },
      {
        find: /^@eta\/compute$/,
        replacement: fileURLToPath(new URL("../../packages/compute/src/index.ts", import.meta.url)),
      },
      {
        find: /^@eta\/compute\/(.+)$/,
        replacement: `${fileURLToPath(new URL("../../packages/compute/src/", import.meta.url))}$1.ts`,
      },
      {
        find: /^@eta\/harness$/,
        replacement: fileURLToPath(new URL("../../packages/harness/src/index.ts", import.meta.url)),
      },
      {
        find: /^@eta\/harness\/(.+)$/,
        replacement: `${fileURLToPath(new URL("../../packages/harness/src/", import.meta.url))}$1.ts`,
      },
      {
        find: /^@eta\/ssh$/,
        replacement: fileURLToPath(new URL("../../packages/ssh/src/index.ts", import.meta.url)),
      },
      {
        find: /^@eta\/ssh\/(.+)$/,
        replacement: `${fileURLToPath(new URL("../../packages/ssh/src/", import.meta.url))}$1.ts`,
      },
      ...Object.entries({
        ...publishedPiAliases,
        "@": fileURLToPath(new URL("./renderer/src", import.meta.url)),
        // Published Chord advertises source paths but ships only dist; DOM integration tests transform host services too.
        "@earendil-works/chord/context": fileURLToPath(
          new URL("./node_modules/@earendil-works/chord/dist/context/index.js", import.meta.url),
        ),
        "@earendil-works/chord/delta": fileURLToPath(
          new URL("./node_modules/@earendil-works/chord/dist/delta/index.js", import.meta.url),
        ),
        "@earendil-works/chord/json": fileURLToPath(
          new URL("./node_modules/@earendil-works/chord/dist/json.js", import.meta.url),
        ),
        "@earendil-works/chord/watch": fileURLToPath(
          new URL("./node_modules/@earendil-works/chord/dist/watch.js", import.meta.url),
        ),
        "@earendil-works/chord/output": fileURLToPath(
          new URL("./node_modules/@earendil-works/chord/dist/output.js", import.meta.url),
        ),
        "@earendil-works/chord": fileURLToPath(
          new URL("./node_modules/@earendil-works/chord/dist/index.js", import.meta.url),
        ),
        ...Object.fromEntries(
          ["portable", "source", "declarations", "index"].map((entry) => [
            `@earendil-works/pi-codemode${entry === "index" ? "" : `/${entry}`}`,
            fileURLToPath(
              new URL(
                `../../packages/core/node_modules/@earendil-works/pi-codemode/dist/${entry}.js`,
                import.meta.url,
              ),
            ),
          ]),
        ),
      }).map(([find, replacement]) => ({ find, replacement })),
    ],
  },
  ssr: {
    resolve: { conditions: [] },
    noExternal: [
      "@eta/agent",
      "@eta/core",
      "@eta/browser-use",
      "@eta/compute",
      "@eta/computer-use",
      "@eta/harness",
      "@eta/ssh",
      /^@earendil-works\/chord/,
    ],
  },
  test: { environment: "node", include: ["src/**/*.test.ts", "renderer/src/**/*.test.ts"] },
  pack: [
    {
      inputOptions: { resolve: { alias: packAliases } },
      entry: {
        main: "src/main.ts",
        "computer-overlay-host": "src/main/computer/overlay-host.ts",
        "sandbox-worker": "../../packages/core/src/platform/sandbox/worker.ts",
        "codemode-worker": "../../packages/core/src/service/runtime/codemode-worker.ts",
      },
      format: "cjs",
      outDir: "dist/electron",
      dts: false,
      outExtensions: () => ({ js: ".cjs" }),
      deps: {
        // The Electron main entry is CJS, while Agent and pi-ai expose ESM-only exports.
        alwaysBundle: [
          "ws",
          "yaml",
          "@cf-wasm/photon/**",
          "effect",
          "effect/**",
          "@earendil-works/pi-ai",
          "@earendil-works/pi-ai/**",
          "@earendil-works/pi-codemode",
          "@earendil-works/pi-codemode/**",
          "quickjs-wasi",
          "quickjs-wasi/**",
          "@eta/agent",
          "@eta/agent/**",
          "@eta/core",
          "@eta/core/**",
          "@eta/compute",
          "@eta/compute/**",
          "@eta/browser-use",
          "@eta/browser-use/**",
          "@eta/computer-use",
          "@eta/computer-use/**",
          "@eta/harness",
          "@eta/harness/**",
          "@eta/ssh",
          "@eta/ssh/**",
          "@earendil-works/chord",
          "@earendil-works/chord/**",
          "electron-updater",
          "electron-updater/**",
          "i18next",
          "unpdf",
          "unpdf/**",
        ],
        neverBundle: ["electron"],
      },
    },
    // Sandboxed Electron preload scripts cannot require relative local chunks; pack each preload
    // in its own bundle so shared modules (such as ipc-snapshot-delta) stay inlined.
    {
      inputOptions: { resolve: { alias: packAliases } },
      entry: { preload: "src/preload.ts" },
      format: "cjs",
      outDir: "dist/electron",
      clean: false,
      dts: false,
      outExtensions: () => ({ js: ".cjs" }),
      deps: { neverBundle: ["electron"] },
      plugins: [selfContainedPreload],
    },
    {
      inputOptions: { resolve: { alias: packAliases } },
      entry: { "computer-overlay-preload": "src/main/computer/overlay-preload.ts" },
      format: "cjs",
      outDir: "dist/electron",
      clean: false,
      dts: false,
      outExtensions: () => ({ js: ".cjs" }),
      deps: { neverBundle: ["electron"] },
      plugins: [selfContainedPreload],
    },
  ],
});
