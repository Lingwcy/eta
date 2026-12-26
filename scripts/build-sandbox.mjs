import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

async function statIfExists(path) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

if (process.platform !== "win32") {
  const args = process.argv.slice(2);
  const dev = args.includes("--dev");
  const targetArg = args.find((arg) => !arg.startsWith("--"));
  if (!targetArg) throw new Error("Usage: node scripts/build-sandbox.mjs <output-dir> [--dev]");
  const output = resolve(targetArg);
  await mkdir(output, { recursive: true });
  const mac = process.platform === "darwin";
  const source = fileURLToPath(
    new URL(
      `../packages/core/src/platform/sandbox/${mac ? "mac-cleanup" : "linux-launcher"}.c`,
      import.meta.url,
    ),
  );
  const binaryName = mac ? "sandbox-cleanup" : "sandbox-launcher";
  const binaryPath = resolve(output, binaryName);
  const archFlags = mac
    ? dev
      ? ["-arch", process.arch === "x64" ? "x86_64" : "arm64"]
      : ["-arch", "arm64", "-arch", "x86_64"]
    : [];
  const compiler = mac ? "/usr/bin/clang" : "cc";
  const compileArgs = [
    ...archFlags,
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    source,
    "-o",
    binaryPath,
  ];

  const key = createHash("sha256")
    .update("v1\0")
    .update(process.platform)
    .update("\0")
    .update(compiler)
    .update("\0")
    .update(archFlags.join(" "))
    .update("\0")
    .update(await readFile(source))
    .digest("hex");

  const cacheDir = resolve(output, "../.native-cache/sandbox");
  const stampPath = join(
    cacheDir,
    `stamp-${createHash("sha256").update(binaryPath).digest("hex").slice(0, 12)}.json`,
  );
  const cachedBinary = join(cacheDir, `${key}-${binaryName}`);

  let upToDate = false;
  try {
    const stamp = JSON.parse(await readFile(stampPath, "utf8"));
    const existing = await statIfExists(binaryPath);
    if (
      stamp.key === key &&
      existing &&
      existing.size === stamp.size &&
      existing.mtimeMs === stamp.mtimeMs
    ) {
      upToDate = true;
    }
  } catch {
    // No valid stamp yet.
  }

  if (!upToDate) {
    if (await statIfExists(cachedBinary)) {
      await copyFile(cachedBinary, binaryPath);
      await chmod(binaryPath, 0o755);
    } else {
      const result = spawnSync(compiler, compileArgs, { stdio: "inherit" });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error("Native sandbox helper compilation failed");
      await mkdir(cacheDir, { recursive: true });
      const tempCache = `${cachedBinary}.tmp-${process.pid}-${Date.now()}`;
      try {
        await copyFile(binaryPath, tempCache);
        await rename(tempCache, cachedBinary);
      } catch (error) {
        await rm(tempCache, { force: true });
        throw error;
      }
    }
    const info = await stat(binaryPath);
    await mkdir(cacheDir, { recursive: true });
    await writeFile(stampPath, JSON.stringify({ key, size: info.size, mtimeMs: info.mtimeMs }));
  }
}
