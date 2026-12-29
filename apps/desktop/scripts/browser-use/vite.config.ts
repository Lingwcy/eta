import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";
import desktop from "../../vite.config.ts";

const { pack } = desktop as { pack: { inputOptions: object; deps: object }[] };

export default defineConfig({
  pack: {
    ...pack[0]!,
    entry: { main: fileURLToPath(new URL("./main.ts", import.meta.url)) },
    outDir: process.env.ETA_VERIFY_OUTPUT!,
    format: "cjs",
    dts: false,
    outExtensions: () => ({ js: ".cjs" }),
  },
});
