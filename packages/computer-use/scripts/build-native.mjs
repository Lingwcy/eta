import { createHash } from "node:crypto";
import { globSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CACHE_SCHEMA_VERSION = "v1";
const MAX_CACHED_KEYS = 4;

async function statIfExists(path) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

function readSwiftVersion() {
  try {
    return execFileSync("xcrun", ["swiftc", "--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "unknown";
  }
}

async function computeFingerprint({ sources, noticesPath, architectures, optimize }) {
  const hash = createHash("sha256");
  hash.update(CACHE_SCHEMA_VERSION);
  hash.update("\0");
  hash.update(architectures.join(","));
  hash.update("\0");
  hash.update(optimize ? "-O" : "-Onone");
  hash.update("\0");
  hash.update(readSwiftVersion());
  hash.update("\0");
  hash.update("THIRD_PARTY_NOTICES.txt\0");
  hash.update(await readFile(noticesPath));
  for (const file of sources) {
    hash.update("\0");
    hash.update(file);
    hash.update("\0");
    hash.update(await readFile(file));
  }
  return hash.digest("hex");
}

async function writeTargetStamp(stampPath, key, binaryPath, noticesPath) {
  const [binaryStat, noticesStat] = await Promise.all([stat(binaryPath), stat(noticesPath)]);
  await writeFile(
    stampPath,
    JSON.stringify({
      key,
      binarySize: binaryStat.size,
      binaryMtimeMs: binaryStat.mtimeMs,
      noticesSize: noticesStat.size,
      noticesMtimeMs: noticesStat.mtimeMs,
    }),
  );
}

async function isTargetFresh(stampPath, key, binaryPath, noticesPath) {
  try {
    const stamp = JSON.parse(await readFile(stampPath, "utf8"));
    if (stamp.key !== key) return false;
    const [binaryStat, noticesStat] = await Promise.all([
      statIfExists(binaryPath),
      statIfExists(noticesPath),
    ]);
    if (!binaryStat || !noticesStat) return false;
    return (
      binaryStat.size === stamp.binarySize &&
      binaryStat.mtimeMs === stamp.binaryMtimeMs &&
      noticesStat.size === stamp.noticesSize &&
      noticesStat.mtimeMs === stamp.noticesMtimeMs
    );
  } catch {
    return false;
  }
}

async function pruneCache(cacheDir, keepKey) {
  try {
    const entries = await readdir(cacheDir, { withFileTypes: true });
    const dirs = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === keepKey || entry.name.startsWith("tmp-")) continue;
      const fullPath = join(cacheDir, entry.name);
      const info = await statIfExists(fullPath);
      if (info) dirs.push({ fullPath, mtimeMs: info.mtimeMs });
    }
    dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of dirs.slice(MAX_CACHED_KEYS - 1)) {
      await rm(stale.fullPath, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cache pruning.
  }
}

/**
 * Compile the macOS computer-use native helper.
 * Release/CI builds default to universal (arm64 + x86_64) with -O; dev mode can build host-only -Onone.
 */
export async function buildNative(directory, options = {}) {
  if (process.platform !== "darwin") return;
  const hostOnly = Boolean(options.hostOnly);
  const optimize = options.optimize ?? !hostOnly;
  const architectures =
    options.architectures ??
    (hostOnly ? [process.arch === "x64" ? "x86_64" : "arm64"] : ["arm64", "x86_64"]);
  const cacheDir = options.cacheDir ? resolve(options.cacheDir) : undefined;

  const root = resolve(directory);
  const binaryPath = join(root, "eta-accessibility");
  const noticesDest = join(root, "THIRD_PARTY_NOTICES.txt");
  const noticesSrc = fileURLToPath(new URL("../native/THIRD_PARTY_NOTICES.txt", import.meta.url));
  const sourceRoot = fileURLToPath(new URL("../native/", import.meta.url));
  const sources = globSync("*.swift", { cwd: sourceRoot })
    .sort()
    .map((name) => join(sourceRoot, name));

  const key = cacheDir
    ? await computeFingerprint({ sources, noticesPath: noticesSrc, architectures, optimize })
    : undefined;
  const stampPath = cacheDir
    ? join(cacheDir, `stamp-${createHash("sha256").update(root).digest("hex").slice(0, 12)}.json`)
    : undefined;

  if (cacheDir && key && stampPath) {
    if (await isTargetFresh(stampPath, key, binaryPath, noticesDest)) return;
    const cachedBinary = join(cacheDir, key, "eta-accessibility");
    const cachedNotices = join(cacheDir, key, "THIRD_PARTY_NOTICES.txt");
    if ((await statIfExists(cachedBinary)) && (await statIfExists(cachedNotices))) {
      await rm(root, { recursive: true, force: true });
      await mkdir(root, { recursive: true });
      await copyFile(cachedBinary, binaryPath);
      await chmod(binaryPath, 0o755);
      await copyFile(cachedNotices, noticesDest);
      await writeTargetStamp(stampPath, key, binaryPath, noticesDest);
      return;
    }
  }

  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  await copyFile(noticesSrc, noticesDest);

  const optFlag = optimize ? "-O" : "-Onone";
  if (architectures.length === 1) {
    const [arch] = architectures;
    execFileSync(
      "xcrun",
      [
        "swiftc",
        ...sources,
        optFlag,
        "-target",
        `${arch}-apple-macos13.0`,
        "-framework",
        "AppKit",
        "-framework",
        "ApplicationServices",
        "-framework",
        "ScreenCaptureKit",
        "-o",
        binaryPath,
      ],
      { stdio: "inherit" },
    );
  } else {
    for (const arch of architectures) {
      execFileSync(
        "xcrun",
        [
          "swiftc",
          ...sources,
          optFlag,
          "-target",
          `${arch}-apple-macos13.0`,
          "-framework",
          "AppKit",
          "-framework",
          "ApplicationServices",
          "-framework",
          "ScreenCaptureKit",
          "-o",
          join(root, `accessibility-${arch}`),
        ],
        { stdio: "inherit" },
      );
    }
    execFileSync("lipo", [
      "-create",
      ...architectures.map((arch) => join(root, `accessibility-${arch}`)),
      "-output",
      binaryPath,
    ]);
    for (const arch of architectures) await rm(join(root, `accessibility-${arch}`));
  }

  if (cacheDir && key && stampPath) {
    const cachedDir = join(cacheDir, key);
    const tempDir = join(cacheDir, `tmp-${process.pid}-${Date.now()}`);
    await mkdir(tempDir, { recursive: true });
    try {
      await copyFile(binaryPath, join(tempDir, "eta-accessibility"));
      await copyFile(noticesDest, join(tempDir, "THIRD_PARTY_NOTICES.txt"));
      await rm(cachedDir, { recursive: true, force: true });
      await rename(tempDir, cachedDir);
    } catch (error) {
      await rm(tempDir, { recursive: true, force: true });
      throw error;
    }
    await writeTargetStamp(stampPath, key, binaryPath, noticesDest);
    await pruneCache(cacheDir, key);
  }
}
