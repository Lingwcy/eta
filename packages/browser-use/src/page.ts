import { AUDIT_SOURCE } from "./audit.ts";
import { emulationCommands, emulatedScreen, mergeEmulation, screenCommand } from "./emulation.ts";
import { FrameSessions } from "./frames.ts";
import type { PageFrame } from "./frames.ts";
import { NetworkLog, redactHeaders, routeFor, urlMatches } from "./network.ts";
import { PageFiles, Recorder } from "./recording.ts";
import { BrowserError } from "./protocol.ts";
import type {
  BrowserAccess,
  BrowserCondition,
  BrowserDialog,
  BrowserEmulation,
  BrowserField,
  BrowserImage,
  BrowserImageLimits,
  BrowserInput,
  BrowserLogEntry,
  BrowserPoint,
  BrowserRoute,
  BrowserTab,
  BrowserVerification,
  BrowserView,
  CdpTransport,
} from "./protocol.ts";
import {
  macEditingCommand,
  modifiersBitmask,
  normalizeKeyChord,
  normalizeModifier,
} from "./keys.ts";
import { originNeedingApproval, redactUrl, urlAllowed } from "./policy.ts";
import { BrowserRefs, renderSnapshot } from "./snapshot.ts";
import type { AxNode, NodeRef, SnapshotFrame } from "./snapshot.ts";

const LOG_LIMIT = 200;
const LOG_TEXT = 2000;
const SCRIPT_TIMEOUT_MS = 10_000;
/** How long an action may keep the page loading before its state is reported as it is. */
const FRAME_TIMEOUT_MS = 500;
type PointerListener = (point: BrowserPoint, phase: "move" | "down" | "up") => void;
const SETTLE_LOADING_MS = 8000;
const SETTLE_QUIET_MS = 250;
const SETTLE_REQUESTS_MS = 1500;
const DRAG_START_MS = 150;
const FRAME_LIMIT = 30;
/** Chromium cannot paint a larger surface; this also bounds the memory of one capture. */
const CAPTURE_HEIGHT = 16_384;
const CAPTURE_PIXELS = 16_000_000;

interface RemoteObject {
  type?: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}
interface EvaluateReply {
  result: RemoteObject;
  exceptionDetails?: {
    text?: string;
    exception?: RemoteObject & { className?: string };
    stackTrace?: unknown;
  };
}
interface FrameTree {
  frame: { id: string; url: string; name?: string };
  childFrames?: FrameTree[];
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const record = (value: unknown) => (value ?? {}) as Record<string, unknown>;
const clip = (value: string, limit = LOG_TEXT) =>
  value.length > limit ? `${value.slice(0, limit)}…` : value;

/** Nothing ran: the script does not parse outside a function, for example because it returns. */
const needsFunction = ({ exceptionDetails: details }: EvaluateReply) =>
  details?.exception?.className === "SyntaxError" &&
  !details.stackTrace &&
  /Illegal return/.test(details.exception.description ?? "");

const describe = (item: RemoteObject) =>
  item.value !== undefined
    ? typeof item.value === "string"
      ? item.value
      : JSON.stringify(item.value)
    : (item.unserializableValue ?? item.description ?? item.type ?? "");

/**
 * A taller window also makes sections sized in vh taller, so the page would never fit. For the
 * picture they keep the height they had, and get their own style back afterwards.
 */
const HEIGHTS = {
  remember: `() => { globalThis[Symbol.for("eta.heights")] = {
    elements: [...document.querySelectorAll("body *")].slice(0, 5000).map((e) => [e, e.getBoundingClientRect().height]),
    styles: new Map() }; }`,
  keep: `() => {
    const { elements, styles } = globalThis[Symbol.for("eta.heights")];
    for (let pass = 0; pass < 5; pass++) {
      const grown = new Map(elements.filter(([e, height]) => e.style && !styles.has(e) && e.getBoundingClientRect().height > height + 1));
      // An element around a grown one usually grew only because of it.
      const outer = new Set();
      for (const e of grown.keys()) for (let p = e.parentElement; p && !outer.has(p); p = p.parentElement) outer.add(p);
      const causes = [...grown].filter(([e]) => !outer.has(e));
      if (!causes.length) break;
      for (const [e, height] of causes) {
        styles.set(e, e.getAttribute("style"));
        for (const [name, value] of [["box-sizing", "border-box"], ["height", height + "px"], ["min-height", "0"], ["max-height", "none"]])
          e.style.setProperty(name, value, "important");
      }
    } }`,
  restore: `() => {
    const key = Symbol.for("eta.heights");
    for (const [e, style] of globalThis[key]?.styles ?? [])
      // Chromium keeps an empty attribute unless the changed style was read back before.
      if (style === null) { e.getAttribute("style"); e.removeAttribute("style"); }
      else e.setAttribute("style", style);
    delete globalThis[key]; }`,
};

/** How long a page may take to return to its real size before the session ends anyway. */
const UNDO_MS = 1000;

const FRAME_STEADY_MS = 600;
/** How long a target may keep moving or stay covered, as while a dialog opens. */
const ANIMATION_MS = 1000;

/** A point of the page, and the same point for the cross-site frame that has the element. */
type Target = BrowserPoint & { inFrame?: BrowserPoint & { session: string } };

const AUTO_ATTACH = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
  filter: [{ type: "iframe" }],
};

/**
 * Drives one page over CDP. It keeps event state (dialogs, loading, logs) for as long as it is
 * attached; ownership, frames and approvals belong to BrowserService.
 */
export class PageDriver {
  readonly refs = new BrowserRefs();
  /** Increases when the page moves to another document; refs and frames do not survive that. */
  document = 0;
  dialog?: BrowserDialog;
  closed?: string;
  blocked?: string;
  popups: string[] = [];
  private access?: BrowserAccess;
  private detached = false;
  private mainFrame = "";
  private loading = false;
  private readonly logs: { sequence: number; entry: BrowserLogEntry }[] = [];
  private logged = 0;
  private reported = 0;
  private readonly requests = new Map<string, { method: string; url: string; awaited: boolean }>();
  readonly network = new NetworkLog();
  readonly files: PageFiles;
  readonly recorder: Recorder;
  /** The element that asked for files during the current operation. */
  chooser?: NodeRef & { multiple: boolean };
  /** Files that existed before the current operation. */
  private known = 0;
  private dragData?: unknown;
  private dialogSession?: string;
  private emulation: BrowserEmulation = {};
  /** How much smaller than its size the emulated screen is drawn. */
  private scale = 1;
  private resizing = false;
  private routes: BrowserRoute[] = [];
  private readonly frameSessions = new FrameSessions((session) => this.prepareFrame(session));
  private readonly waiters = new Set<() => void>();
  private readonly cleanups: (() => void)[] = [];

  private constructor(
    private readonly tab: BrowserTab,
    private readonly cdp: CdpTransport,
    private readonly mac: boolean,
    /** Follows the agent's pointer for display only. */
    private readonly pointer: PointerListener | undefined,
    directory: () => string | undefined,
  ) {
    this.files = new PageFiles(directory);
    this.recorder = new Recorder(
      (method, params) => cdp.send(method, params),
      this.files,
      () => tab.processId(),
    );
  }

  static async attach(
    tab: BrowserTab,
    options: { mac: boolean; pointer?: PointerListener; directory?: () => string | undefined },
  ) {
    const cdp = await tab.attach();
    const page = new PageDriver(
      tab,
      cdp,
      options.mac,
      options.pointer,
      options.directory ?? (() => undefined),
    );
    try {
      page.cleanups.push(
        cdp.onEvent((method, params, session) => page.event(method, params, session)),
        cdp.onDetach((reason) => {
          page.closed = reason;
          page.notify();
        }),
        tab.onPopup((url) => {
          page.popups.push(redactUrl(url));
        }),
        // Between operations the page belongs to the user, who then chooses where to save.
        tab.onDownload((download) =>
          page.access ? page.files.download(download, () => page.notify()) : undefined,
        ),
      );
      const tree = await cdp.send<{ frameTree: FrameTree }>("Page.getFrameTree");
      page.mainFrame = tree.frameTree.frame.id;
      for (const domain of ["Page", "Runtime", "DOM", "Network"])
        await cdp.send(`${domain}.enable`);
      // A background tab is never focused or visible to Chromium, which would drop its input.
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await page.interceptRequests(undefined);
      await cdp.send("Target.setAutoAttach", AUTO_ATTACH);
      return page;
    } catch (error) {
      page.detach();
      throw error;
    }
  }

  private present(emulation: BrowserEmulation | undefined) {
    this.scale = this.tab.present(emulation && emulatedScreen(emulation), (scale) => {
      this.scale = scale;
      // While a picture needs another size, `restoreScreen` applies this afterwards.
      if (!this.closed && !this.resizing)
        this.cdp.send(...screenCommand(this.emulation, scale)).catch(() => {});
    });
  }

  /** Input is addressed to the page as drawn. */
  private drawn({ x, y }: BrowserPoint): BrowserPoint {
    return { x: x * this.scale, y: y * this.scale };
  }

