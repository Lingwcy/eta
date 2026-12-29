import type { BrowserHost, BrowserTab } from "@eta/browser-use/protocol";
import { BrowserError } from "@eta/browser-use/protocol";
import type { BrowserManager } from "./manager.ts";

/** Exposes the built-in browser tabs of every window to Browser Use. */
export function createBrowserHost(windows: {
  all(): readonly BrowserManager[];
  /** The window that receives new tabs. */
  preferred(): BrowserManager | undefined;
}): BrowserHost {
  const find = (id: string) => windows.all().find((manager) => manager.page(id));
  const tab = (id: string): BrowserTab | undefined => {
    const manager = find(id);
    const page = manager?.page(id);
    if (!manager || !page) return undefined;
    return {
      id,
      info: () => {
        const { url, title, loading } = page.state();
        return { id, url, title, loading, visible: manager.isActive(id) };
      },
      attach: () => page.debug(),
      load: (url) => manager.navigate(id, url),
      history: (direction) => {
        const { canGoBack, canGoForward } = page.state();
        if ((direction === "back" && !canGoBack) || (direction === "forward" && !canGoForward))
          return false;
        void manager.command({ type: direction, id });
        return true;
      },
      capture: () => page.captureFrame(),
      show: () => manager.focus(id),
      processId: () => page.processId(),
      present: (screen, rescaled) => page.present(screen, rescaled),
      onDownload: (listener) => page.interceptDownloads(listener),
      onPopup: (listener) => page.interceptPopups(listener),
    };
  };
  return {
    tabs: () => windows.all().flatMap((manager) => manager.ids().flatMap((id) => tab(id) ?? [])),
    tab,
    open: async (url, signal) => {
      const manager = windows.preferred();
      if (!manager)
        throw new BrowserError("unavailable", "没有打开的 Eta 窗口，无法使用内置浏览器");
      const id = await manager.openInBackground(url, signal);
      const opened = tab(id);
      if (!opened) throw new BrowserError("target_closed", "标签页已关闭");
      return opened;
    },
    close: (id) => find(id)?.closeTab(id),
  };
}
