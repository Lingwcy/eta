import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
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
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

const CACHE_SCHEMA_VERSION = "v3";
const PTY_PACKAGE_JSON = `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`;

async function statIfExists(filePath) {
  try {
    return await stat(filePath);
  } catch {
    return null;
  }
}

async function collectJsFiles(rootDir, currentDir = rootDir) {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectJsFiles(rootDir, fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
      files.push(relative(rootDir, fullPath).replaceAll("\\", "/"));
    }
  }
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files;
}

/**
 * Patches staged node-pty sources to:
 * 1. Prevent `.replace('app.asar', 'app.asar.unpacked')` from duplicating `.unpacked`.
 * 2. Dispose the Windows ConPTY conout worker thread when `useConptyDll: true` exits or is killed
 *    without emitting further output, avoiding leaked worker threads and hanging process exits.
 */
function patchStagedLibSource(relPath, content) {
  if (relPath === "unixTerminal.js") {
    return content
      .replace(
        "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');",
        "helperPath = helperPath.replace(/app\\.asar(?=[/\\\\])/, 'app.asar.unpacked');",
      )
      .replace(
        "helperPath = helperPath.replace('node_modules.asar', 'node_modules.asar.unpacked');",
        "helperPath = helperPath.replace(/node_modules\\.asar(?=[/\\\\])/, 'node_modules.asar.unpacked');",
      );
  }
  if (relPath === "windowsConoutConnection.js") {
    return content.replace(
      "var scriptPath = __dirname.replace('node_modules.asar', 'node_modules.asar.unpacked');",
      "var scriptPath = __dirname.replace(/app\\.asar(?=[/\\\\])/, 'app.asar.unpacked').replace(/node_modules\\.asar(?=[/\\\\])/, 'node_modules.asar.unpacked');",
    );
  }
  if (relPath === "windowsPtyAgent.js") {
    const killPattern =
      /(\/\/ Close the input write handle to signal the end of session\.\r?\n(\s*)this\._inSocket\.destroy\(\);\r?\n)\2(this\._ptyNative\.kill\(this\._pty, this\._useConptyDll\);)(\r?\n\2this\._outSocket\.on\('data', function \(\) \{\r?\n\s*_this\._conoutSocketWorker\.dispose\(\);\r?\n\2\}\);)/;
    if (!killPattern.test(content)) {
      throw new Error("Unable to patch node-pty windowsPtyAgent.js kill() conout worker cleanup");
    }
    let patched = content.replace(killPattern, "$1$2this._conoutSocketWorker.dispose();$4\n$2$3");
    const exitPattern =
      /(if \(!this\._useConptyDll\) \{\r?\n(\s*)this\._flushDataAndCleanUp\(\);\r?\n\2this\._outSocket\.on\('data', function \(\) \{ return _this\._flushDataAndCleanUp\(\); \}\);\r?\n(\s*)\})/;
    if (!exitPattern.test(patched)) {
      throw new Error(
        "Unable to patch node-pty windowsPtyAgent.js _$onProcessExit() conout worker cleanup",
      );
    }
    patched = patched.replace(
      exitPattern,
      "$1\n$3else {\n$2this._inSocket.destroy();\n$2this._conoutSocketWorker.dispose();\n$2this._outSocket.on('data', function () { return _this._conoutSocketWorker.dispose(); });\n$3}",
    );
    return patched;
  }
  return content;
}

function runLipo(inputs, output) {
  const result = spawnSync("lipo", ["-create", ...inputs, "-output", output], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`lipo failed (status ${result.status ?? "unknown"}) while creating ${output}`);
  }
}

const args = process.argv.slice(2);
const dev = args.includes("--dev");
const targetArg = args.find((arg) => !arg.startsWith("--"));
if (!targetArg) {
  throw new Error("Usage: node scripts/build-pty.mjs <output-dir> [--dev]");
}

const outDir = resolve(targetArg);
const ptyOutDir = join(outDir, "pty");
const libOutDir = join(ptyOutDir, "lib");
const releaseOutDir = join(ptyOutDir, "build", "Release");
const cacheDir = resolve(outDir, "../.native-cache/pty");

const require = createRequire(import.meta.url);
const ptyPkgJsonPath = require.resolve("node-pty/package.json");
const ptyPkgDir = dirname(ptyPkgJsonPath);
const ptyPkg = JSON.parse(await readFile(ptyPkgJsonPath, "utf8"));
const ptyLibDir = join(ptyPkgDir, "lib");
const ptyPrebuildsDir = join(ptyPkgDir, "prebuilds");