  /**
   * End the emulation of a screen. A background tab takes its real size back only when it is drawn
   * again, as for a picture, and the first one may still show the old size.
   */
  private async realSize() {
    const size = () =>
      this.cdp
        .send<EvaluateReply>("Runtime.evaluate", { expression: "innerWidth + 'x' + innerHeight" })
        .then(
          ({ result }) => result.value,
          () => undefined,
        );
    const before = await size();
    this.present(undefined);
    await this.cdp.send(...screenCommand({})).catch(() => {});
    for (let attempt = 0; attempt < 10; attempt++) {
      const drawn = await this.tab.capture().then(
        () => true,
        () => false,
      );
      if (!drawn || (await size()) !== before) return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  detach() {
    if (this.detached) return;
    this.detached = true;
    this.recorder.dispose();
    // The rest of the emulation ends with the session.
    const emulated = !this.closed && emulatedScreen(this.emulation) !== undefined;
    this.closed ??= "detached";
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    if (emulated) {
      // Without the session nothing could give the page its size back.
      const limit = new Promise((resolve) => setTimeout(resolve, UNDO_MS));
      void Promise.race([this.realSize(), limit]).finally(() => this.cdp.detach());
    } else this.cdp.detach();
    this.notify();
  }

  /**
   * Run one agent operation. Only while it runs are navigations held to the approved sites, so the
   * user can still browse the same tab freely; reading the result checks the site again.
   */
  async operate<T>(access: BrowserAccess, run: () => Promise<T>): Promise<T> {
    this.access = access;
    this.blocked = undefined;
    this.popups = [];
    this.chooser = undefined;
    this.known = this.files.all.length;
    // The system's file dialog would open in front of the user, out of the agent's reach.
    this.interceptFileChooser(true);
    // A long poll that was already open says nothing about this operation.
    for (const request of this.requests.values()) request.awaited = false;
    try {
      return await run();
    } finally {
      this.access = undefined;
      this.interceptFileChooser(false);
    }
  }

  private interceptFileChooser(enabled: boolean) {
    // Not awaited: a page blocked by a dialog answers only after the dialog.
    this.sendAll("Page.setInterceptFileChooserDialog", { enabled });
  }

  /** Best effort for every process of the page. */
  private sendAll(method: string, params: Record<string, unknown>) {
    if (this.closed) return;
    for (const session of this.frameSessions.sessions())
      this.cdp.send(method, params, session).catch(() => {});
  }

  private async prepareFrame(session: string) {
    const send = (method: string, params?: Record<string, unknown>) =>
      this.cdp.send(method, params, session);
    await Promise.all([
      ...["Page", "Runtime", "DOM", "Network"].map((domain) => send(`${domain}.enable`)),
      send("Target.setAutoAttach", AUTO_ATTACH),
      send("Emulation.setFocusEmulationEnabled", { enabled: true }),
      ...(this.routes.length ? [this.interceptRequests(session)] : []),
    ]);
    if (Object.keys(this.emulation).length)
      for (const [method, params] of emulationCommands(this.emulation))
        await send(method, params).catch(() => {});
  }

  /** The page's own navigations are always held; everything else only where a route may answer. */
  private interceptRequests(session: string | undefined) {
    const patterns = [
      ...(session ? [] : [{ resourceType: "Document" }]),
      ...this.routes.map(({ url }) => ({ urlPattern: url.includes("*") ? url : `*${url}*` })),
    ];
    return this.cdp.send(
      patterns.length ? "Fetch.enable" : "Fetch.disable",
      patterns.length ? { patterns } : {},
      session,
    );
  }

  private notify() {
    for (const waiter of this.waiters) waiter();
  }

  /** Resolves when `ready` holds after an event, or at the deadline. */
  private async until(ready: () => boolean, ms: number, signal: AbortSignal) {
    signal.throwIfAborted();
    if (ready() || this.closed) return ready();
    let done!: () => void;
    const settled = new Promise<void>((resolve) => (done = resolve));
    const check = () => {
      if (ready() || this.closed) done();
    };
    const timer = setTimeout(done, ms);
    this.waiters.add(check);
    signal.addEventListener("abort", done, { once: true });
    try {
      await settled;
    } finally {
      clearTimeout(timer);
      this.waiters.delete(check);
      signal.removeEventListener("abort", done);
    }
    signal.throwIfAborted();
    return ready();
  }

  /**
   * Commands stay pending while a dialog is open or after the page dies, so every one of them is
   * raced against those conditions and against cancellation.
   */
  private async send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    session?: string,
  ): Promise<T> {
    this.assertUsable(signal);
    const reply = this.cdp.send<T>(method, params, session);
    // A late failure after losing the race is expected when the page navigates or closes.
    reply.catch(() => {});
    let stop!: () => void;
    const interrupted = new Promise<never>((_resolve, reject) => {
      stop = () => {
        try {
          this.assertUsable(signal);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
    });
    interrupted.catch(() => {});
    this.waiters.add(stop);
    signal.addEventListener("abort", stop, { once: true });
    try {
      return await Promise.race([reply, interrupted]);
    } finally {
      this.waiters.delete(stop);
      signal.removeEventListener("abort", stop);
    }
  }

  private assertUsable(signal: AbortSignal) {
    // Ending control also detaches the page; the caller needs the reason, not the consequence.
    signal.throwIfAborted();
    if (this.closed) throw new BrowserError("target_closed", "标签页已关闭或不再受控");
    if (this.dialog) throw new BrowserError("dialog_open", "页面弹出了对话框，请先用 dialog 处理");
  }

  private log(entry: BrowserLogEntry) {
    this.logs.push({
      sequence: ++this.logged,
      entry: {
        ...entry,
        text: clip(entry.text),
        ...(entry.url ? { url: clip(redactUrl(entry.url), 500) } : {}),
      },
    });
    if (this.logs.length > LOG_LIMIT) this.logs.shift();
  }

  private async requestPaused(params: Record<string, unknown>, session?: string) {
    const { requestId } = params;
    const request = record(params.request);
    const url = text(request.url);
    const method = text(request.method);
    const send = (command: string, options: Record<string, unknown> = {}) =>
      this.cdp.send(command, { requestId, ...options }, session);
    if (
      this.access &&
      !session &&
      params.frameId === this.mainFrame &&
      params.resourceType === "Document" &&
      !urlAllowed(url, this.access)
    ) {
      this.blocked = redactUrl(url);
      // Aborting keeps the current document; other reasons would replace it with an error page.
      return send("Fetch.failRequest", { errorReason: "Aborted" });
    }
    const route = routeFor(this.routes, method, url);
    if (!route) return send("Fetch.continueRequest");
    this.network.mocked(params.networkId, session);
    if (route.fail) return send("Fetch.failRequest", { errorReason: "ConnectionFailed" });
    const headers = record(request.headers);
    const origin = text(headers.Origin ?? headers.origin);
    return send("Fetch.fulfillRequest", {
      responseCode: method === "OPTIONS" ? 204 : (route.status ?? 200),
      responseHeaders: [
        { name: "content-type", value: route.contentType ?? "application/json" },
        // An answer the page may not read would look like a failure of the page.
        ...(origin
          ? Object.entries({
              "access-control-allow-origin": origin,
              "access-control-allow-credentials": "true",
              "access-control-allow-methods": "GET,HEAD,POST,PUT,PATCH,DELETE",
              "access-control-allow-headers":
                text(headers["Access-Control-Request-Headers"]) || "content-type",
            }).map(([name, value]) => ({ name, value }))
          : []),
      ],
      body: Buffer.from(method === "OPTIONS" ? "" : (route.body ?? "")).toString("base64"),
    });
  }

  private event(method: string, params: Record<string, unknown>, session?: string) {
    this.frameSessions.event(method, params, session);
    this.recorder.event(method, params);
    if (method.startsWith("Network.")) this.network.event(method, params, session);
    const requestKey = `${session ?? ""}:${text(params.requestId)}`;
    switch (method) {
      case "Fetch.requestPaused":
        void this.requestPaused(params, session).catch(() => {});
        break;
      case "Page.fileChooserOpened":
        if (params.backendNodeId !== undefined)
          this.chooser = {
            id: Number(params.backendNodeId),
            ...(session ? { session } : {}),
            multiple: params.mode === "selectMultiple",
          };
        break;
      case "Input.dragIntercepted":
        this.dragData = params.data;
        break;
      case "Page.javascriptDialogOpening":
        this.dialogSession = session;
        this.dialog = {
          type: text(params.type),
          message: clip(text(params.message)),
          ...(params.defaultPrompt ? { defaultPrompt: clip(text(params.defaultPrompt)) } : {}),
        };
        break;
      case "Page.javascriptDialogClosed":
        this.dialog = undefined;
        break;
      case "Page.frameStartedLoading":
        if (params.frameId === this.mainFrame) this.loading = true;
        break;
      case "Page.frameStoppedLoading":
        if (params.frameId === this.mainFrame) this.loading = false;
        break;
      case "Page.frameNavigated": {
        const frame = record(params.frame);
        if (session) break;
        if (frame.parentId !== undefined) break;
        this.mainFrame = text(frame.id);
        this.document++;
        this.refs.clear();
        this.requests.clear();
        break;
      }
      case "Runtime.consoleAPICalled": {
        const type = text(params.type);
        const frame = record((record(params.stackTrace).callFrames as unknown[] | undefined)?.[0]);
        // Electron's own advice about this window, which the page's author can do nothing about.
        if (text(frame.url).startsWith("node:")) break;
        this.log({
          source: "console",
          level:
            type === "error" || type === "assert"
              ? "error"
              : type === "warning"
                ? "warning"
                : type === "debug"
                  ? "debug"
                  : "info",
          text: ((params.args ?? []) as RemoteObject[]).map(describe).join(" "),
          ...(frame.url ? { url: text(frame.url), line: Number(frame.lineNumber) + 1 } : {}),
        });
        break;
      }
      case "Runtime.exceptionThrown": {
        const details = record(params.exceptionDetails);
        this.log({
          source: "exception",
          level: "error",
          text: text(record(details.exception).description) || text(details.text),
          ...(details.url ? { url: text(details.url), line: Number(details.lineNumber) + 1 } : {}),
        });
        break;
      }
      case "Network.requestWillBeSent": {
        const request = record(params.request);
        // Long-lived connections never finish and must not hold up the settling wait.
        if (params.type !== "EventSource" && params.type !== "WebSocket")
          this.requests.set(requestKey, {
            method: text(request.method),
            url: text(request.url),
            // `loading` covers documents, and a cross-site frame ends its own in another process.
            awaited: params.type !== "Document",
          });
        break;
      }
      case "Network.responseReceived": {
        const response = record(params.response);
        const status = Number(response.status);
        const request = this.requests.get(requestKey);
        if (status >= 400)
          this.log({
            source: "network",
            level: "error",
            text: `${request?.method ?? "GET"} ${status} ${text(response.statusText)}`.trim(),
            url: text(response.url),
            status,
          });
        break;
      }
      case "Network.loadingFinished":
        this.requests.delete(requestKey);
        break;
      case "Network.loadingFailed": {
        const request = this.requests.get(requestKey);
        this.requests.delete(requestKey);
        if (request && params.canceled !== true)
          this.log({
            source: "network",
            level: "error",
            text: `${request.method} failed: ${text(params.errorText)}`,
            url: request.url,
          });
        break;
      }
      default:
        return;
    }
    this.notify();
  }

  /** Entries since the previous call that indicate something went wrong. */
  problems() {
    const recent = this.logs
      .filter(
        ({ sequence, entry }) =>
          sequence > this.reported && (entry.level === "error" || entry.level === "warning"),
      )
      .map(({ entry }) => entry);
    this.reported = this.logged;
    return { count: recent.length, recent: recent.slice(-5) };
  }

  /** What the current operation led to besides the page itself. */
  effects() {
    const { chooser } = this;
    const downloads = this.files.all.slice(this.known).filter(({ kind }) => kind === "download");
    return {
      ...(this.popups.length ? { popups: this.popups } : {}),
      ...(this.blocked ? { blocked: this.blocked } : {}),
      ...(chooser
        ? {
            fileChooser: {
              ref: this.refs.assign({
                id: chooser.id,
                ...(chooser.session ? { session: chooser.session } : {}),
              }),
              multiple: chooser.multiple,
            },
          }
        : {}),
      ...(downloads.length ? { downloads } : {}),
    };
  }

  allLogs() {
    return this.logs.map(({ entry }) => entry);
  }

  private awaiting() {
    for (const { awaited } of this.requests.values()) if (awaited) return true;
    return false;
  }

  isLoading() {
    return this.loading;
  }

  /** Give the page's reaction time to appear. Reports what is there when a page never goes quiet. */
  async settle(signal: AbortSignal) {
    const stop = () => Boolean(this.dialog);
    await this.until(stop, SETTLE_QUIET_MS / 2, signal);
    await this.until(() => stop() || !this.loading, SETTLE_LOADING_MS, signal);
    const deadline = Date.now() + SETTLE_REQUESTS_MS;
    while (!stop() && !this.closed && Date.now() < deadline) {
      await this.until(() => stop() || !this.awaiting(), deadline - Date.now(), signal);
      // Quiet means no request started during the interval, not merely an empty instant.
      const busy = await this.until(() => stop() || this.awaiting(), SETTLE_QUIET_MS / 2, signal);
      if (!busy) break;
    }
  }

  /** Navigation can finish loading, be refused, or stop at a dialog; the caller reads which. */
  async navigate(start: () => Promise<void> | void, signal: AbortSignal) {
    this.assertUsable(signal);
    let finished = false;
    let failure: unknown;
    const settle = (error?: unknown) => {
      finished = true;
      failure = error;
      this.notify();
    };
    void Promise.resolve()
      .then(start)
      .then(() => settle(), settle);
    await this.until(
      () => finished || Boolean(this.dialog || this.blocked),
      SETTLE_LOADING_MS * 2,
      signal,
    );
    if (this.closed) throw new BrowserError("target_closed", "标签页在加载时关闭");
    if (failure instanceof BrowserError) throw failure;
    if (failure && !this.blocked) {
      const message = failure instanceof Error ? failure.message : "页面加载失败";
      // A redirect in page script replaces the first load, which is then reported as aborted.
      if (!message.includes("ERR_ABORTED"))
        throw new BrowserError("navigation_failed", clip(redactUrl(message), 500));
    }
    if (!this.blocked) await this.settle(signal);
  }

  async handleDialog(accept: boolean, promptText: string | undefined, signal: AbortSignal) {
    const dialog = this.dialog;
    if (!dialog) throw new BrowserError("invalid_input", "页面当前没有对话框");
    this.dialog = undefined;
    try {
      await this.send(
        "Page.handleJavaScriptDialog",
        { accept, ...(promptText === undefined ? {} : { promptText }) },
        signal,
        this.dialogSession,
      );
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      // The user can answer the same dialog first.
      throw new BrowserError("stale_frame", "对话框已被处理，请重新观察", { cause: error });
    }
    await this.settle(signal);
  }

  /** Run a function in the page with JSON arguments. */
  private async callPage<T>(
    source: string,
    args: readonly unknown[],
    signal: AbortSignal,
    frame?: PageFrame,
  ) {
    const reply = await this.send<EvaluateReply>(
      "Runtime.evaluate",
      {
        expression: `(${source})(...${JSON.stringify(args)})`,
        returnByValue: true,
        awaitPromise: true,
        ...this.contextOf(frame),
      },
      signal,
      frame?.session,
    );
    if (reply.exceptionDetails)
      throw new BrowserError("unavailable", clip(describe(reply.exceptionDetails.exception ?? {})));
    return reply.result.value as T;
  }

  private contextOf(frame?: PageFrame) {
    if (!frame || frame.id === this.mainFrame) return {};
    const contextId = this.frameSessions.context(frame);
    if (contextId === undefined)
      throw new BrowserError("stale_frame", `iframe ${frame.label} 正在加载，请稍后重试`);
    return { contextId };
  }

  /** Every document of the page, the page itself first. */
  private async frames(signal: AbortSignal): Promise<PageFrame[]> {
    const found: PageFrame[] = [];
    const visit = async (session: string | undefined, parentReadable: boolean): Promise<void> => {
      const { frameTree } = await this.send<{ frameTree: FrameTree }>(
        "Page.getFrameTree",
        {},
        signal,
        session,
      );
      const walk = ({ frame, childFrames }: FrameTree, readable: boolean) => {
        const main = frame.id === this.mainFrame;
        // Documents without an address of their own belong to the site that embeds them.
        const own = /^https?:/.test(frame.url);
        const allowed = own ? !this.access || urlAllowed(frame.url, this.access) : readable;
        found.push({
          label: this.frameSessions.label(frame.id, main),
          id: frame.id,
          ...(session ? { session } : {}),
          url: frame.url,
          name: frame.name ?? "",
          readable: allowed,
        });
        for (const child of childFrames ?? []) walk(child, allowed);
      };
      walk(frameTree, parentReadable);
      const readable = found.every((frame) => frame.session !== session || frame.readable);
      for (const [id, child] of this.frameSessions.children) {
        if (child.parent !== session || found.length >= FRAME_LIMIT) continue;
        try {
          await child.ready;
          await visit(id, readable);
        } catch (error) {
          // Advertisements come and go while the page is read.
          if (error instanceof BrowserError || signal.aborted) throw error;
        }
      }
    };
    await visit(undefined, true);
    return found;
  }

  private async frame(label: string, signal: AbortSignal) {
    const frame = (await this.frames(signal)).find((entry) => entry.label === label);
    if (!frame) throw new BrowserError("stale_ref", `找不到 iframe ${label}，请重新观察`);
    if (!frame.readable) {
      const origin = originNeedingApproval(frame.url);
      throw new BrowserError("approval_required", `iframe ${label} 属于未批准的网站`, {
        url: origin,
      });
    }
    return frame;
  }

  /** Run a function with the element as `this`. */
  private async callElement<T>(
    node: NodeRef,
    source: string,
    args: readonly unknown[],
    signal: AbortSignal,
  ) {
    const objectId = await this.object(node, signal);
    const reply = await this.send<EvaluateReply>(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: source,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        userGesture: true,
      },
      signal,
      node.session,
    );
    if (reply.exceptionDetails)
      throw new BrowserError(
        "unavailable",
        clip(describe(reply.exceptionDetails.exception ?? {})),
        { applied: "unknown" },
      );
    return reply.result.value as T;
  }

  private async object(node: NodeRef, signal: AbortSignal) {
    try {
      const { object } = await this.send<{ object: RemoteObject }>(
        "DOM.resolveNode",
        { backendNodeId: node.id },
        signal,
        node.session,
      );
      if (object.objectId) return object.objectId;
    } catch (error) {
      if (error instanceof BrowserError || signal.aborted) throw error;
    }
    throw new BrowserError("stale_ref", "该元素已从页面移除，请重新观察");
  }

  async state(signal: AbortSignal) {
    return this.callPage<{
      url: string;
      title: string;
      viewport: { width: number; height: number };
      scroll: { x: number; y: number; width: number; height: number };
    }>(
      `() => { const root = document.scrollingElement ?? document.documentElement; return {
        url: location.href, title: document.title,
        viewport: { width: innerWidth, height: innerHeight },
        scroll: { x: Math.round(scrollX), y: Math.round(scrollY), width: root?.scrollWidth ?? 0, height: root?.scrollHeight ?? 0 } }; }`,
      [],
      signal,
    );
  }

  /** Elements with a click listener or a hand cursor of their own. */
  private async clickable(session: string | undefined, signal: AbortSignal) {
    const found = new Set<number>();
    const snapshot = await this.send<{
      documents: {
        nodes: {
          parentIndex?: number[];
          backendNodeId?: number[];
          nodeName?: number[];
          isClickable?: { index: number[] };
        };
        layout: { nodeIndex: number[]; styles: number[][] };
      }[];
      strings: string[];
    }>("DOMSnapshot.captureSnapshot", { computedStyles: ["cursor"] }, signal, session);
    for (const { nodes, layout } of snapshot.documents) {
      const ids = nodes.backendNodeId ?? [];
      const parents = nodes.parentIndex ?? [];
      const name = (index: number) => snapshot.strings[nodes.nodeName?.[index] ?? -1] ?? "";
      const pointer = new Set<number>();
      layout.nodeIndex.forEach((node, index) => {
        if (snapshot.strings[layout.styles[index]?.[0] ?? -1] === "pointer") pointer.add(node);
      });
      const candidates = [
        ...(nodes.isClickable?.index ?? []),
        // The cursor is inherited; only the outermost element is the control.
        ...[...pointer].filter((node) => !pointer.has(parents[node] ?? -1)),
      ];
      for (const index of candidates) {
        // Frameworks listen on the document root, which is not a control.
        if (["#document", "HTML", "BODY", "#text"].includes(name(index))) continue;
        const id = ids[index];
        if (id !== undefined) found.add(id);
      }
    }
    return found;
  }

  async snapshot(maxChars: number, view: BrowserView, signal: AbortSignal) {
    const root = view.ref === undefined ? undefined : this.node(view.ref);
    const wanted = view.frame === undefined ? undefined : await this.frame(view.frame, signal);
    const frames = wanted ? [wanted] : await this.frames(signal);
    const clickable = new Map<string | undefined, Promise<Set<number> | undefined>>();
    const reacting = (session: string | undefined) => {
      let found = clickable.get(session);
      if (!found) {
        found = this.clickable(session, signal).catch((error: unknown) => {
          if (error instanceof BrowserError || signal.aborted) throw error;
          // Role-based controls remain usable without this extra signal.
          return undefined;
        });
        clickable.set(session, found);
      }
      return found;
    };
    const parts = await Promise.all(
      frames.map(async (frame): Promise<SnapshotFrame> => {
        const main = frame.id === this.mainFrame;
        const address = frame.readable
          ? redactUrl(frame.url)
          : `${originNeedingApproval(frame.url) ?? ""} (needs approval to read)`;
        const heading = `${frame.name ? `${JSON.stringify(clip(frame.name, 100))} ` : ""}[${frame.label}] ${clip(address, 300)}`;
        const { session } = frame;
        const part = { ...(main ? {} : { title: heading }), ...(session ? { session } : {}) };
        if (!frame.readable) return { ...part, nodes: [] };
        try {
          const [{ nodes }, found] = await Promise.all([
            this.send<{ nodes: AxNode[] }>(
              "Accessibility.getFullAXTree",
              main ? {} : { frameId: frame.id },
              signal,
              session,
            ),
            reacting(session),
          ]);
          return { ...part, nodes, ...(found ? { clickable: found } : {}) };
        } catch (error) {
          if (main || error instanceof BrowserError || signal.aborted) throw error;
          return { title: `${heading} (not readable)`, nodes: [] };
        }
      }),
    );
    const rendered = renderSnapshot(parts, this.refs, {
      maxChars,
      ...(root ? { root } : {}),
      ...(view.interactive ? { interactive: true } : {}),
      ...(view.depth === undefined ? {} : { depth: view.depth }),
      ...(view.find ? { find: view.find } : {}),
    });
    if (root && !rendered.text) await this.object(root, signal);
    return rendered;
  }

  private async paint(signal: AbortSignal) {
    // The host captures the last painted frame; two frames later it includes every earlier change.
    await this.send(
      "Runtime.evaluate",
      {
        expression: `new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
          setTimeout(resolve, ${FRAME_TIMEOUT_MS}, true);
        })`,
        returnByValue: true,
        awaitPromise: true,
      },
      signal,
    );
  }

  /** Give the page a window of this size until `restoreScreen`. */
  private async resizeScreen(size: { width: number; height: number }, signal: AbortSignal) {
    const mobile = emulatedScreen(this.emulation)?.mobile ?? false;
    this.resizing = true;
    await this.send(
      "Emulation.setDeviceMetricsOverride",
      { ...size, deviceScaleFactor: 1, mobile },
      signal,
    );
  }

  private async restoreScreen() {
    this.resizing = false;
    if (emulatedScreen(this.emulation))
      await this.cdp.send(...screenCommand(this.emulation, this.scale)).catch(() => {});
    else await this.realSize();
  }

  /** A picture taken while the tab changes size can still show the size it had before. */
  private async capture(view: { width: number; height: number }, signal: AbortSignal) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const encode = await this.tab.capture();
      this.assertUsable(signal);
      const taken = jpegSize(encode({ width: 400, quality: 1 }));
      if (!taken) break;
      const expected = (400 * view.height) / view.width;
      if (Math.abs(taken.height - expected) <= Math.max(2, expected * 0.02)) return encode;
      await this.paint(signal);
    }
    throw new BrowserError("unavailable", "页面尺寸正在变化，没有得到完整的截图，请重试");
  }

