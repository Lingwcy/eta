import { LocalizedError } from "../../shared/i18n/messages.ts";
import type { AppUpdater } from "electron-updater";
import type { UpdateState } from "../../bridge.ts";

export const releaseUrl = "https://github.com/Lingwcy/eta/releases/latest";
const startupDelay = 10_000;
const checkInterval = 4 * 60 * 60 * 1000;

type Backend = Pick<
  AppUpdater,
  "autoDownload" | "autoInstallOnAppQuit" | "on" | "checkForUpdates" | "quitAndInstall"
>;

/**
 * Owns the single update lifecycle for the app. `backend` is electron-updater's `autoUpdater`;
 * pass `undefined` for unpackaged builds, which have no app-update.yml to read.
 */
export function createUpdater(options: {
  backend: Backend | undefined;
  autoCheck: boolean;
  broadcast: (state: UpdateState) => void;
}) {
  const { backend, broadcast } = options;
  let state: UpdateState = backend ? { status: "idle" } : { status: "unsupported" };
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let intervalTimer: ReturnType<typeof setInterval> | undefined;
  let scheduled = false;
  let disposed = false;
  let inFlightCheck: Promise<UpdateState> | undefined;
  const set = (next: UpdateState) => {
    if (disposed) return;
    state = next;
    broadcast(next);
  };
  // A finished download stays ready to install; later background checks must not hide it.
  const settled = () => state.status === "downloaded";

  if (backend) {
    backend.autoDownload = true;
    backend.autoInstallOnAppQuit = true;
    backend.on("checking-for-update", () => {
      if (!disposed && !settled()) set({ status: "checking" });
    });
    backend.on("update-not-available", () => {
      if (!disposed && !settled()) set({ status: "not-available" });
    });
    backend.on("update-available", (info) => {
      if (!disposed && !settled()) set({ status: "available", version: info.version });
    });
    backend.on("download-progress", (progress) => {
      if (disposed || settled()) return;
      const percent = Number.isFinite(progress.percent)
        ? Math.max(0, Math.min(100, Math.floor(progress.percent)))
        : 0;
      // Progress fires many times per second; repaint only when the visible number changes.
      if (state.status === "downloading" && state.percent === percent) return;
      const version = "version" in state ? state.version : "";
      set({ status: "downloading", version, percent });
    });
    backend.on("update-downloaded", (info) => {
      if (!disposed) set({ status: "downloaded", version: info.version });
    });
    backend.on("error", (error) => {
      if (!disposed && !settled()) set({ status: "error", message: describe(error), releaseUrl });
    });
  }

  const busy = () =>
    state.status === "checking" || state.status === "available" || state.status === "downloading";
  const check = async () => {
    if (disposed || !backend || busy() || settled()) return state;
    if (inFlightCheck) return inFlightCheck;
    // Failures also arrive through the "error" event, which owns the visible state.
    inFlightCheck = backend
      .checkForUpdates()
      .catch(() => undefined)
      .then(() => state)
      .finally(() => {
        inFlightCheck = undefined;
      });
    return inFlightCheck;
  };
  const schedule = (enabled: boolean) => {
    const nextEnabled = !disposed && enabled;
    // Unrelated settings saves call this too; keep the running cadence when nothing changed.
    if (nextEnabled === scheduled) return;
    scheduled = nextEnabled;
    clearTimeout(startupTimer);
    clearInterval(intervalTimer);
    startupTimer = intervalTimer = undefined;
    if (!nextEnabled) return;
    startupTimer = setTimeout(() => void check(), startupDelay);
    intervalTimer = setInterval(() => void check(), checkInterval);
  };
  schedule(Boolean(backend) && options.autoCheck);

  return {
    state: () => state,
    check,
    install() {
      if (disposed || !backend || state.status !== "downloaded")
        throw new LocalizedError("errors:updater.thereIsNoUpdateToInstall");
      backend.quitAndInstall();
    },
    setAutoCheck: (enabled: boolean) => schedule(Boolean(backend) && enabled),
    dispose: () => {
      disposed = true;
      schedule(false);
    },
  };
}
export type Updater = ReturnType<typeof createUpdater>;

function describe(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  // electron-updater appends HTTP headers and stack-like detail after the first line.
  return `检查更新失败：${message.split("\n")[0]}`;
}
