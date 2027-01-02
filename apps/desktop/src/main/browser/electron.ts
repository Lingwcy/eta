import { session, WebContentsView } from "electron";
import type { BrowserWindow, DownloadItem, WebContents } from "electron";
import { BrowserError } from "@eta/browser-use/protocol";
import type { BrowserDownload, BrowserScreen } from "@eta/browser-use/protocol";
import { Schema } from "effect";
import { desktopShortcut } from "../../browser/protocol.ts";
import type {
  BrowserBounds,
  BrowserCommand,
  BrowserEvent,
  BrowserState,
} from "../../browser/protocol.ts";
import { BrowserManager } from "./manager.ts";
import { fitScreen } from "./screen.ts";
import { debugPage } from "./debugger.ts";
import { CoreError } from "@eta/core/service/errors";

const Id = Schema.NonEmptyString;
const CommandSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literals(["create", "navigate"]), id: Id, url: Id }),
  Schema.Struct({
    type: Schema.Literals([
      "back",
      "forward",
      "reload",
      "stop",
      "close",
      "capture",
      "hide",
      "interrupt",
    ]),
    id: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("show"),
    id: Id,
    bounds: Schema.Struct({
      x: Schema.Int,
      y: Schema.Int,
      width: Schema.Int.check(Schema.isGreaterThan(0)),
      height: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  }),
]);

export function decodeBrowserCommand(raw: unknown): BrowserCommand {
  try {
    return Schema.decodeUnknownSync(CommandSchema, { onExcessProperty: "error" })(raw);
  } catch {
    throw new CoreError({ code: "InvalidInput", message: "浏览器请求参数无效" });
  }
}

function parseWebUrl(value: string): string | undefined {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  } catch {
    // Malformed or non-web URLs are rejected.
  }
  return undefined;
}

/** A page that changed its size is not drawn while its window is minimized or hidden. */
const CAPTURE_TIMEOUT_MS = 3000;

function within<T>(capture: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new BrowserError(
            "unavailable",
            "页面没有绘制出来，Eta 窗口可能已最小化或隐藏。请让用户打开窗口后重试，或改用文本观察",
          ),
        ),
      CAPTURE_TIMEOUT_MS,
    );
  });
  return Promise.race([capture, late]).finally(() => clearTimeout(timer));
}