  /** Capture at one image pixel per CSS pixel, or smaller to respect the limits. */
  async screenshot(limits: BrowserImageLimits, signal: AbortSignal) {
    const metrics = async () =>
      this.send<{
        cssVisualViewport: { clientWidth: number; clientHeight: number };
        cssLayoutViewport: { clientWidth: number };
        cssContentSize: { height: number };
      }>("Page.getLayoutMetrics", {}, signal);
    const { area } = limits;
    const { cssVisualViewport, cssLayoutViewport, cssContentSize } = await metrics();
    let view = { width: cssVisualViewport.clientWidth, height: cssVisualViewport.clientHeight };
    if (view.width < 1 || view.height < 1)
      throw new BrowserError("unavailable", "页面没有可截图的区域");
    const screen = emulatedScreen(this.emulation);
    const width = screen?.width || Math.round(view.width);
    const maxHeight = Math.min(CAPTURE_HEIGHT, Math.floor(CAPTURE_PIXELS / width));
    let resized = false;
    let truncated = false;
    const enlarge = async (height: number) => {
      truncated = height > maxHeight;
      resized = true;
      await this.resizeScreen({ width, height: Math.min(height, maxHeight) }, signal);
      await this.paint(signal);
      const { cssVisualViewport: now } = await metrics();
      view = { width: now.clientWidth, height: now.clientHeight };
    };
    try {
      let crop: { x: number; y: number; width: number; height: number } | undefined;
      if (area === "page") {
        // A phone shows a wide page scaled down, so its height on the screen is smaller too.
        const shown = width / (cssLayoutViewport.clientWidth || width);
        await this.callPage(HEIGHTS.remember, [], signal);
        await enlarge(Math.ceil(cssContentSize.height * shown));
        const { cssContentSize: grown } = await metrics();
        if (grown.height > cssContentSize.height + 1) {
          await this.callPage(HEIGHTS.keep, [], signal);
          const { cssContentSize: kept } = await metrics();
          await enlarge(Math.ceil(kept.height * shown));
        }
      } else if (area) {
        const node = this.node(area.ref);
        let box = await this.box(node, area.ref, signal);
        if (box.height > view.height) {
          await enlarge(Math.ceil(box.height));
          box = await this.box(node, area.ref, signal);
        }
        const left = Math.max(0, box.x);
        const top = Math.max(0, box.y);
        const right = Math.min(view.width, box.x + box.width);
        const bottom = Math.min(view.height, box.y + box.height);
        if (right - left < 1 || bottom - top < 1)
          throw new BrowserError("unsupported_action", `元素 ${area.ref} 当前不可见，无法截图`);
        crop = {
          x: left / view.width,
          y: top / view.height,
          width: (right - left) / view.width,
          height: (bottom - top) / view.height,
        };
      }
      await this.paint(signal);
      const encode = await this.capture(view, signal);
      const size = {
        width: view.width * (crop?.width ?? 1),
        height: view.height * (crop?.height ?? 1),
      };
      let scale = Math.min(
        1,
        (limits.maxWidth ?? Infinity) / size.width,
        (limits.maxHeight ?? Infinity) / size.height,
      );
      for (const quality of [80, 55, 30]) {
        const data = encode({
          width: Math.max(1, Math.round(size.width * scale)),
          quality,
          ...(crop ? { crop } : {}),
        });
        if (data.length <= (limits.maxBytes ?? 3_000_000)) {
          // Rounding decides the final size, so points are mapped with the encoded dimensions.
          const encoded = jpegSize(data);
          if (!encoded) throw new BrowserError("unavailable", "截图数据无效");
          const image: BrowserImage = { type: "image", data, mimeType: "image/jpeg" };
          return {
            image,
            truncated,
            // Only pixels of the visible part correspond to places that can be clicked.
            ...(area
              ? {}
              : { scale: { x: encoded.width / size.width, y: encoded.height / size.height } }),
          };
        }
        scale *= 0.75;
      }
      throw new BrowserError("unavailable", "截图超过当前模型的大小限制");
    } finally {
      if (area === "page" && !this.closed && !this.dialog)
        await this.callPage(HEIGHTS.restore, [], signal).catch(() => {});
      if (resized) await this.restoreScreen();
    }
  }

