import { createAppearanceController } from "./main/platform/appearance.ts";
import { LocalizedError } from "./shared/i18n/messages.ts";
import { createBackgroundResidence } from "./main/platform/background.ts";
import { createQuitGuard } from "./main/platform/quit-guard.ts";
import { resolve } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  shell,
  Tray,
} from "electron";
import { createDesktopNotifications } from "./main/platform/notifications.ts";
import { processImage } from "@eta/core/node/images";
import { resolveShellPath } from "./main/platform/shell-path.ts";
import { createDesktopApplication } from "./main/bootstrap.ts";
import type { DesktopApplication } from "./main/bootstrap.ts";
import type { UpdateState } from "./bridge.ts";
import { createUpdater } from "./main/platform/updater.ts";
import type { Updater } from "./main/platform/updater.ts";
import { applicationIconPath, createDesktopWindows } from "./main/windows.ts";
import { createAgentSubscriptions } from "./main/ipc/subscriptions.ts";
import { registerDesktopIpc } from "./main/ipc/handlers.ts";
import { loadNodePty } from "./main/terminal/pty-loader.ts";
import { TerminalRegistry } from "./main/terminal/registry.ts";
import { mainI18n, t, errorMessage } from "./main/i18n.ts";
import { defaultLocale } from "./shared/i18n/locales.ts";
import { startComputerOverlayHost } from "./main/computer/overlay-host.ts";
import { createElectronComputer } from "./main/computer/electron.ts";
import { createElectronBrowser } from "./main/browser/control.ts";

let agentService: DesktopApplication | undefined;
let updater: Updater | undefined;
let ready = false;
let startup: Promise<void> | undefined;

function service() {
  if (quitGuard.isQuitting()) throw new LocalizedError("errors:main.etaIsShuttingDown");
  if (!agentService) throw new LocalizedError("errors:main.theAgentIsNotReadyYet");
  return agentService;
}

const subscriptions = createAgentSubscriptions(service);
const terminals = new TerminalRegistry({
  resolveContext: (input) => service().resolveTerminalContext(input),
  loadPty: loadNodePty,
});
const appearance = createAppearanceController(nativeTheme, (snapshot) =>
  windows.updateAppearance(snapshot),
);
let stopSettingsSubscription: (() => void) | undefined;
const notifications = createDesktopNotifications({
  isSupported: () => Notification.isSupported(),
  createNotification: ({ title, body, silent }) =>
    new Notification({
      title,
      body,
      silent,
      ...(process.platform === "win32" ? { icon: applicationIconPath() } : {}),
    }),
  focusedContentsId: () => windows.focusedContentsId(),
  onSelectThread: (threadId, preferredContentsId) =>
    windows.focusThread(threadId, preferredContentsId),
});
const windows = createDesktopWindows(
  (contentsId) => {
    subscriptions.disposeWindow(contentsId);
    notifications.clearWindow(contentsId);
  },
  () => quitGuard.isQuitting(),
  appearance.snapshot,
  (contentsId) => {
    void terminals.disposeWindow(contentsId);
    notifications.clearWindow(contentsId);
  },
  (contentsId) => {
    notifications.dismissActiveForWindow(contentsId);
  },
);
const openWindow = windows.open;
const background = createBackgroundResidence({
  platform: process.platform,
  open: () => {
    if (ready && !quitGuard.isQuitting()) openWindow();
  },
  quit: () => app.quit(),
  windowCount: () => BrowserWindow.getAllWindows().length,
  createTray: (open, quit) => {
    const icon = nativeImage.createFromPath(applicationIconPath());
    if (icon.isEmpty()) throw new LocalizedError("errors:main.cannotLoadTheBackgroundTrayIcon");
    const tray = new Tray(icon.resize({ width: 16, height: 16 }));
    const refresh = () => {
      tray.setToolTip(t("native:background.tooltip"));
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: t("native:background.open"), click: open },
          { type: "separator" },
          { label: t("native:background.quit"), click: quit },
        ]),
      );
    };
    refresh();
    tray.on("double-click", open);
    return { destroy: () => tray.destroy(), refresh };
  },
});
let backgroundRevision = 0;
function refreshBackground() {
  const revision = ++backgroundRevision;
  void agentService
    ?.library()
    .then(({ settings }) => {
      if (!quitGuard.isQuitting() && revision === backgroundRevision) {
        void mainI18n.changeLanguage(settings.locale ?? defaultLocale);
        background.configure(settings.backgroundOnClose === true);
        background.refresh();
      }
    })
    .catch((error: unknown) => console.error("Eta background setting failed", error));
}

function notifyUpdate(state: UpdateState) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    window.webContents.send("eta:update-state", state);
  }
}

function notifyLibrary(reason?: "credentials") {
  refreshBackground();
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    if (reason === "credentials") window.webContents.send("eta:library-changed", reason);
    else window.webContents.send("eta:library-changed");
  }
}

