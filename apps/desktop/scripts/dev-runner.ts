import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const desktop = resolve(root, "apps/desktop");
const renderer = resolve(desktop, "renderer");
const environment = { ...process.env };
const children: ChildProcess[] = [];
let stopping = false;

const ETA_BANNER_LINES = [
  "      ▄▄████▄     ▄▄█████▄",
  "   ▄▄▀▀ ████▀  ▄▄█▀▀▀█████",
  "   ▀   ████▀ ▄█▀     ████",
  "      ▄████▄█▀      ████▀",
  "     ▄█████▀       ▄████",
  "     ████▀        ▄████",
  "    ████▀         ████",
  "   ████▀         ████▀",
  "   ███▀         ████▀",
  "               ▄████",
  "               ████",
  "              █████",
  "              █████",
] as const;

const ETA_BANNER_GRADIENT: readonly [number, number, number][] = [
  [255, 255, 255],
  [255, 245, 245],
  [255, 232, 232],
  [254, 212, 212],
  [253, 186, 186],
  [252, 155, 155],
  [250, 124, 124],
  [247, 96, 96],
  [244, 74, 74],
  [239, 58, 58],
  [232, 46, 46],
  [224, 38, 38],
  [214, 32, 32],
];

const ETA_AUTHOR = "lingwcy";
const ETA_REPO = "https://github.com/Lingwcy/eta";

async function readDesktopVersion() {
  try {
    const manifest = JSON.parse(await readFile(resolve(desktop, "package.json"), "utf8")) as {
      version?: string;
    };
    return manifest.version ?? "dev";
  } catch {
    return "dev";
  }
}

async function printDevBanner() {
  const version = await readDesktopVersion();
  const useColor =
    process.env.NO_COLOR === undefined &&
    process.env.TERM !== "dumb" &&
    (Boolean(process.stdout.isTTY) ||
      (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0"));
  const reset = "\x1b[0m";
  const red = "\x1b[1;38;2;239;68;68m";
  const redBadge = "\x1b[1;48;2;220;38;38;38;2;255;255;255m";
  const white = "\x1b[1;38;2;255;255;255m";
  const softWhite = "\x1b[38;2;245;245;245m";

  const art = ETA_BANNER_LINES.map((line, index) => {
    if (!useColor) return `  ${line}`;
    const [r, g, b] = ETA_BANNER_GRADIENT[index] ?? [239, 68, 68];
    return `  \x1b[38;2;${r};${g};${b}m${line}${reset}`;
  }).join("\n");

  const meta = useColor
    ? [
        `  ${redBadge} ETA ${reset} ${white}v${version}${reset}`,
        `  ${red}Author${reset}  ${white}${ETA_AUTHOR}${reset}`,
        `  ${red}GitHub${reset}  ${softWhite}${ETA_REPO}${reset}`,
      ].join("\n")
    : [`  ETA v${version}`, `  Author  ${ETA_AUTHOR}`, `  GitHub  ${ETA_REPO}`].join("\n");

  process.stdout.write(`\n${art}\n\n${meta}\n\n`);
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  const running = children.filter((child) => child.exitCode === null && child.signalCode === null);
  const kill = (child: ChildProcess, signal: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill(signal);
      else if (child.pid !== undefined) process.kill(-child.pid, signal);
    } catch {
      /* The process may already have exited. */
    }
  };
  for (const child of running) kill(child, "SIGTERM");
  const force = setTimeout(() => {
    for (const child of running) kill(child, "SIGKILL");
  }, 5000);
  void Promise.all(
    running.map((child) => new Promise<void>((resolve) => child.once("close", () => resolve()))),
  ).finally(() => clearTimeout(force));
}

function start(command: string, args: readonly string[], cwd: string, env = environment) {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: "inherit",
    detached: process.platform !== "win32",
  });
  children.push(child);
  child.once("error", (error) => {
    console.error(error.message);
    stop(1);
  });
  child.once("exit", (code) => {
    if (!stopping) stop(code ?? 1);
  });
  return child;
}

function runStep(command: string, args: readonly string[], cwd: string, env = environment) {
  return new Promise<void>((resolveStep, rejectStep) => {
    if (stopping) {
      rejectStep(new Error("开发启动已取消"));
      return;
    }
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: "inherit",
      detached: process.platform !== "win32",
    });
    children.push(child);
    const cleanup = () => {
      const index = children.indexOf(child);
      if (index >= 0) children.splice(index, 1);
    };
    child.once("error", (error) => {
      cleanup();
      rejectStep(error);
    });
    child.once("exit", (code, signal) => {
      cleanup();
      if (code === 0) resolveStep();
      else
        rejectStep(
          new Error(
            `${command} ${args.join(" ")} 退出失败 (${signal ? `signal ${signal}` : `code ${code}`})`,
          ),
        );
    });
  });
}

async function buildElectronDev() {
  if (process.env.ETA_SKIP_ELECTRON_BUILD === "1") return;
  await runStep("vp", ["pack"], desktop);
  await Promise.all([
    runStep(
      process.execPath,
      ["../../scripts/build-sandbox.mjs", "dist/electron", "--dev"],
      desktop,
    ),
    runStep(process.execPath, ["../../scripts/build-codemode.mjs", "dist/electron"], desktop),
    runStep(process.execPath, ["scripts/build-computer.mjs", "dist/electron", "--dev"], desktop),
    runStep(process.execPath, ["scripts/build-pty.mjs", "dist/electron", "--dev"], desktop),
  ]);
}

async function waitFor(url: string, server: ChildProcess) {
  for (let attempt = 0; attempt < 150 && !stopping; attempt++) {
    if (server.exitCode !== null || server.signalCode !== null)
      throw new Error(`Vite 开发服务器提前退出：${url}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(500) });
      await response.arrayBuffer();
      if (response.ok && server.exitCode === null && server.signalCode === null) return;
    } catch {
      /* Wait for Vite to bind its development port. */
    }
    await delay(100);
  }
  throw new Error(`页面未就绪：${url}`);
}

async function findAvailablePort() {
  const requested = process.env.ETA_WEB_PORT ? Number(process.env.ETA_WEB_PORT) : undefined;
  if (
    requested !== undefined &&
    (!Number.isInteger(requested) || requested < 1 || requested > 65535)
  )
    throw new Error("ETA_WEB_PORT 必须是 1 到 65535 之间的端口号");

  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new Error(`ETA_WEB_PORT ${requested} 已被占用`, { cause: error })
          : error,
      );
    });
    reservation.listen(requested ?? 0, "127.0.0.1", resolve);
  });
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("无法分配 Vite 端口");
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stop();
  });

try {
  const port = await findAvailablePort();
  const url = `http://127.0.0.1:${port}`;
  const vite = start("vp", ["dev"], renderer, { ...environment, ETA_WEB_PORT: String(port) });
  // Run Electron main/native dev build alongside Vite dev server startup.
  await Promise.all([waitFor(url, vite), buildElectronDev()]);
  if (!stopping) {
    await printDevBanner();
    start(process.execPath, ["scripts/start.mjs"], desktop, {
      ...environment,
      ETA_WEB_URL: url,
    });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  stop(1);
}