/** Guest pages never receive Eta's preload, credentials, or agent bridge. */
export function createWindowBrowser(window: BrowserWindow) {
  // Guests have no permission prompt; sandboxing does not deny web API permissions.
  const guestSession = session.fromPartition("persist:eta-browser");
  guestSession.setPermissionCheckHandler(() => false);
  guestSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  guestSession.setDevicePermissionHandler(() => false);
  const emit = (event: BrowserEvent) => {
    if (!window.webContents.isDestroyed()) window.webContents.send("browser:event", event);
  };
  const manager = new BrowserManager((id, changed) => {
    const view = new WebContentsView({
      webPreferences: {
        session: guestSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const contents = view.webContents;
    window.contentView.addChildView(view);
    // A page that was never shown would otherwise lay out in a 0×0 viewport.
    let area: BrowserBounds = { x: 0, y: 0, width: 1280, height: 800 };
    let device: { screen: BrowserScreen; scale: number; rescaled(scale: number): void } | undefined;
    const place = () => {
      const fitted = device && fitScreen(area, device.screen);
      view.setBounds(fitted?.bounds ?? area);
      view.setBorderRadius(fitted?.radius ?? 0);
      if (!device || !fitted || fitted.scale === device.scale) return;
      device.scale = fitted.scale;
      device.rescaled(fitted.scale);
    };
    place();
    const popups = new Set<(url: string) => void>();
    const downloads = new Set<(download: BrowserDownload) => string | undefined>();
    const onDownload = (_event: unknown, item: DownloadItem, source: WebContents) => {
      if (source !== contents) return;
      const download: BrowserDownload = {
        name: item.getFilename(),
        finished: new Promise((resolve) =>
          item.once("done", (_done, state) =>
            resolve({ completed: state === "completed", bytes: item.getReceivedBytes() }),
          ),
        ),
      };
      for (const listener of downloads) {
        const path = listener(download);
        if (path) return item.setSavePath(path);
      }
    };
    const cleanupDownload = () => {
      guestSession.off("will-download", onDownload);
      contents.off("destroyed", cleanupDownload);
    };
    guestSession.on("will-download", onDownload);
    contents.once("destroyed", cleanupDownload);
    let agentKeys = 0;
    let url = "";
    let title = "";
    let favicon: string | undefined;
    let loading = false;
    let error: string | undefined;
    /** The device's place relative to the panel, for the window to draw its edge. */
    const screen = () => {
      if (!device) return {};
      const { bounds, radius } = fitScreen(area, device.screen);
      return { screen: { ...bounds, x: bounds.x - area.x, y: bounds.y - area.y, radius } };
    };
    const state = (): BrowserState => ({
      ...screen(),
      id,
      url,
      title,
      favicon,
      loading,
      error,
      canGoBack: !contents.isDestroyed() && contents.navigationHistory.canGoBack(),
      canGoForward: !contents.isDestroyed() && contents.navigationHistory.canGoForward(),
    });
    const navigate = (value: string) => {
      // The blank document an agent connects to before loading is not a place the user visited.
      if (value === "about:blank") return;
      url = value;
      error = undefined;
      changed();
    };
    contents.on("did-start-loading", () => {
      loading = true;
      changed();
    });
    contents.on("did-stop-loading", () => {
      loading = false;
      changed();
    });
    contents.on("did-navigate", (_event, value) => navigate(value));
    contents.on("did-navigate-in-page", (_event, value, isMainFrame) => {
      if (isMainFrame) navigate(value);
    });
    contents.on("page-title-updated", (_event, value) => {
      title = value;
      changed();
    });
    contents.on("page-favicon-updated", (_event, values) => {
      favicon = values.map(parseWebUrl).find((value): value is string => value !== undefined);
      changed();
    });
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      loading = false;
      error = "网页暂时无法打开，请检查网址或重试";
      changed();
    });
    contents.on("render-process-gone", () => {
      loading = false;
      error = "网页已停止响应，请刷新重试";
      changed();
    });
    contents.on("will-navigate", (event, value) => {
      if (!parseWebUrl(value)) event.preventDefault();
    });
    contents.on("will-redirect", (event, value) => {
      if (!parseWebUrl(value)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url: value }) => {
      const target = parseWebUrl(value);
      if (target && popups.size) for (const listener of popups) listener(target);
      else if (target) emit({ type: "open", url: target });
      return { action: "deny" };
    });
    contents.on("before-input-event", (event, input) => {
      // An agent's keys belong to the page; they must not close the user's tabs.
      if (input.type !== "keyDown" || agentKeys) return;
      const action = desktopShortcut({ ...input, mac: process.platform === "darwin" });
      if (action) {
        event.preventDefault();
        if (!window.webContents.isDestroyed()) window.webContents.focus();
        emit({ type: "shortcut", action });
      }
    });
    return {
      state,
      load: async (value) => {
        if (contents.isDestroyed()) throw new BrowserError("target_closed", "标签页已关闭");
        url = value;
        title = new URL(value).hostname;
        favicon = undefined;
        error = undefined;
        loading = true;
        changed();
        await contents.loadURL(value);
      },
      back: () => {
        if (!contents.isDestroyed()) contents.navigationHistory.goBack();
      },
      forward: () => {
        if (!contents.isDestroyed()) contents.navigationHistory.goForward();
      },
      reload: () => {
        if (contents.isDestroyed()) return;
        error = undefined;
        contents.reload();
      },
      stop: () => {
        if (!contents.isDestroyed()) contents.stop();
      },
      bounds: (bounds) => {
        if (window.isDestroyed()) return;
        const frame = window.getContentBounds();
        const x = Math.max(0, Math.min(bounds.x, frame.width - 1));
        const y = Math.max(0, Math.min(bounds.y, frame.height - 1));
        area = {
          x,
          y,
          width: Math.max(1, Math.min(bounds.width, frame.width - x)),
          height: Math.max(1, Math.min(bounds.height, frame.height - y)),
        };
        place();
        if (device) changed();
      },
      visible: (visible) => view.setVisible(visible),
      capture: async () => {
        if (contents.isDestroyed()) return;
        const image = await contents.capturePage(undefined, { stayHidden: true });
        if (image.isEmpty()) return;
        return image.resize({ width: 960 }).toDataURL();
      },
      debug: () => debugPage(contents, (active) => (agentKeys += active ? 1 : -1)),
      captureFrame: async () => {
        if (contents.isDestroyed()) throw new BrowserError("target_closed", "标签页已关闭");
        const image = await within(contents.capturePage(undefined, { stayHidden: true }));
        if (image.isEmpty()) throw new Error("the page has not painted yet");
        return ({ width, quality, crop }) => {
          const size = image.getSize();
          const part = crop
            ? (() => {
                const x = Math.max(0, Math.min(Math.round(crop.x * size.width), size.width - 1));
                const y = Math.max(0, Math.min(Math.round(crop.y * size.height), size.height - 1));
                const rectWidth = Math.max(
                  1,
                  Math.min(Math.round(crop.width * size.width), size.width - x),
                );
                const rectHeight = Math.max(
                  1,
                  Math.min(Math.round(crop.height * size.height), size.height - y),
                );
                return image.crop({ x, y, width: rectWidth, height: rectHeight });
              })()
            : image;
          return part.resize({ width, quality: "best" }).toJPEG(quality).toString("base64");
        };
      },
      processId: () => contents.getOSProcessId(),
      present: (screen, rescaled) => {
        if (contents.isDestroyed()) return 1;
        const { scale } = screen ? fitScreen(area, screen) : { scale: 1 };
        device = screen && { screen, scale, rescaled };
        place();
        changed();
        return scale;
      },
      interceptDownloads: (listener) => {
        downloads.add(listener);
        return () => downloads.delete(listener);
      },
      placement: () => {
        const bounds = view.getBounds();
        if (window.isDestroyed()) return { bounds, focused: false };
        const { x, y } = window.getContentBounds();
        return {
          bounds: { ...bounds, x: x + bounds.x, y: y + bounds.y },
          focused: window.isFocused(),
        };
      },
      interceptPopups: (listener) => {
        popups.add(listener);
        return () => popups.delete(listener);
      },
      close: () => {
        cleanupDownload();
        if (!window.isDestroyed()) window.contentView.removeChildView(view);
        if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      },
    };
  }, emit);
  return manager;
}
