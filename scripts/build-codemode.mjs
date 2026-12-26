import { copyFile, mkdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(new URL("../packages/core/package.json", import.meta.url));
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
const source = require.resolve("quickjs-wasi/quickjs.wasm");
const destination = resolve(output, "quickjs.wasm");
const [srcStat, dstStat] = await Promise.all([stat(source), stat(destination).catch(() => null)]);
if (!dstStat || dstStat.size !== srcStat.size || dstStat.mtimeMs < srcStat.mtimeMs) {
  await copyFile(source, destination);
}
