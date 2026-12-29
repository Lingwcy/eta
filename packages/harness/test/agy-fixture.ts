import { chmod, copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";

export async function agyFixture(cwd: string, scenario = "normal") {
  const bin = join(cwd, scenario);
  await copyFile(new URL("./fixtures/agy.cjs", import.meta.url), bin);
  await chmod(bin, 0o755);
  return {
    bin,
    trace: async () => {
      const data = await readFile(join(cwd, "trace"), "utf8");
      return data
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}
