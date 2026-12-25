import { publishedPiAliases } from "../../scripts/published-pi-aliases.ts";
import { globSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

export default defineConfig({
  resolve: {
    conditions: [],
    alias: [
      {
        find: /^@eta\/ssh$/,
        replacement: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
      },
      {
        find: /^@eta\/ssh\/(.+)$/,
        replacement: `${fileURLToPath(new URL("./src/", import.meta.url))}$1.ts`,
      },
      ...Object.entries(publishedPiAliases).map(([find, replacement]) => ({ find, replacement })),
    ],
  },
  ssr: {
    resolve: { conditions: [] },
    noExternal: ["@eta/agent", /^@earendil-works\/chord/],
  },
  test: { environment: "node", include: ["test/**/*.test.ts"] },
  pack: {
    entry: Object.fromEntries(
      globSync("src/**/*.ts")
        .filter((path) => !path.endsWith(".test.ts"))
        .map((path) => [relative("src", path).replaceAll("\\", "/").replace(/\.ts$/, ""), path]),
    ),
    format: "esm",
    outExtensions: () => ({ js: ".mjs" }),
    dts: { generator: "tsgo", tsconfig: "./tsconfig.build.json" },
  },
});