  /** Where a cross-site frame starts in the page, scrolled into view. */
  private async frameOffset(
    session: string | undefined,
    signal: AbortSignal,
  ): Promise<BrowserPoint & { owner?: NodeRef }> {
    const child = session === undefined ? undefined : this.frameSessions.children.get(session);
    if (!session) return { x: 0, y: 0 };
    if (!child) throw new BrowserError("stale_ref", "该 iframe 已从页面移除，请重新观察");
    const parent = await this.frameOffset(child.parent, signal);
    const { backendNodeId } = await this.send<{ backendNodeId: number }>(
      "DOM.getFrameOwner",
      { frameId: child.frameId },
      signal,
      child.parent,
    );
    const { model } = await this.send<{ model: { content: number[] } }>(
      "DOM.getBoxModel",
      { backendNodeId },
      signal,
      child.parent,
    );
    return {
      x: parent.x + model.content[0]!,
      y: parent.y + model.content[1]!,
      owner: { id: backendNodeId, ...(child.parent ? { session: child.parent } : {}) },
    };
  }

  /** The element's boxes in coordinates of the whole page view. */
  private async quads(node: NodeRef, signal: AbortSignal) {
    const { quads } = await this.send<{ quads?: number[][] }>(
      "DOM.getContentQuads",
      { backendNodeId: node.id },
      signal,
      node.session,
    );
    const offset = await this.frameOffset(node.session, signal);
    return (quads ?? []).map((quad) =>
      quad.map((value, index) => value + (index % 2 ? offset.y : offset.x)),
    );
  }