const quitGuard = createQuitGuard({
  runningCount: () => agentService?.runningSessionCount?.() ?? 0,
  confirm: async (count) => {
    const parent =
      BrowserWindow.getFocusedWindow() ??
      BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
    const options = {
      type: "warning" as const,
      buttons: [t("native:quitGuard.keepRunning"), t("native:quitGuard.quit")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: t("native:quitGuard.title"),
      message: t("native:quitGuard.message", { count }),
      detail: t("native:quitGuard.detail"),
    };
    const result = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return result.response === 1;
  },
  shutdown: async () => {
    background.dispose();
    stopSettingsSubscription?.();
    notifications.dispose();
    appearance.dispose();
    updater?.dispose();
    windows.dispose();
    subscriptions.dispose();
    const terminalShutdown = terminals.dispose();
    const results = await Promise.allSettled([
      terminalShutdown,
      (startup ?? Promise.resolve()).then(() => agentService?.close()),
    ]);
    for (const result of results) {
      if (result.status === "rejected") console.error("Eta shutdown failed", result.reason);
    }
  },
  quit: () => app.quit(),
  onCancel: () => {
    if (ready && !background.keepRunning() && BrowserWindow.getAllWindows().length === 0) {
      openWindow();
    }
  },
});

registerDesktopIpc({
  service,
  updater: () => updater,
  windows,
  notifyLibrary,
  appearance,
  terminals,
  notifications,
  quitGuard,
});

if (process.argv.includes("--eta-computer-overlay")) {
  startComputerOverlayHost();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (ready) openWindow();
  });
  app.on("activate", () => {
    if (ready) openWindow();
  });
  app.on("window-all-closed", () => {
    if (!background.keepRunning()) app.quit();
  });
  // 推迟到下一个宏任务：清理很快完成时，微任务里的 app.quit() 会重入仍在执行的 Browser::Quit，
  // 外层随后把 is_quitting_ 覆盖回 false，窗口全部关闭后进程却不退出（SIGTERM 和 quitAndInstall 都会触发）
  app.on("before-quit", (event) => {
    quitGuard.handleBeforeQuit(event);
  });

  // 记录启动 Promise，用于在 before-quit 钩子中等待启动完成后再安全关闭服务
  startup = app
    .whenReady()
    .then(async () => {
      // 1. 修复 GUI 启动时的 PATH 环境变量：
      // macOS 从 Dock/Finder 启动时不会加载用户的 Shell 配置文件（.zshrc/.bash_profile），
      // 导致缺少 node/git/brew 等路径。开发模式下从终端启动已继承完整 PATH，改为后台补全不阻塞窗口弹出。
      if (!app.isPackaged && process.env.ETA_WEB_URL) {
        void resolveShellPath().then((shellPath) => {
          if (shellPath && !quitGuard.isQuitting()) process.env.PATH = shellPath;
        });
      } else {
        const shellPath = await resolveShellPath();
        if (shellPath) process.env.PATH = shellPath;
      }

      // 2. 设置应用图标（macOS Dock 栏）
      app.dock?.setIcon(applicationIconPath());

      // 3. 计算应用根目录与工作区默认路径：
      // 打包后为应用安装目录，开发环境下回退到 Monorepo 仓库根目录
      const root = app.isPackaged ? app.getAppPath() : resolve(app.getAppPath(), "../..");
      const cwd = process.env.ETA_WORKSPACE ?? (app.isPackaged ? app.getPath("home") : root);

      // 4. 初始化 Agent 核心业务服务（提供线程调度、存储、模型调用、会话管理等全部后台能力）
      agentService = await createDesktopApplication(
        root,
        cwd,
        app.getPath("userData"),
        (url) => shell.openExternal(url), // 外部浏览器打开链接
        processImage, // 图片预处理（尺寸调整、格式转换）
        (path) => shell.showItemInFolder(path), // 在系统文件管理器中定位文件
        async (path) => {
          // 用系统默认程序打开文件，若失败则抛出异常
          const error = await shell.openPath(path);
          if (error) throw new Error(error);
        },
        createElectronComputer(),
        createElectronBrowser(windows.browserHost, windows.browserManagers),
      );

      // 5. 监听项目与会话库变动，当会话/项目发生增删改时广播通知所有窗口刷新
      agentService.subscribeLibrary(notifyLibrary);
      agentService.subscribeSchedules(() => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send("eta:schedules-changed");
        }
      });
      agentService.subscribeCompute?.(() => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send("eta:compute-changed");
        }
      });
      agentService.subscribePlugins?.(() => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send("eta:plugins-changed");
        }
      });

      // 6. 自动更新：只有打包后的应用带有 app-update.yml，开发模式下标记为不支持
      updater = createUpdater({
        // 按需加载，开发模式不引入 electron-updater
        backend: app.isPackaged ? (await import("electron-updater")).autoUpdater : undefined,
        autoCheck: false,
        broadcast: notifyUpdate,
        onBeforeInstall: () => quitGuard.bypassConfirmation(),
      });

      // 7. 标记就绪状态；若启动过程中未收到退出信号，则打开初始窗口
      const initialSettings = (await agentService.library()).settings;
      await mainI18n.changeLanguage(initialSettings.locale ?? defaultLocale);
      background.configure(initialSettings.backgroundOnClose === true);
      if (!quitGuard.isQuitting()) {
        appearance.configure(initialSettings.theme ?? "system");
        notifications.configure({
          enabled: initialSettings.desktopNotifications !== false,
          sound: initialSettings.desktopNotificationSound !== false,
        });
        quitGuard.configure(initialSettings.confirmQuitWhileRunning !== false);
        stopSettingsSubscription = agentService.subscribeSettings((settings) => {
          appearance.configure(settings.theme ?? "system");
          notifications.configure({
            enabled: settings.desktopNotifications !== false,
            sound: settings.desktopNotificationSound !== false,
          });
          quitGuard.configure(settings.confirmQuitWhileRunning !== false);
        });
      }
      ready = true;
      if (!quitGuard.isQuitting()) openWindow();

      // 8. 读取设置后再开启自动检查；更新器出错不能阻断启动
      void agentService.library().then(
        ({ settings }) => updater?.setAutoCheck(settings.autoCheckUpdates !== false),
        (error: unknown) => console.error("Eta update schedule failed", error),
      );
    })
    .catch((error: unknown) => {
      // 启动阶段致命异常兜底：弹窗提示用户并退出应用，防止出现僵尸进程
      dialog.showErrorBox(t("native:startup.failed"), errorMessage(error));
      quitGuard.bypassConfirmation();
      app.quit();
    });
}