const libFiles = await collectJsFiles(ptyLibDir);
if (libFiles.length === 0) {
  throw new Error(`No JS files found in node-pty lib directory: ${ptyLibDir}`);
}

const platform = process.platform;
const arch = process.arch;

/** @type {Array<{ src: string; destRel: string; executable?: boolean }>} */
const copySpecs = [];
/** @type {Array<{ inputs: string[]; destRel: string; executable?: boolean }>} */
const lipoSpecs = [];
const nativeInputFiles = [];

if (platform === "darwin") {
  if (dev) {
    const dir = join(ptyPrebuildsDir, `darwin-${arch}`);
    const ptyNode = join(dir, "pty.node");
    const spawnHelper = join(dir, "spawn-helper");
    copySpecs.push(
      { src: ptyNode, destRel: "build/Release/pty.node" },
      { src: spawnHelper, destRel: "build/Release/spawn-helper", executable: true },
    );
    nativeInputFiles.push(ptyNode, spawnHelper);
  } else {
    const arm64Dir = join(ptyPrebuildsDir, "darwin-arm64");
    const x64Dir = join(ptyPrebuildsDir, "darwin-x64");
    const ptyArm64 = join(arm64Dir, "pty.node");
    const ptyX64 = join(x64Dir, "pty.node");
    const helperArm64 = join(arm64Dir, "spawn-helper");
    const helperX64 = join(x64Dir, "spawn-helper");
    lipoSpecs.push(
      { inputs: [ptyArm64, ptyX64], destRel: "build/Release/pty.node" },
      { inputs: [helperArm64, helperX64], destRel: "build/Release/spawn-helper", executable: true },
    );
    nativeInputFiles.push(ptyArm64, ptyX64, helperArm64, helperX64);
  }
} else if (platform === "linux") {
  const dir = join(ptyPrebuildsDir, `linux-${arch}`);
  const ptyNode = join(dir, "pty.node");
  copySpecs.push({ src: ptyNode, destRel: "build/Release/pty.node" });
  nativeInputFiles.push(ptyNode);
  const spawnHelper = join(dir, "spawn-helper");
  if (existsSync(spawnHelper)) {
    copySpecs.push({ src: spawnHelper, destRel: "build/Release/spawn-helper", executable: true });
    nativeInputFiles.push(spawnHelper);
  }
} else if (platform === "win32") {
  const dir = join(ptyPrebuildsDir, `win32-${arch}`);
  const conptyNode = join(dir, "conpty.node");
  const consoleListNode = join(dir, "conpty_console_list.node");
  const conptyDll = join(dir, "conpty", "conpty.dll");
  const openConsoleExe = join(dir, "conpty", "OpenConsole.exe");
  // Explicitly stage only runtime binaries and skip *.pdb debug symbol files.
  copySpecs.push(
    { src: conptyNode, destRel: "build/Release/conpty.node" },
    { src: consoleListNode, destRel: "build/Release/conpty_console_list.node" },
    { src: conptyDll, destRel: "build/Release/conpty/conpty.dll" },
    { src: openConsoleExe, destRel: "build/Release/conpty/OpenConsole.exe" },
  );
  nativeInputFiles.push(conptyNode, consoleListNode, conptyDll, openConsoleExe);
} else {
  throw new Error(`Unsupported platform for node-pty staging: ${platform}-${arch}`);
}

for (const inputPath of nativeInputFiles) {
  if (!existsSync(inputPath)) {
    throw new Error(`Missing node-pty prebuild artifact: ${inputPath}`);
  }
}

const hash = createHash("sha256");
hash.update(`${CACHE_SCHEMA_VERSION}\0${platform}\0${dev ? `dev-${arch}` : "release"}\0`);
hash.update(`${ptyPkg.version ?? "unknown"}\0`);
for (const relPath of libFiles) {
  hash.update(`lib:${relPath}\0`);
  hash.update(await readFile(join(ptyLibDir, relPath)));
  hash.update("\0");
}
for (const inputPath of nativeInputFiles) {
  hash.update(`bin:${relative(ptyPkgDir, inputPath).replaceAll("\\", "/")}\0`);
  hash.update(await readFile(inputPath));
  hash.update("\0");
}
const key = hash.digest("hex");

