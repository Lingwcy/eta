import { resolve } from "node:path";
import { buildNative } from "../../../packages/computer-use/scripts/build-native.mjs";

const args = process.argv.slice(2);
const dev = args.includes("--dev");
const output = args.find((arg) => !arg.startsWith("--"));
if (!output) throw new Error("Usage: node scripts/build-computer.mjs <output-dir> [--dev]");
const resolvedOutput = resolve(output);
await buildNative(resolve(resolvedOutput, "computer-native"), {
  hostOnly: dev,
  cacheDir: resolve(resolvedOutput, "../.native-cache/computer"),
});
