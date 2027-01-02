import type { WebContents } from "electron";
import { BrowserError } from "@eta/browser-use/protocol";
import type { CdpTransport } from "@eta/browser-use/protocol";

const DETACH_MS = 1500;

/**
 * In-process DevTools protocol for one guest page. A remote debugging port would instead expose
 * every page of the app, including Eta's own window and its preload bridge.
 */
export async function debugPage(
  contents: WebContents,
  sendingKeys: (active: boolean) => void,
): Promise<CdpTransport> {
  if (contents.isDestroyed()) throw new BrowserError("target_closed", "标签页已关闭");
  // Without a first document there is no renderer to answer, and commands would stay pending.
  if (!contents.getURL()) {
    await contents.loadURL("about:blank");
    if (contents.isDestroyed()) throw new BrowserError("target_closed", "标签页已关闭");
    // The user should not be able to go back to it.
    contents.once("did-navigate", () => {
      if (
        !contents.isDestroyed() &&
        contents.navigationHistory.getEntryAtIndex(0)?.url === "about:blank"
      )
        contents.navigationHistory.removeEntryAtIndex(0);
    });
  }
  if (contents.isDestroyed()) throw new BrowserError("target_closed", "标签页已关闭");
  const { debugger: cdp } = contents;
  // The previous run may still be giving the page its real size back.
  for (let waited = 0; cdp.isAttached() && waited < DETACH_MS; waited += 50)
    await new Promise((resolve) => setTimeout(resolve, 50));
  if (contents.isDestroyed()) throw new BrowserError("target_closed", "标签页已关闭");
  if (cdp.isAttached()) throw new BrowserError("busy", "该标签页正在被调试");
  cdp.attach("1.3");
  const listeners = new Set<Parameters<CdpTransport["onEvent"]>[0]>();
  const detachments = new Set<(reason: string) => void>();
  const onMessage = (_event: unknown, method: string, params: unknown, sessionId?: string) => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(method, (params ?? {}) as Record<string, unknown>, sessionId || undefined);
      } catch {
        // Isolate subscriber failures so remaining listeners still receive CDP events.
      }
    }
  };
  let attached = true;
  const onDetach = (_event: unknown, reason: string) => release(reason);
  const onDestroyed = () => release("destroyed");
  const release = (reason: string) => {
    if (!attached) return;
    attached = false;
    cdp.off("message", onMessage);
    cdp.off("detach", onDetach);
    contents.off("destroyed", onDestroyed);
    listeners.clear();
    const pendingDetachments = [...detachments];
    detachments.clear();
    for (const listener of pendingDetachments) {
      try {
        listener(reason);
      } catch {
        // Isolate detachment callback failures so remaining listeners and cdp.detach() still run.
      }
    }
  };
  cdp.on("message", onMessage);
  cdp.once("detach", onDetach);
  contents.once("destroyed", onDestroyed);
  return {
    send: async <T>(method: string, params?: Record<string, unknown>, session?: string) => {
      if (!attached) throw new BrowserError("target_closed", "标签页已关闭或不再受控");
      const keys = method === "Input.dispatchKeyEvent";
      if (keys) sendingKeys(true);
      try {
        return (await cdp.sendCommand(method, params, session)) as T;
      } finally {
        if (keys) sendingKeys(false);
      }
    },
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onDetach: (listener) => {
      detachments.add(listener);
      return () => detachments.delete(listener);
    },
    detach: () => {
      if (!attached) return;
      try {
        release("detached");
      } finally {
        if (!contents.isDestroyed() && cdp.isAttached()) cdp.detach();
      }
    },
  };
}
