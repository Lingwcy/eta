import { windowThemeColors, type AppearanceSnapshot } from "../appearance.ts";
import { LocalizedError } from "../shared/i18n/messages.ts";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, shell } from "electron";
import { t, errorMessage } from "./i18n.ts";
import type { WebContents } from "electron";
import { createWindowBrowser } from "./browser/electron.ts";
import { createBrowserHost } from "./browser/agent.ts";
import type { BrowserManager } from "./browser/manager.ts";

export function applicationIconPath() {
  return resolve(
    app.getAppPath(),
    process.env.ETA_WEB_URL ? "renderer/public/eta-icon.png" : "dist/ui/eta-icon.png",
  );
}

export function createDesktopWindows(
  onDestroyed: (contentsId: number) => void,
  closing: () => boolean,
  appearance: () => AppearanceSnapshot,
  onWindowReset?: (contentsId: number) => void,
  onWindowFocus?: (contentsId: number) => void,
) {
  let window: BrowserWindow | undefined;
  const browsers = new Map<number, BrowserManager>();
  /**
   * 打开窗口，不传会话线程ID打开默认窗口传入打开会话窗口
   * @param threadId 可选，会话线程ID
   * @returns
   */
  function openWindow(threadId?: string) {
    if (!threadId && window && !window.isDestroyed()) {
      window.show();
      window.focus();
      return;
    }
    // 生产环境web url
    const rendererPath = resolve(app.getAppPath(), "dist/ui/index.html");
    // 开发环境web url scripts/dev-runner.ts 先把 Vite dev server 跑起来，再把地址传进 ETA_WEB_URL
    const devUrl = process.env.ETA_WEB_URL;
    // 选择确定的渲染路径 打包后用 pathToFileURL 转成 file:// URL
    const renderTarget = devUrl ?? pathToFileURL(rendererPath).href;
    const initialAppearance = appearance();
    const colors = windowThemeColors[initialAppearance.resolved];
    // 窗口配置
    const currentWindow = new BrowserWindow({
      width: 1100,
      height: 800,
      minWidth: 640,
      minHeight: 480,
      title: "Eta",
      icon: applicationIconPath(),
      backgroundColor: colors.background,
      // Keep native window buttons in the renderer's 42px tab bar, without a second title bar.
      ...(process.platform === "darwin"
        ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 13 } }
        : process.platform === "win32"
          ? {
              titleBarStyle: "hidden" as const,
              titleBarOverlay: {
                color: colors.background,
                symbolColor: colors.foreground,
                height: 42,
              },
              // Keep the native menu accessible via Alt, but out of the normal layout.
              autoHideMenuBar: true,
            }
          : {}),
      //能力边界 必须经过 dist/electron/preload.cjs 用 contextBridge 暴露的 window.eta
      webPreferences: {
        preload: resolve(app.getAppPath(), "dist/electron/preload.cjs"),
        additionalArguments: [
          "--eta-appearance=" +
            initialAppearance.preference +
            ":" +
            initialAppearance.resolved +
            ":" +
            initialAppearance.revision,
        ],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    // 只有第一次调用会写入
    window ??= currentWindow;
    // browsers 账本是 webContents.id → BrowserManager，
    // 也就是每个窗口独立一套内嵌浏览器页签（manager.ts 里的 pages Map）
    // 这里只是登记管理器对象本身，真正的 WebContentsView 是等渲染进程发 browser:command {type:"create"} 时才惰性建的。
    const contentsId = currentWindow.webContents.id;
    browsers.set(contentsId, createWindowBrowser(currentWindow));

    currentWindow.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url);
        if (
          parsed.protocol === "https:" ||
          parsed.protocol === "http:" ||
          parsed.protocol === "mailto:"
        ) {
          void shell.openExternal(parsed.href).catch((error: unknown) => {
            dialog.showErrorBox(t("native:window.openLinkFailed"), errorMessage(error));
          });
        }
      } catch {
        // Malformed popup URLs must be denied safely without throwing from the handler.
      }
      return { action: "deny" };
    });
    currentWindow.webContents.on("will-navigate", (event, url) => {
      let allowed = false;
      try {
        const destination = new URL(url);
        const renderer = new URL(renderTarget);
        // A matching pathname on a remote URL is not the trusted preload-bearing document.
        // Query and hash may change for thread windows without changing that document.
        allowed = devUrl
          ? destination.origin === renderer.origin
          : destination.protocol === renderer.protocol &&
            destination.host === renderer.host &&
            destination.pathname === renderer.pathname;
      } catch {
        // Malformed navigation targets are untrusted too.
      }
      if (!allowed) event.preventDefault();
    });
    // 监听退出一个窗口时执行 ObservationService.subscribe 退订事件流，并清理该窗口的交互终端
    currentWindow.webContents.on("destroyed", () => {
      onDestroyed(contentsId);
      onWindowReset?.(contentsId);
    });
    // Without its preload the page has no bridge and stays blank, so report the cause.
    currentWindow.webContents.on("preload-error", (_event, path, error) => {
      console.error(`Eta preload failed: ${path}`, error);
      dialog.showErrorBox(t("native:window.loadFailed"), errorMessage(error));
    });
    currentWindow.webContents.on("render-process-gone", () => {
      browsers.get(contentsId)?.reset();
      onWindowReset?.(contentsId);
    });
    currentWindow.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        browsers.get(contentsId)?.reset();
        onWindowReset?.(contentsId);
      }
    });
    currentWindow.on("focus", () => {
      onWindowFocus?.(contentsId);
    });
    currentWindow.on("closed", () => {
      browsers.get(contentsId)?.dispose();
      browsers.delete(contentsId);
      if (window === currentWindow)
        window = BrowserWindow.getAllWindows().find(
          (value) =>
            value !== currentWindow && !value.isDestroyed() && browsers.has(value.webContents.id),
        );
    });
    const url = new URL(renderTarget);
    if (threadId) url.searchParams.set("thread", threadId);
    const loaded = currentWindow.loadURL(url.href);
    void loaded.catch((error: unknown) => {
      dialog.showErrorBox(t("native:window.loadFailed"), errorMessage(error));
      currentWindow.close();
    });
  }

  const browserFor = (sender: WebContents) => {
    const current = BrowserWindow.fromWebContents(sender);
    if (closing() || !current || current.isDestroyed())
      throw new LocalizedError("errors:windows.theBrowserWindowIsUnavailable");
    let browser = browsers.get(sender.id);
    if (!browser) {
      browser = createWindowBrowser(current);
      browsers.set(sender.id, browser);
    }
    return browser;
  };
  const dispose = () => {
    for (const browser of browsers.values()) browser.dispose();
    browsers.clear();
  };
  const updateAppearance = (snapshot: AppearanceSnapshot) => {
    const colors = windowThemeColors[snapshot.resolved];
    if (closing()) return;
    for (const current of BrowserWindow.getAllWindows()) {
      if (current.isDestroyed() || !browsers.has(current.webContents.id)) continue;
      current.setBackgroundColor(colors.background);
      if (process.platform === "win32")
        current.setTitleBarOverlay({ color: colors.background, symbolColor: colors.foreground });
      current.webContents.send("eta:appearance-changed", snapshot);
    }
  };
  const browserHost = createBrowserHost({
    all: () => browserManagers(),
    preferred: () => {
      const focused = BrowserWindow.getFocusedWindow() ?? window;
      const id = focused && !focused.isDestroyed() ? focused.webContents.id : undefined;
      return (id === undefined ? undefined : browsers.get(id)) ?? browsers.values().next().value;
    },
  });
  const focusedContentsId = () => {
    const focused = BrowserWindow.getFocusedWindow();
    if (!focused || focused.isDestroyed()) return undefined;
    return browsers.has(focused.webContents.id) ? focused.webContents.id : undefined;
  };
  const focusThread = (threadId: string, preferredContentsId?: number) => {
    if (closing()) return;
    const liveWindows = BrowserWindow.getAllWindows().filter(
      (candidate) => !candidate.isDestroyed() && browsers.has(candidate.webContents.id),
    );
    const target =
      (preferredContentsId !== undefined
        ? liveWindows.find((candidate) => candidate.webContents.id === preferredContentsId)
        : undefined) ??
      (window && !window.isDestroyed() && browsers.has(window.webContents.id)
        ? window
        : liveWindows[0]);
    if (!target) {
      openWindow(threadId);
      return;
    }
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
    if (!target.webContents.isDestroyed()) {
      target.webContents.send("eta:open-thread", threadId);
    }
  };
  const browserManagers = () => [...browsers.values()];
  return {
    open: openWindow,
    focusThread,
    focusedContentsId,
    browserFor,
    browserHost,
    browserManagers,
    updateAppearance,
    dispose,
  };
}