const expectedRelPaths = [
  "package.json",
  ...libFiles.map((relPath) => `lib/${relPath}`),
  ...copySpecs.map((spec) => spec.destRel),
  ...lipoSpecs.map((spec) => spec.destRel),
];

const stampPath = join(
  cacheDir,
  `stamp-${createHash("sha256").update(ptyOutDir).digest("hex").slice(0, 12)}.json`,
);

let upToDate = false;
try {
  const stamp = JSON.parse(await readFile(stampPath, "utf8"));
  if (
    stamp.key === key &&
    Array.isArray(stamp.files) &&
    stamp.files.length === expectedRelPaths.length
  ) {
    let allMatch = true;
    for (const fileStamp of stamp.files) {
      const existing = await statIfExists(join(ptyOutDir, fileStamp.relPath));
      if (!existing || existing.size !== fileStamp.size || existing.mtimeMs !== fileStamp.mtimeMs) {
        allMatch = false;
        break;
      }
    }
    upToDate = allMatch;
  }
} catch {
  // No valid stamp yet.
}

if (!upToDate) {
  await rm(ptyOutDir, { recursive: true, force: true });
  await mkdir(libOutDir, { recursive: true });
  await mkdir(releaseOutDir, { recursive: true });
  // Ensure staged node-pty .js files always load as CommonJS even under an ESM parent package.json.
  await writeFile(join(ptyOutDir, "package.json"), PTY_PACKAGE_JSON, "utf8");

  for (const relPath of libFiles) {
    const srcPath = join(ptyLibDir, relPath);
    const destPath = join(libOutDir, relPath);
    await mkdir(dirname(destPath), { recursive: true });
    if (
      relPath === "unixTerminal.js" ||
      relPath === "windowsConoutConnection.js" ||
      relPath === "windowsPtyAgent.js"
    ) {
      const source = await readFile(srcPath, "utf8");
      await writeFile(destPath, patchStagedLibSource(relPath, source), "utf8");
    } else {
      await copyFile(srcPath, destPath);
    }
  }

  for (const spec of copySpecs) {
    const destPath = join(ptyOutDir, spec.destRel);
    await mkdir(dirname(destPath), { recursive: true });
    await copyFile(spec.src, destPath);
    if (spec.executable && platform !== "win32") {
      await chmod(destPath, 0o755);
    }
  }

  if (lipoSpecs.length > 0) {
    const cachedReleaseDir = join(cacheDir, key);
    const cacheReady = (
      await Promise.all(lipoSpecs.map((spec) => statIfExists(join(cachedReleaseDir, spec.destRel))))
    ).every(Boolean);

    if (cacheReady) {
      for (const spec of lipoSpecs) {
        const destPath = join(ptyOutDir, spec.destRel);
        await mkdir(dirname(destPath), { recursive: true });
        await copyFile(join(cachedReleaseDir, spec.destRel), destPath);
        if (spec.executable && platform !== "win32") {
          await chmod(destPath, 0o755);
        }
      }
    } else {
      for (const spec of lipoSpecs) {
        const destPath = join(ptyOutDir, spec.destRel);
        await mkdir(dirname(destPath), { recursive: true });
        runLipo(spec.inputs, destPath);
        if (spec.executable && platform !== "win32") {
          await chmod(destPath, 0o755);
        }
      }

      await mkdir(cacheDir, { recursive: true });
      const tempCacheDir = join(cacheDir, `tmp-${process.pid}-${Date.now()}`);
      try {
        for (const spec of lipoSpecs) {
          const tempDest = join(tempCacheDir, spec.destRel);
          await mkdir(dirname(tempDest), { recursive: true });
          await copyFile(join(ptyOutDir, spec.destRel), tempDest);
        }
        await rm(cachedReleaseDir, { recursive: true, force: true });
        await rename(tempCacheDir, cachedReleaseDir);
      } catch (error) {
        await rm(tempCacheDir, { recursive: true, force: true });
        throw error;
      }
    }
  }

  const stampedFiles = await Promise.all(
    expectedRelPaths.map(async (relPath) => {
      const info = await stat(join(ptyOutDir, relPath));
      return { relPath, size: info.size, mtimeMs: info.mtimeMs };
    }),
  );
  await mkdir(cacheDir, { recursive: true });
  await writeFile(stampPath, JSON.stringify({ key, files: stampedFiles }));
}
