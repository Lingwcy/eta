import { randomUUID } from "node:crypto";
import type {
  BrowserCapture,
  BrowserDownload,
  BrowserTab,
  CdpTransport,
} from "@eta/browser-use/protocol";
import { LocalizedError } from "../../shared/i18n/messages.ts";
import { browserAddress } from "../../browser/protocol.ts";
import type {
  BrowserBounds,
  BrowserCommand,
  BrowserEvent,
  BrowserState,
} from "../../browser/protocol.ts";

export interface BrowserPage {
  state(): BrowserState;
  load(url: string): Promise<void>;
  back(): void;
  forward(): void;
  reload(): void;
  stop(): void;
  bounds(value: BrowserBounds): void;
  visible(value: boolean): void;
  capture(): Promise<string | undefined>;
  /** Connect the DevTools protocol of this page only. */
  debug(): Promise<CdpTransport>;
  /** Encoder of the last painted frame. */
  captureFrame(): Promise<BrowserCapture>;
  processId(): number;
  present: BrowserTab["present"];
  /** Without a returned path the user is asked where to save. */
  interceptDownloads(listener: (download: BrowserDownload) => string | undefined): () => void;
  /** Where the page is: on the screen when its tab is shown, and whether its window has focus. */
  placement(): { bounds: BrowserBounds; focused: boolean };
  /** Report links to new tabs instead of opening them in front of the user. */
  interceptPopups(listener: (url: string) => void): () => void;
  close(): void;
}

/** How long the window may take to show a tab that an agent opened. */
const ADOPT_TIMEOUT_MS = 5000;

/** Owns native page resources for one window, independent of the selected UI tab. */
export class BrowserManager {
  private readonly pages = new Map<
    string,
    {
      page: BrowserPage;
      preview?: string;
      error?: string;
      revision: number;
      capture?: symbol;
      interrupt?: () => void;
    }
  >();
  private activeId?: string;
  private disposed = false;
  private readonly adoptions = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >();

  constructor(
    private readonly createPage: (id: string, changed: () => void) => BrowserPage,
    private readonly emit: (event: BrowserEvent) => void,
  ) {}

  private snapshot(id: string): BrowserState {
    const record = this.pages.get(id);
    if (!record) throw new LocalizedError("errors:manager.theBrowserTabIsClosed");
    return {
      ...record.page.state(),
      ...(record.error ? { error: record.error } : {}),
      ...(record.preview ? { preview: record.preview } : {}),
      ...(record.interrupt ? { agent: true } : {}),
    };
  }

  changed(id: string) {
    if (this.pages.has(id) && !this.disposed)
      this.emit({ type: "state", state: this.snapshot(id) });
  }

  async command(command: BrowserCommand): Promise<BrowserState | null> {
    if (this.disposed) throw new LocalizedError("errors:manager.theBrowserWindowIsClosed");
    const { id } = command;
    if (command.type === "create") {
      if (!this.pages.has(id)) {
        const url = browserAddress(command.url);
        const page = this.createPage(id, () => this.changed(id));
        this.pages.set(id, { page, revision: 0 });
        page.visible(false);
        void this.load(id, url);
      }
      this.adoptions.get(id)?.resolve();
      return this.snapshot(id);
    }
    const record = this.pages.get(id);
    // Late ResizeObserver/disposer messages are harmless after a tab was closed.
    if (!record && (command.type === "close" || command.type === "hide" || command.type === "show"))
      return null;
    if (!record) throw new LocalizedError("errors:manager.theBrowserTabDoesNotExist");
    const { page } = record;
    switch (command.type) {
      case "navigate":
        void this.load(id, browserAddress(command.url));
        break;
      case "back":
        if (page.state().canGoBack) {
          this.beginNavigation(id);
          page.back();
        }
        break;
      case "forward":
        if (page.state().canGoForward) {
          this.beginNavigation(id);
          page.forward();
        }
        break;
      case "reload":
        this.beginNavigation(id);
        page.reload();
        break;
      case "stop":
        page.stop();
        break;
      case "interrupt":
        record.interrupt?.();
        break;
      case "show": {
        if (this.activeId && this.activeId !== id)
          this.pages.get(this.activeId)?.page.visible(false);
        this.activeId = id;
        page.bounds(command.bounds);
        page.visible(true);
        break;
      }
      case "hide": {
        if (this.activeId === id) {
          // Native views sit above HTML popovers. Freeze the page behind the popup.
          const capture = this.capture(id, page);
          page.visible(false);
          this.activeId = undefined;
          const preview = await capture;
          if (this.pages.get(id) === record) {
            if (preview) record.preview = preview;
            this.changed(id);
          }
        }
        break;
      }
      case "capture": {
        const preview = await this.capture(id, page);
        if (this.pages.get(id) !== record) return null;
        if (preview) record.preview = preview;
        this.changed(id);
        break;
      }
      case "close": {
        this.pages.delete(id);
        if (this.activeId === id) this.activeId = undefined;
        this.rejectAdoption(id, new LocalizedError("errors:manager.theBrowserTabIsClosed"));
        page.close();
        return null;
      }
    }
    return this.pages.has(id) ? this.snapshot(id) : null;
  }

