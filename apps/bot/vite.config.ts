import { publishedPiAliases } from "../../scripts/published-pi-aliases.ts";
import { fileURLToPath } from "node:url";
import { globSync } from "node:fs";
import { defineConfig } from "vite-plus";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const workspaceAliases = Object.fromEntries(
  ["core", "agent", "browser-use", "compute", "computer-use", "harness", "ssh"].flatMap((name) =>
    globSync(`packages/${name}/src/**/*.ts`, { cwd: repository })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => !path.endsWith(".test.ts"))
      .map((path) => [
        `@eta/${name}/${path.replace(`packages/${name}/src/`, "").replace(/\.ts$/, "")}$`,
        fileURLToPath(new URL(`../../${path}`, import.meta.url)),
      ]),
  ),
);

export default defineConfig({
  resolve: { conditions: [], alias: publishedPiAliases },
  ssr: {
    resolve: { conditions: [] },
    noExternal: [
      "@eta/core",
      "@eta/agent",
      "@eta/browser-use",
      "@eta/compute",
      "@eta/harness",
      "@eta/ssh",
      /^@earendil-works\/chord/,
    ],
  },
  test: { environment: "node", include: ["src/**/*.test.ts", "extensions/**/*.test.ts"] },
  pack:
    process.env.ETA_SCHEDULE_VERIFIER === "1"
      ? {
          entry: "scripts/verify-schedules.mjs",
          outDir: "node_modules/.cache/eta-schedule-verifier",
          format: "esm",
          outExtensions: () => ({ js: ".mjs" }),
          dts: false,
          deps: {
            alwaysBundle: [
              "@earendil-works/pi-ai",
              "@earendil-works/pi-ai/**",
              "typebox",
              "typebox/**",
            ],
          },
        }
      : {
          entry: {
            main: "src/main.ts",
            runtime: "src/runtime.ts",
            "sandbox-worker": "../../packages/core/src/platform/sandbox/worker.ts",
            "codemode-worker": "../../packages/core/src/service/runtime/codemode-worker.ts",
          },
          format: "esm",
          outExtensions: () => ({ js: ".mjs" }),
          dts: false,
          inputOptions: {
            resolve: {
              alias: {
                ...workspaceAliases,
                "@eta/core$": fileURLToPath(
                  new URL("../../packages/core/src/index.ts", import.meta.url),
                ),
                "@eta/compute$": fileURLToPath(
                  new URL("../../packages/compute/src/index.ts", import.meta.url),
                ),
                "@eta/harness$": fileURLToPath(
                  new URL("../../packages/harness/src/index.ts", import.meta.url),
                ),
                "@eta/ssh$": fileURLToPath(
                  new URL("../../packages/ssh/src/index.ts", import.meta.url),
                ),
                "@eta/agent$": fileURLToPath(
                  new URL("../../packages/agent/src/index.ts", import.meta.url),
                ),
                "@eta/agent/codemode$": fileURLToPath(
                  new URL("../../packages/agent/src/codemode/index.ts", import.meta.url),
                ),
                "@eta/agent/env$": fileURLToPath(
                  new URL("../../packages/agent/src/env/index.ts", import.meta.url),
                ),
                "@eta/agent/tools$": fileURLToPath(
                  new URL("../../packages/agent/src/tools/index.ts", import.meta.url),
                ),
                "@eta/agent/storage/jsonl/node$": fileURLToPath(
                  new URL("../../packages/agent/src/storage/jsonl/node.ts", import.meta.url),
                ),
              },
            },
          },
          deps: {
            neverBundle: ["zlib-sync"],
            alwaysBundle: [
              "@eta/core",
              "@eta/core/**",
              "@eta/agent",
              "@eta/agent/**",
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
              "effect",
              "effect/**",
              "@earendil-works/pi-ai",
              "@earendil-works/pi-ai/**",
              "@earendil-works/pi-codemode",
              "@earendil-works/pi-codemode/**",
              "quickjs-wasi",
              "quickjs-wasi/**",
              "@earendil-works/chord",
              "@earendil-works/chord/**",
              "@cf-wasm/photon/**",
              "hono",
              "hono/**",
              "@hono/node-server",
              "yaml",
              "discord.js",
              "discord.js/**",
            ],
          },
        },
});
