import { LocalizedError } from "../../shared/i18n/messages.ts";
import type { AppUpdater } from "electron-updater";
import type { UpdateState } from "../../bridge.ts";

export const releaseUrl = "https://github.com/Lingwcy/eta/releases/latest";
const startupDelay = 10_000;
const checkInterval = 4 * 60 * 60 * 1000;

type Backend = Pick<
  AppUpdater,
  "autoDownload" | "autoInstallOnAppQuit" | "on" | "checkForUpdates" | "quitAndInstall"
> &
  Partial<Pick<AppUpdater, "off">>;

/**
 * Owns the single update lifecycle for the app. `backend` is electron-updater's `autoUpdater`;
 * pass `undefined` for unpackaged builds, which have no app-update.yml to read.
 */
export function createUpdater(options: {
  backend: Backend | undefined;
  autoCheck: boolean;
  broadcast: (state: UpdateState) => void;
  onBeforeInstall?: () => void;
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

  let detachListeners: (() => void) | undefined;

  if (backend) {
    backend.autoDownload = true;
    backend.autoInstallOnAppQuit = true;
    const onChecking = () => {
      if (!disposed && !settled()) set({ status: "checking" });
    };
    const onNotAvailable = () => {
      if (!disposed && !settled()) set({ status: "not-available" });
    };
    const onAvailable = (info: { version: string }) => {
      if (!disposed && !settled()) set({ status: "available", version: info.version });
    };
    const onProgress = (progress: { percent: number }) => {
      if (disposed || settled()) return;
      const percent = Number.isFinite(progress.percent)
        ? Math.max(0, Math.min(100, Math.floor(progress.percent)))
        : 0;
      // Progress fires many times per second; repaint only when the visible number changes.
      if (state.status === "downloading" && state.percent === percent) return;
      const version = "version" in state ? state.version : "";
      set({ status: "downloading", version, percent });
    };
    const onDownloaded = (info: { version: string }) => {
      if (!disposed) set({ status: "downloaded", version: info.version });
    };
    const onError = (error: unknown) => {
      if (!disposed && !settled()) set({ status: "error", message: describe(error), releaseUrl });
    };

    backend.on("checking-for-update", onChecking);
    backend.on("update-not-available", onNotAvailable);
    backend.on("update-available", onAvailable);
    backend.on("download-progress", onProgress);
    backend.on("update-downloaded", onDownloaded);
    backend.on("error", onError);
    detachListeners = () => {
      backend.off?.("checking-for-update", onChecking);
      backend.off?.("update-not-available", onNotAvailable);
      backend.off?.("update-available", onAvailable);
      backend.off?.("download-progress", onProgress);
      backend.off?.("update-downloaded", onDownloaded);
      // Keep the guarded "error" listener attached so late in-flight updater errors during
      // shutdown never become unhandled EventEmitter exceptions.
    };
  }

  const busy = () =>
    state.status === "checking" || state.status === "available" || state.status === "downloading";
  const check = async () => {
    if (disposed || !backend || busy() || settled()) return state;
    if (inFlightCheck) return inFlightCheck;
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(backend.checkForUpdates());
    } catch (error) {
      pending = Promise.reject(error);
    }
    // Failures usually arrive via the "error" event; recover here if checkForUpdates rejects without emitting one.
    inFlightCheck = pending
      .catch((error) => {
        if (!disposed && !settled() && state.status !== "error") {
          set({ status: "error", message: describe(error), releaseUrl });
        }
        return undefined;
      })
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
      options.onBeforeInstall?.();
      backend.quitAndInstall();
    },
    setAutoCheck: (enabled: boolean) => schedule(Boolean(backend) && enabled),
    dispose: () => {
      disposed = true;
      schedule(false);
      detachListeners?.();
      detachListeners = undefined;
    },
  };
}
export type Updater = ReturnType<typeof createUpdater>;

function describe(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  // electron-updater appends HTTP headers and stack-like detail after the first line.
  return `检查更新失败：${message.split("\n")[0]}`;
}