  private async capture(id: string, page: BrowserPage) {
    const record = this.pages.get(id);
    if (!record || record.page !== page) return;
    const capture = Symbol();
    record.capture = capture;
    try {
      const preview = await page.capture();
      if (this.pages.get(id) === record && record.capture === capture) return preview;
    } catch (error) {
      // A failed preview does not interrupt browsing, but remains diagnosable.
      console.warn(`Unable to capture browser preview for ${id}`, error);
    }
  }

  /** Mark a tab as controlled by an agent, with the way to end exactly that control. */
  control(id: string, interrupt: (() => void) | undefined) {
    const record = this.pages.get(id);
    if (!record) return;
    record.interrupt = interrupt;
    this.changed(id);
  }

  /** Select a tab in the window. The user stays in whatever application they are using. */
  focus(id: string) {
    if (this.pages.has(id) && !this.disposed) this.emit({ type: "focus", id });
  }

  isActive(id: string) {
    return this.activeId === id;
  }

  ids() {
    return [...this.pages.keys()];
  }

  page(id: string) {
    return this.pages.get(id)?.page;
  }

  /**
   * Add an empty background tab for an agent. The window lists it before anything loads, so the
   * user can always see and close what an agent has open.
   */
  async openInBackground(url: string, signal: AbortSignal) {
    if (this.disposed) throw new LocalizedError("errors:manager.theBrowserWindowIsClosed");
    signal.throwIfAborted();
    const id = randomUUID();
    const page = this.createPage(id, () => this.changed(id));
    this.pages.set(id, { page, revision: 0 });
    page.visible(false);
    let stop!: () => void;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        stop = () => reject(signal.reason as Error);
        signal.addEventListener("abort", stop, { once: true });
        timer = setTimeout(
          () => reject(new LocalizedError("errors:windows.theBrowserWindowIsUnavailable")),
          ADOPT_TIMEOUT_MS,
        );
        timer.unref?.();
        this.adoptions.set(id, { resolve, reject });
        this.emit({ type: "open", url, background: { id } });
      });
      if (this.disposed) throw new LocalizedError("errors:manager.theBrowserWindowIsClosed");
      if (this.page(id) !== page) throw new LocalizedError("errors:manager.theBrowserTabIsClosed");
      return id;
    } catch (error) {
      if (this.page(id) === page) this.closeTab(id);
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      this.adoptions.delete(id);
    }
  }

  private rejectAdoption(id: string, error: Error) {
    const adoption = this.adoptions.get(id);
    if (!adoption) return;
    this.adoptions.delete(id);
    adoption.reject(error);
  }

  private rejectAllAdoptions(error: Error) {
    const pending = [...this.adoptions.values()];
    this.adoptions.clear();
    for (const adoption of pending) adoption.reject(error);
  }

  /** Close a page together with its tab in the window. */
  closeTab(id: string) {
    const page = this.page(id);
    this.pages.delete(id);
    if (this.activeId === id) this.activeId = undefined;
    this.rejectAdoption(id, new LocalizedError("errors:manager.theBrowserTabIsClosed"));
    page?.close();
    if (!this.disposed) this.emit({ type: "close", id });
  }

  /** Load for an agent, which needs the failure itself; the tab shows it as for any other load. */
  async navigate(id: string, url: string) {
    if (!this.pages.has(id)) throw new LocalizedError("errors:manager.theBrowserTabIsClosed");
    await this.load(id, browserAddress(url));
  }

  private beginNavigation(id: string) {
    const record = this.pages.get(id)!;
    record.error = undefined;
    return ++record.revision;
  }

  private load(id: string, url: string) {
    const record = this.pages.get(id)!;
    const revision = this.beginNavigation(id);
    const loaded = record.page.load(url);
    loaded.catch((error: unknown) => {
      if (this.pages.get(id) !== record || this.disposed || revision !== record.revision) return;
      // ERR_ABORTED is expected when the next navigation overtakes an earlier load.
      if (error instanceof Error && error.message.includes("ERR_ABORTED")) return;
      record.error = "网页暂时无法打开，请检查网址或重试";
      this.changed(id);
    });
    return loaded;
  }

  /** Close all open pages while keeping the manager usable after a window reload. */
  reset() {
    if (this.disposed) return;
    const pages = [...this.pages.values()];
    this.pages.clear();
    this.activeId = undefined;
    this.rejectAllAdoptions(new LocalizedError("errors:manager.theBrowserTabIsClosed"));
    for (const { page } of pages) page.close();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const pages = [...this.pages.values()];
    this.pages.clear();
    this.activeId = undefined;
    this.rejectAllAdoptions(new LocalizedError("errors:manager.theBrowserWindowIsClosed"));
    for (const { page } of pages) page.close();
  }
}