  /**
   * Dragging goes through the page, which finds a cross-site frame by where it was last drawn, and
   * Chromium drops input for a frame that moved a moment ago. Background tabs are drawn on request.
   */
  private async steady(signal: AbortSignal) {
    await this.paint(signal);
    await this.tab.capture().catch(() => {});
    await this.until(() => Boolean(this.dialog), FRAME_STEADY_MS, signal);
  }

  private async reveal(node: NodeRef, signal: AbortSignal) {
    // The frame first: scrolling inside it does not bring the frame itself into view.
    const { owner } = await this.frameOffset(node.session, signal);
    if (owner) await this.reveal(owner, signal);
    await this.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node.id }, signal, node.session);
  }

  private async box(node: NodeRef, ref: string, signal: AbortSignal) {
    await this.object(node, signal);
    try {
      await this.reveal(node, signal);
      const points = (await this.quads(node, signal)).flat();
      const xs = points.filter((_value, index) => index % 2 === 0);
      const ys = points.filter((_value, index) => index % 2 === 1);
      if (points.length) {
        const x = Math.min(...xs);
        const y = Math.min(...ys);
        return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
      }
    } catch (error) {
      if (error instanceof BrowserError || signal.aborted) throw error;
    }
    throw new BrowserError("unsupported_action", `元素 ${ref} 当前不可见，无法截图`);
  }

  private node(ref: string) {
    const node = this.refs.node(ref);
    if (node === undefined) throw new BrowserError("stale_ref", `找不到元素 ${ref}，请重新观察`);
    return node;
  }

  /** Scroll the element into view and return a point on it that really receives the pointer. */
  private async locate(ref: string, signal: AbortSignal, scroll = true): Promise<Target> {
    const node = this.node(ref);
    await this.object(node, signal);
    try {
      if (scroll) await this.reveal(node, signal);
    } catch (error) {
      if (error instanceof BrowserError || signal.aborted) throw error;
    }
    const deadline = Date.now() + ANIMATION_MS;
    let before: string | undefined;
    for (;;) {
      const quads = await this.quads(node, signal).catch((error: unknown) => {
        if (error instanceof BrowserError || signal.aborted) throw error;
        return [];
      });
      const place = quads.flat().map(Math.round).join();
      const late = Date.now() >= deadline;
      // A dialog sliding in would have moved away, or still be covered, when the click arrives.
      if (place === before || late) {
        const found = await this.reachable(node, quads, signal);
        if (typeof found === "object") return found;
        if (late)
          throw found === undefined
            ? new BrowserError("unsupported_action", `元素 ${ref} 当前不可见，无法操作`)
            : new BrowserError(
                "target_obscured",
                `元素 ${ref} 被 ${found || "其他内容"} 遮挡，没有发送操作`,
              );
        await this.until(() => Boolean(this.dialog), 100, signal);
      }
      before = place;
      await this.paint(signal);
    }
  }

  /** A point where the element receives the pointer, what covers it, or undefined without a box. */
  private async reachable(node: NodeRef, quads: readonly number[][], signal: AbortSignal) {
    const centers = quads
      .map((q) => ({
        x: (q[0]! + q[2]! + q[4]! + q[6]!) / 4,
        y: (q[1]! + q[3]! + q[5]! + q[7]!) / 4,
        area: Math.abs((q[4]! - q[0]!) * (q[5]! - q[1]!)),
      }))
      .filter(({ area }) => area >= 1);
    if (!centers.length) return undefined;
    let covering = "";
    // A wrapped link has several boxes; one of them being covered does not make it unreachable.
    for (const { x, y } of centers.slice(0, 4)) {
      const hit = await this.hit(node, { x, y }, signal);
      if (hit === true) {
        const { session } = node;
        if (!session) return { x, y };
        const offset = await this.frameOffset(session, signal);
        return { x, y, inFrame: { session, x: x - offset.x, y: y - offset.y } };
      }
      covering ||= hit;
    }
    return covering;
  }

  /** Show the user which control is used when no mouse event does. */
  private async pointAt(node: NodeRef, signal: AbortSignal) {
    if (!this.pointer) return;
    const [quad] = await this.quads(node, signal).catch((error: unknown) => {
      if (error instanceof BrowserError || signal.aborted) throw error;
      return [];
    });
    if (quad)
      this.pointer(
        this.drawn({ x: (quad[0]! + quad[4]!) / 2, y: (quad[1]! + quad[5]!) / 2 }),
        "move",
      );
  }

  private async hit(
    node: NodeRef,
    point: BrowserPoint,
    signal: AbortSignal,
  ): Promise<true | string> {
    const { session } = node;
    const offset = await this.frameOffset(session, signal);
    if (offset.owner) {
      // What covers the frame also covers everything in it.
      const outer = await this.hit(offset.owner, point, signal);
      if (outer !== true) return outer;
    }
    let hit: number;
    try {
      // This command alone counts from the start of the document, not of the visible part.
      const { cssLayoutViewport: scrolled } = await this.send<{
        cssLayoutViewport: { pageX: number; pageY: number };
      }>("Page.getLayoutMetrics", {}, signal, session);
      ({ backendNodeId: hit } = await this.send<{ backendNodeId: number }>(
        "DOM.getNodeForLocation",
        {
          x: Math.floor(point.x - offset.x + scrolled.pageX),
          y: Math.floor(point.y - offset.y + scrolled.pageY),
        },
        signal,
        session,
      ));
    } catch (error) {
      if (error instanceof BrowserError || signal.aborted) throw error;
      return "页面可视区域外的内容";
    }
    if (hit === node.id) return true;
    const reply = await this.send<EvaluateReply>(
      "Runtime.callFunctionOn",
      {
        objectId: await this.object(node, signal),
        // A decoration drawn with ::before or ::after is hit as a CSSPseudoElement of its element.
        functionDeclaration: `function (hit) {
          while (hit && !hit.nodeType) hit = hit.element;
          if (!hit) return "?";
          for (let n = hit; n; n = n.parentNode ?? n.host) if (n === this) return "";
          const element = hit.nodeType === 1 ? hit : hit.parentElement;
          if (element?.closest("label")?.control === this) return "";
          if (!element) return "?";
          const label = (element.getAttribute("aria-label") || element.textContent || "").trim().slice(0, 40);
          return element.tagName.toLowerCase() + (element.id ? "#" + element.id : "") + (label ? " “" + label + "”" : "");
        }`,
        arguments: [
          { objectId: await this.object({ id: hit, ...(session ? { session } : {}) }, signal) },
        ],
        returnByValue: true,
      },
      signal,
      session,
    );
    const covering = text(reply.result.value);
    return reply.exceptionDetails || covering ? covering : true;
  }

  private async mouse(
    type: "mouseMoved" | "mousePressed" | "mouseReleased",
    point: Target,
    options: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    this.assertUsable(signal);
    const drawn = this.drawn(point);
    this.pointer?.(drawn, type === "mouseMoved" ? "move" : type === "mousePressed" ? "down" : "up");
    const { inFrame } = point;
    // Sent through the page, the event could reach whatever was drawn there before a scroll.
    await this.send(
      "Input.dispatchMouseEvent",
      { type, ...(inFrame ? { x: inFrame.x, y: inFrame.y } : drawn), ...options },
      signal,
      inFrame?.session,
    );
  }

  private async click(
    point: Target,
    options: { button?: string; count?: number; modifiers?: number },
    signal: AbortSignal,
  ) {
    const { button = "left", count = 1, modifiers = 0 } = options;
    await this.mouse("mouseMoved", point, { modifiers }, signal);
    for (let clickCount = 1; clickCount <= count; clickCount++) {
      const press = { button, clickCount, modifiers };
      await this.mouse("mousePressed", point, press, signal);
      await this.mouse("mouseReleased", point, press, signal);
    }
  }

  private async press(keys: readonly string[], signal: AbortSignal) {
    const chord = normalizeKeyChord(keys);
    const held: (typeof chord.modifiers)[number][] = [];
    let mask = 0;
    const event = (type: string, key: (typeof held)[number], extra = {}) =>
      this.cdp.send("Input.dispatchKeyEvent", {
        type,
        modifiers: mask,
        key: key.key,
        code: key.code,
        windowsVirtualKeyCode: key.windowsVirtualKeyCode,
        ...extra,
      });
    try {
      for (const key of chord.modifiers) {
        mask |= modifiersBitmask([key.modifier!]);
        held.push(key);
        await this.race(event("rawKeyDown", key), signal);
      }
      for (const key of chord.actionKeys) {
        const command = this.mac ? macEditingCommand(key.key, chord.modifierMask) : undefined;
        held.push(key);
        await this.race(
          event(key.text ? "keyDown" : "rawKeyDown", key, {
            ...(key.text ? { text: key.text } : {}),
            ...(command ? { commands: [command] } : {}),
          }),
          signal,
        );
      }
    } finally {
      // Keys never stay held in the page, even when a dialog or a stop interrupts the chord.
      for (const key of held.reverse()) {
        if (key.modifier) mask &= ~modifiersBitmask([key.modifier]);
        const released = event("keyUp", key);
        released.catch(() => {});
        if (!this.dialog && !this.closed && !signal.aborted) await this.race(released, signal);
      }
    }
  }

  private async race<T>(reply: Promise<T>, signal: AbortSignal) {
    reply.catch(() => {});
    let finished = false;
    const settled = () => {
      finished = true;
      this.notify();
    };
    reply.then(settled, settled);
    await this.until(() => finished || Boolean(this.dialog), SCRIPT_TIMEOUT_MS, signal);
    if (!finished) this.assertUsable(signal);
    if (!finished) throw new BrowserError("timeout", "页面没有响应输入");
    return reply;
  }

  /** The element, or the control a label stands for. */
  private async control(ref: string, signal: AbortSignal) {
    const node = this.node(ref);
    const { result } = await this.send<EvaluateReply>(
      "Runtime.callFunctionOn",
      {
        objectId: await this.object(node, signal),
        functionDeclaration: `function () { return this.tagName === "LABEL" ? this.control : null; }`,
      },
      signal,
      node.session,
    );
    if (!result.objectId) return node;
    const { node: found } = await this.send<{ node: { backendNodeId: number } }>(
      "DOM.describeNode",
      { objectId: result.objectId },
      signal,
      node.session,
    );
    return { ...node, id: found.backendNodeId };
  }

  private async focus(ref: string, signal: AbortSignal) {
    const node = await this.control(ref, signal);
    const state = await this.callElement<string>(
      node,
      `function () {
        if (this.disabled || this.getAttribute("aria-disabled") === "true") return "disabled";
        if (this.readOnly) return "readonly";
        const editable = this.isContentEditable || this.tagName === "TEXTAREA" ||
          (this.tagName === "INPUT" && !["button","checkbox","file","hidden","image","radio","reset","submit"].includes(this.type));
        return editable ? "" : "other"; }`,
      [],
      signal,
    );
    if (state === "disabled" || state === "readonly")
      throw new BrowserError(
        "unsupported_action",
        `元素 ${ref} ${state === "disabled" ? "已禁用" : "是只读的"}`,
      );
    if (state)
      throw new BrowserError(
        "unsupported_action",
        `元素 ${ref} 不能输入文本。请选择页面树中的输入框，或先点击它再重新观察`,
      );
    try {
      await this.send("DOM.focus", { backendNodeId: node.id }, signal, node.session);
    } catch (error) {
      if (error instanceof BrowserError || signal.aborted) throw error;
      throw new BrowserError("unsupported_action", `元素 ${ref} 当前无法获得焦点`);
    }
    await this.pointAt(node, signal);
    return node;
  }

  /**
   * Validates and resolves the target before anything is sent, then calls `begin` once the first
   * event is about to reach the page. Errors after that have an uncertain effect.
   */
  async input(
    input: BrowserInput & { point?: BrowserPoint },
    begin: () => void,
    signal: AbortSignal,
  ): Promise<BrowserVerification> {
    const unverified: BrowserVerification = { status: "unverified" };
    const compare = (expected: string, actual: string): BrowserVerification =>
      expected === actual
        ? { status: "satisfied" }
        : { status: "unsatisfied", actual: clip(actual, 300) };
    switch (input.action) {
      case "click": {
        const modifiers = modifiersBitmask(input.modifiers?.map(normalizeModifier));
        if (input.ref !== undefined) {
          const kind = await this.callElement<string>(
            this.node(input.ref),
            `function () { const e = this.tagName === "LABEL" ? this.control ?? this : this;
              return e.tagName === "INPUT" && e.type === "file" ? "file" : e.tagName === "SELECT" && !e.multiple && e.size < 2 ? "select" : e.disabled ? "disabled" : ""; }`,
            [],
            signal,
          );
          // Both open native UI in front of the user that the page cannot control.
          if (kind === "file")
            throw new BrowserError(
              "unsupported_action",
              "文件输入框请用 upload 提供工作区中的文件",
            );
          if (kind === "select")
            throw new BrowserError("unsupported_action", "下拉列表请用 select 选择选项");
          if (kind === "disabled")
            throw new BrowserError("unsupported_action", `元素 ${input.ref} 已禁用`);
        }
        const point = input.point ?? (await this.locate(input.ref!, signal));
        begin();
        await this.click(point, { button: input.button, count: input.count, modifiers }, signal);
        return unverified;
      }
      case "hover": {
        const point = input.point ?? (await this.locate(input.ref!, signal));
        begin();
        await this.mouse("mouseMoved", point, {}, signal);
        return unverified;
      }
      case "scroll": {
        if (input.ref !== undefined && !input.deltaX && !input.deltaY) {
          const node = this.node(input.ref);
          await this.object(node, signal);
          begin();
          await this.send(
            "DOM.scrollIntoViewIfNeeded",
            { backendNodeId: node.id },
            signal,
            node.session,
          );
          return unverified;
        }
        const { viewport } = await this.state(signal);
        const point =
          input.point ??
          (input.ref === undefined
            ? { x: viewport.width / 2, y: viewport.height / 2 }
            : await this.locate(input.ref, signal));
        begin();
        await this.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseWheel",
            ...this.drawn(point),
            deltaX: input.deltaX ?? 0,
            deltaY: input.deltaY ?? 0,
          },
          signal,
        );
        return unverified;
      }
      case "fill": {
        const node = await this.focus(input.ref, signal);
        begin();
        const typed = await this.callElement<boolean>(
          node,
          `function (value) {
            if (this.tagName === "INPUT" && ["color","date","datetime-local","month","range","time","week"].includes(this.type)) {
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(this, value);
              this.dispatchEvent(new Event("input", { bubbles: true }));
              this.dispatchEvent(new Event("change", { bubbles: true }));
              return false;
            }
            if (this.select) this.select();
            else getSelection().selectAllChildren(this);
            return true; }`,
          [input.text],
          signal,
        );
        if (typed) {
          if (input.text) await this.send("Input.insertText", { text: input.text }, signal);
          else await this.press(["Backspace"], signal);
        }
        const actual = await this.callElement<string>(
          node,
          `function () { return this.isContentEditable ? this.innerText : this.value; }`,
          [],
          signal,
        );
        const normalize = (value: string) => value.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
        const verification = compare(normalize(input.text), normalize(actual));
        // Submitting a value the page changed or rejected would act on the wrong input.
        if (input.enter && verification.status === "satisfied") await this.press(["Enter"], signal);
        return verification;
      }
      case "type": {
        if (input.ref !== undefined) await this.focus(input.ref, signal);
        begin();
        if (input.text) await this.send("Input.insertText", { text: input.text }, signal);
        if (input.enter) await this.press(["Enter"], signal);
        return unverified;
      }
      case "press": {
        normalizeKeyChord(input.keys);
        begin();
        await this.press(input.keys, signal);
        return unverified;
      }
      case "select": {
        const node = await this.control(input.ref, signal);
        const found = await this.callElement<{
          error?: "other" | "single";
          missing?: string;
          options: string[];
          indexes: number[];
          same?: boolean;
        }>(
          node,
          `function (wanted) {
            if (this.tagName !== "SELECT") return { error: "other", options: [], indexes: [] };
            const options = [...this.options].filter((o) => !o.disabled);
            const labels = options.slice(0, 30).map((o) => o.label.trim());
            if (!this.multiple && wanted.length !== 1) return { error: "single", options: labels, indexes: [] };
            const indexes = [];
            for (const value of wanted) {
              const match = options.find((o) => o.label.trim() === value.trim()) ?? options.find((o) => o.value === value);
              if (!match) return { missing: value, options: labels, indexes: [] };
              indexes.push(match.index);
            }
            return { options: labels, indexes, same: [...this.options].every((o) => o.selected === indexes.includes(o.index)) }; }`,
          [input.values],
          signal,
        );
        if (found.error === "other")
          throw new BrowserError(
            "unsupported_action",
            `元素 ${input.ref} 不是原生下拉列表，请点击它展开，再点击选项`,
          );
        if (found.error || found.missing !== undefined)
          throw new BrowserError(
            "invalid_input",
            `${found.error ? "该列表只能选择一项" : `没有选项“${found.missing}”`}。可选：${found.options.join("、")}`,
          );
        if (found.same) return { status: "satisfied", noOp: true };
        begin();
        const selected = await this.callElement<boolean>(
          node,
          `function (indexes) {
            const state = () => [...this.options].every((o) => o.selected === indexes.includes(o.index));
            this.focus();
            if (this.multiple) for (const o of this.options) o.selected = indexes.includes(o.index);
            else this.selectedIndex = indexes[0];
            this.dispatchEvent(new Event("input", { bubbles: true }));
            this.dispatchEvent(new Event("change", { bubbles: true }));
            return state(); }`,
          [found.indexes],
          signal,
        );
        return { status: selected ? "satisfied" : "unsatisfied" };
      }
      case "fill_form":
        return this.fillForm(input.fields, begin, signal);
      case "drag":
        return this.drag(input.from, input.to, begin, signal);
      case "drop": {
        const point = await this.locate(input.ref, signal);
        if (point.inFrame) await this.steady(signal);
        begin();
        await this.dropData(
          point,
          { items: [], files: [...input.files], dragOperationsMask: 1 },
          signal,
        );
        return unverified;
      }
      case "upload":
        return this.upload(input.ref, input.files, begin, signal);
      case "check": {
        const node = this.node(input.ref);
        const read = () =>
          this.callElement<boolean | null>(
            node,
            `function () { const e = this.tagName === "LABEL" ? this.control ?? this : this;
              if (e.tagName === "INPUT" && ["checkbox","radio"].includes(e.type)) return e.checked;
              const state = e.getAttribute("aria-checked") ?? e.getAttribute("aria-pressed");
              return state === null ? null : state === "true"; }`,
            [],
            signal,
          );
        const before = await read();
        if (before === null)
          throw new BrowserError("unsupported_action", `元素 ${input.ref} 没有勾选状态`);
        if (before === input.state) return { status: "satisfied", noOp: true };
        const point = await this.locate(input.ref, signal);
        begin();
        await this.click(point, {}, signal);
        await this.settle(signal);
        return compare(String(input.state), String(await read()));
      }
    }
  }

  private async fillForm(
    fields: readonly BrowserField[],
    begin: () => void,
    signal: AbortSignal,
  ): Promise<BrowserVerification> {
    // A wrong ref in the last field must not leave a half-filled form.
    for (const { ref } of fields) await this.object(this.node(ref), signal);
    let begun = false;
    const once = () => {
      if (!begun) begin();
      begun = true;
    };
    let changed = false;
    for (const { ref, text: value, values, state } of fields) {
      const result = await this.input(
        value !== undefined
          ? { action: "fill", ref, text: value }
          : values
            ? { action: "select", ref, values }
            : { action: "check", ref, state: state! },
        once,
        signal,
      );
      changed ||= !result.noOp;
      if (result.status !== "satisfied")
        return { ...result, actual: `${ref}: ${result.actual ?? "not accepted"}` };
    }
    return { status: "satisfied", ...(changed ? {} : { noOp: true }) };
  }

  /** Drag events, unlike the mouse, use the page's own coordinates even when it is drawn smaller. */
  private async dropData(point: BrowserPoint, data: unknown, signal: AbortSignal) {
    for (const type of ["dragEnter", "dragOver", "drop"])
      await this.send("Input.dispatchDragEvent", { type, x: point.x, y: point.y, data }, signal);
  }

  private async drag(
    from: { ref?: string; point?: BrowserPoint },
    to: { ref?: string; point?: BrowserPoint },
    begin: () => void,
    signal: AbortSignal,
  ): Promise<BrowserVerification> {
    // Showing the source last can move the target, which then must still be in view.
    if (to.ref !== undefined) await this.locate(to.ref, signal);
    const source: Target = from.point ?? (await this.locate(from.ref!, signal));
    const end: Target = to.point ?? (await this.locate(to.ref!, signal, false));
    if (source.inFrame || end.inFrame) await this.steady(signal);
    const start = { x: source.x, y: source.y };
    const held = { button: "left", buttons: 1, clickCount: 1 };
    this.dragData = undefined;
    // Chromium would otherwise hand the drag to the operating system and the user's own pointer.
    await this.send("Input.setInterceptDrags", { enabled: true }, signal);
    let pressed = false;
    try {
      begin();
      await this.mouse("mouseMoved", start, {}, signal);
      pressed = true;
      await this.mouse("mousePressed", start, held, signal);
      const at = (part: number) => ({
        x: start.x + (end.x - start.x) * part,
        y: start.y + (end.y - start.y) * part,
      });
      await this.mouse("mouseMoved", at(0.1), held, signal);
      await this.mouse("mouseMoved", at(0.2), held, signal);
      await this.until(() => this.dragData !== undefined, DRAG_START_MS, signal);
      if (this.dragData === undefined)
        for (let step = 3; step <= 10; step++) {
          await this.mouse("mouseMoved", at(step / 10), held, signal);
          // Sortable lists react to frames, not to single events.
          await this.until(() => Boolean(this.dialog), 16, signal);
        }
      else {
        this.pointer?.(this.drawn(end), "move");
        await this.dropData(end, this.dragData, signal);
      }
      pressed = false;
      await this.mouse("mouseReleased", { x: end.x, y: end.y }, { ...held, buttons: 0 }, signal);
    } finally {
      if (pressed && !this.closed)
        this.cdp
          .send("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            ...this.drawn(start),
            button: "left",
          })
          .catch(() => {});
      if (!this.closed)
        this.cdp.send("Input.setInterceptDrags", { enabled: false }).catch(() => {});
    }
    return { status: "unverified" };
  }

  private async upload(
    ref: string,
    files: readonly string[],
    begin: () => void,
    signal: AbortSignal,
  ): Promise<BrowserVerification> {
    const target = this.node(ref);
    const input = `const e = this.tagName === "LABEL" ? this.control ?? this : this; const file = e.tagName === "INPUT" && e.type === "file";`;
    const kind = await this.callElement<string>(
      target,
      `function () { ${input} return !file ? "other" : e.disabled ? "disabled" : e.multiple ? "multiple" : "single"; }`,
      [],
      signal,
    );
    if (kind === "disabled") throw new BrowserError("unsupported_action", `元素 ${ref} 已禁用`);
    const tooMany = () => new BrowserError("invalid_input", "该输入框一次只接受一个文件");
    if (kind === "single" && files.length > 1) throw tooMany();
    if (kind !== "other") {
      begin();
      const objectId = await this.object(target, signal);
      const { result } = await this.send<EvaluateReply>(
        "Runtime.callFunctionOn",
        { objectId, functionDeclaration: `function () { ${input} return e; }` },
        signal,
        target.session,
      );
      await this.send(
        "DOM.setFileInputFiles",
        { objectId: result.objectId, files: [...files] },
        signal,
        target.session,
      );
      return { status: "satisfied" };
    }
    // Most pages hide the real input behind a styled button, which only asks for files when used.
    const point = await this.locate(ref, signal);
    begin();
    this.chooser = undefined;
    await this.click(point, {}, signal);
    await this.until(() => this.chooser !== undefined, 2000, signal);
    const { chooser } = this as { chooser?: PageDriver["chooser"] };
    if (!chooser)
      throw new BrowserError(
        "unsupported_action",
        `点击 ${ref} 后页面没有要求选择文件，请换一个元素，或用 drop 把文件拖到上传区域`,
        { applied: "yes" },
      );
    this.chooser = undefined;
    if (files.length > 1 && !chooser.multiple) throw tooMany();
    await this.send(
      "DOM.setFileInputFiles",
      { backendNodeId: chooser.id, files: [...files] },
      signal,
      chooser.session,
    );
    return { status: "satisfied" };
  }

  /** The script is an expression or statements; with a ref it may also be a function of the element. */
  async evaluate(
    script: string,
    target: { frame?: string; ref?: string },
    maxChars: number,
    signal: AbortSignal,
  ) {
    const node = target.ref === undefined ? undefined : this.node(target.ref);
    const objectId = node && (await this.object(node, signal));
    const frame = target.frame === undefined ? undefined : await this.frame(target.frame, signal);
    const context = this.contextOf(frame);
    const run = (inFunction: boolean) =>
      node
        ? this.send<EvaluateReply>(
            "Runtime.callFunctionOn",
            {
              objectId,
              functionDeclaration: inFunction
                ? `async function (element) {\n${script}\n}`
                : `async function (element) { const value = await (${script.trim().replace(/;$/, "")}\n); return typeof value === "function" ? value.call(this, this) : value; }`,
              arguments: [{ objectId }],
              awaitPromise: true,
              returnByValue: true,
              userGesture: true,
            },
            signal,
            node.session,
          )
        : this.send<EvaluateReply>(
            "Runtime.evaluate",
            {
              expression: inFunction ? `(async () => {\n${script}\n})()` : script,
              awaitPromise: true,
              replMode: true,
              userGesture: true,
              timeout: SCRIPT_TIMEOUT_MS,
              ...context,
            },
            signal,
            frame?.session,
          ).then((first) =>
            // Declarations stay reusable in this mode, but a returned promise is not awaited.
            first.exceptionDetails || !first.result.objectId
              ? first
              : this.send<EvaluateReply>(
                  "Runtime.callFunctionOn",
                  {
                    objectId: first.result.objectId,
                    functionDeclaration: "function () { return this; }",
                    awaitPromise: true,
                    returnByValue: true,
                  },
                  signal,
                  frame?.session,
                ),
          );
    const reply = await run(false)
      .then((first) => {
        const { exception, stackTrace } = first.exceptionDetails ?? {};
        // Statements do not parse where an element script expects an expression.
        const statements = node && exception?.className === "SyntaxError" && !stackTrace;
        return needsFunction(first) || statements ? run(true) : first;
      })
      .catch((error: unknown) => {
        if (error instanceof BrowserError || signal.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new BrowserError("eval_failed", clip(message), { applied: "unknown" });
      });
    if (reply.exceptionDetails)
      throw new BrowserError(
        "eval_failed",
        clip(describe(reply.exceptionDetails.exception ?? {}) || reply.exceptionDetails.text || ""),
        { applied: "unknown" },
      );
    const { value: result } = reply.result;
    const value =
      result === undefined
        ? describe(reply.result)
        : typeof result === "string"
          ? result
          : JSON.stringify(result);
    return {
      value: value.slice(0, maxChars),
      ...(value.length > maxChars ? { valueTruncated: true } : {}),
    };
  }

  private async holds(condition: BrowserCondition, signal: AbortSignal): Promise<boolean> {
    switch (condition.kind) {
      case "delay":
        return false;
      case "loaded":
        return !this.loading;
      case "url":
        return urlMatches(condition.text, (await this.state(signal)).url);
      case "ref": {
        const node = this.node(condition.ref);
        const visible = await this.callElement<boolean>(
          node,
          `function () { return this.isConnected && this.checkVisibility(); }`,
          [],
          signal,
        ).catch((error: unknown) => {
          if (error instanceof BrowserError && error.code === "stale_ref") return false;
          throw error;
        });
        return visible !== Boolean(condition.gone);
      }
      case "text":
      case "selector": {
        const frames =
          condition.frame === undefined
            ? (await this.frames(signal)).filter(({ readable }) => readable)
            : [await this.frame(condition.frame, signal)];
        const wanted =
          condition.kind === "text" ? condition.text.replace(/\s+/g, " ") : condition.selector;
        let present = false;
        for (const frame of frames) {
          const main = frame.id === this.mainFrame;
          if (!main && this.frameSessions.context(frame) === undefined) continue;
          const found = await this.callPage<boolean | "invalid">(
            `(kind, wanted) => {
              if (kind === "text") return (document.body?.innerText ?? "").replace(/\\s+/g, " ").includes(wanted);
              try { return [...document.querySelectorAll(wanted)].some((element) => element.checkVisibility()); } catch { return "invalid"; } }`,
            [condition.kind, wanted],
            signal,
            frame,
          );
          if (found === "invalid") throw new BrowserError("invalid_input", "CSS 选择器无效");
          present ||= found;
          if (present) break;
        }
        // An unloaded document has no content either; absence only counts once loading ended.
        return condition.gone ? !present && !this.loading : present;
      }
    }
  }

  async waitFor(condition: BrowserCondition, timeoutMs: number, signal: AbortSignal) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        if (await this.holds(condition, signal)) return true;
      } catch (error) {
        // The execution context disappears while the page moves to its next document.
        if (error instanceof BrowserError || signal.aborted) throw error;
      }
      const left = deadline - Date.now();
      if (left <= 0) return condition.kind === "delay";
      const pause = condition.kind === "delay" ? left : Math.min(200, left);
      await this.until(() => Boolean(this.dialog), pause, signal);
    }
  }

  async stopLoading(signal: AbortSignal) {
    await this.send("Page.stopLoading", {}, signal);
  }

  /** Load the page again without using anything cached. */
  async reloadFresh(signal: AbortSignal) {
    this.loading = true;
    await this.send("Page.reload", { ignoreCache: true }, signal);
  }

  async emulate(change: BrowserEmulation | undefined, signal: AbortSignal) {
    const next = change ? mergeEmulation(this.emulation, change) : {};
    if (emulatedScreen(next)) {
      this.present(next);
      await this.send(...screenCommand(next, this.scale), signal);
    } else if (emulatedScreen(this.emulation)) await this.realSize();
    // Kept before the rest is sent, so that a failure in the middle can still be reset.
    this.emulation = next;
    for (const [command, options] of emulationCommands(next)) {
      await this.send(command, options, signal);
      for (const session of this.frameSessions.children.keys())
        this.cdp.send(command, options, session).catch(() => {});
    }
    return next;
  }

  /** Add an answer for matching requests, or remove all of them. */
  async mock(route: BrowserRoute | undefined, signal: AbortSignal) {
    this.assertUsable(signal);
    this.routes = route
      ? [
          ...this.routes.filter(({ url, method }) => url !== route.url || method !== route.method),
          route,
        ]
      : [];
    await Promise.all(
      this.frameSessions.sessions().map((session) =>
        this.interceptRequests(session).catch((error: unknown) => {
          if (!session) throw error;
        }),
      ),
    );
    return this.routes;
  }

  async request(id: string, maxChars: number, signal: AbortSignal) {
    const entry = this.network.find(id);
    if (!entry) throw new BrowserError("invalid_input", `没有请求 ${id}，请先用 network 查看列表`);
    const { requestHeaders, responseHeaders, postData, mimeType, cdpId, session, finished } = entry;
    const detail = {
      id,
      method: entry.method,
      url: entry.url,
      type: entry.type,
      ...(entry.status === undefined ? {} : { status: entry.status }),
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.mocked ? { mocked: true } : {}),
      ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
      ...(mimeType ? { mimeType } : {}),
      requestHeaders: redactHeaders(requestHeaders),
      ...(responseHeaders ? { responseHeaders: redactHeaders(responseHeaders) } : {}),
      ...(postData ? { postData: clip(postData, maxChars) } : {}),
    };
    if (!finished || entry.error) return detail;
    try {
      const { body, base64Encoded } = await this.send<{ body: string; base64Encoded: boolean }>(
        "Network.getResponseBody",
        { requestId: cdpId },
        signal,
        session,
      );
      return base64Encoded
        ? { ...detail, bodyNote: `binary, ${Buffer.byteLength(body, "base64")} bytes` }
        : {
            ...detail,
            body: body.slice(0, maxChars),
            ...(body.length > maxChars ? { bodyTruncated: true } : {}),
          };
    } catch (error) {
      if (error instanceof BrowserError || signal.aborted) throw error;
      // Chromium drops bodies when the page moves on or they need too much memory.
      return { ...detail, bodyNote: "no longer available" };
    }
  }

  async audit(signal: AbortSignal) {
    return this.callPage<{ findings: unknown[]; metrics: Record<string, unknown> }>(
      AUDIT_SOURCE,
      [5],
      signal,
    );
  }
}

/** Width and height from the frame header of a base64 JPEG. */
export function jpegSize(base64: string): { width: number; height: number } | undefined {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return undefined;
  let offset = 2;
  while (offset + 9 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset++;
      continue;
    }
    // SOF0–SOF15 carry the size, except the table markers DHT, JPG and DAC in the same range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  return undefined;
}
