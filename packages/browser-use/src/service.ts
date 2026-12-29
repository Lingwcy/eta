import { randomUUID } from "node:crypto";
import { BrowserError } from "./protocol.ts";
import type {
  BrowserAccess,
  BrowserApplied,
  BrowserCondition,
  BrowserEmulation,
  BrowserFrame,
  BrowserHost,
  BrowserImageLimits,
  BrowserInput,
  BrowserLogEntry,
  BrowserObservation,
  BrowserPoint,
  BrowserResult,
  BrowserRoute,
  BrowserTab,
  BrowserTabInfo,
  BrowserView,
} from "./protocol.ts";
import type { BrowserActivity } from "./presentation.ts";
import { PageDriver } from "./page.ts";
import type { AnalysisQuery } from "./recording.ts";
import {
  assertUrlAllowed,
  browserUrl,
  originNeedingApproval,
  redactUrl,
  urlAllowed,
} from "./policy.ts";
import { snapshotUpdate } from "./snapshot.ts";

const interrupted = () => new BrowserError("user_interrupted", "用户停止了浏览器操作");

/** Identity is an instance per admitted run, never a reusable thread ID. */
export type BrowserOwner = { readonly active: () => boolean };
export interface BrowserCall {
  access: BrowserAccess;
  signal: AbortSignal;
  /** Where downloads and recordings of this run are kept. Without it neither is available. */
  directory?: string;
}
export interface BrowserReadOptions {
  image?: BrowserImageLimits;
  view?: BrowserView;
}
/**
 * The page an action is meant for. A frame id also proves that nothing was sent since the caller
 * read it; without one the tab's latest frame is used, whose refs still belong to its document.
 */
export type BrowserPlace = string | { frameId?: string; tabId?: string };

const OPERATION_TIMEOUT_MS = 45_000;
const SNAPSHOT_CHARS = 40_000;
const SCRIPT_CHARS = 20_000;
const BODY_CHARS = 20_000;
const LEVELS = ["debug", "info", "warning", "error"] as const;

type Session = {
  tab: BrowserTab;
  page: PageDriver;
  frame?: {
    id: string;
    document: number;
    /** Missing after a narrowed observation, which cannot be the base for an update. */
    snapshot?: string;
    /** Input was sent since: the frame only remains as the base for the next update. */
    consumed?: boolean;
    image?: { x: number; y: number };
  };
};
type Lease = {
  /** Names this control to the user interface. */
  id: string;
  /** Whether the user interface was told about it. */
  presented?: boolean;
  controller: AbortController;
  sessions: Map<string, Session>;
  directory?: string;
  current?: string;
  pending?: Promise<unknown>;
};

/**
 * Gives each admitted run exclusive use of the tabs it works in. Other runs and the user keep
 * using every other tab; releasing a run leaves its tabs open for the user.
 */
export class BrowserService {
  private readonly leases = new Map<BrowserOwner, Lease>();
  /** Tabs opened by an agent, the only ones an agent may close. */
  private readonly opened = new Set<string>();

  /** Runs the user stopped. They cannot take control again. */
  private readonly stopped = new WeakSet<BrowserOwner>();
  private readonly mac: boolean;
  private readonly activity?: (event: BrowserActivity) => void;

  constructor(
    private readonly host: BrowserHost,
    options: { mac?: boolean; activity?: (event: BrowserActivity) => void } = {},
  ) {
    this.mac = options.mac ?? process.platform === "darwin";
    this.activity = options.activity;
  }

  /** The user's stop. It ends browser control for the whole run, not only the current action. */
  async stop(id: string) {
    for (const [owner, lease] of this.leases)
      if (lease.id === id) {
        this.stopped.add(owner);
        await this.release(owner);
      }
  }

  async tabs(owner: BrowserOwner, call: BrowserCall) {
    return this.operate(owner, call, async (lease) =>
      this.host.tabs().map((tab): BrowserTabInfo & { current: boolean } => {
        const info = tab.info();
        const allowed = urlAllowed(info.url, call.access);
        return {
          ...info,
          current: tab.id === lease.current,
          // The path and title of an unapproved site are its content; the origin identifies it.
          url: allowed ? redactUrl(info.url) : originNeedingApproval(info.url)!,
          title: allowed ? info.title : "",
        };
      }),
    );
  }

  async open(owner: BrowserOwner, address: string, call: BrowserCall, read?: BrowserReadOptions) {
    const url = browserUrl(address).href;
    assertUrlAllowed(url, call.access);
    return this.operate(owner, call, async (lease, signal) => {
      const tab = await this.host.open(redactUrl(url), signal);
      this.opened.add(tab.id);
      return this.navigateTo(owner, lease, tab, () => tab.load(url), call.access, signal, read);
    });
  }

  async navigate(
    owner: BrowserOwner,
    target: { tabId?: string } & (
      | { url: string }
      | { history: "back" | "forward" | "reload"; fresh?: boolean }
    ),
    call: BrowserCall,
    read?: BrowserReadOptions,
  ) {
    const url = "url" in target ? browserUrl(target.url).href : undefined;
    if (url) assertUrlAllowed(url, call.access);
    return this.operate(owner, call, async (lease, signal) => {
      const tab = this.target(lease, target.tabId);
      return this.navigateTo(
        owner,
        lease,
        tab,
        (page) => {
          if (url) return tab.load(url);
          if ("history" in target && target.fresh) return page.reloadFresh(signal);
          if ("history" in target && !tab.history(target.history))
            throw new BrowserError("invalid_input", "没有可前往的历史页面");
        },
        call.access,
        signal,
        read,
      );
    });
  }

  private async navigateTo(
    owner: BrowserOwner,
    lease: Lease,
    tab: BrowserTab,
    start: (page: PageDriver) => Promise<void> | void,
    access: BrowserAccess,
    signal: AbortSignal,
    read?: BrowserReadOptions,
  ) {
    const session = await this.session(owner, lease, tab, signal);
    return session.page.operate(access, async () => {
      await session.page.navigate(() => start(session.page), signal);
      if (session.page.blocked)
        throw new BrowserError("approval_required", "该网址跳转到了未批准的网站，已停止跳转", {
          applied: "yes",
          url: session.page.blocked,
        });
      return this.read(session, access, signal, read);
    });
  }

  async observe(
    owner: BrowserOwner,
    tabId: string | undefined,
    call: BrowserCall,
    read?: BrowserReadOptions,
  ) {
    return this.operate(owner, call, async (lease, signal) => {
      const tab = this.target(lease, tabId);
      const { url } = tab.info();
      // Checked before attaching so an unapproved page is not touched at all.
      assertUrlAllowed(url, call.access);
      const session = await this.session(owner, lease, tab, signal);
      return session.page.operate(call.access, () => this.read(session, call.access, signal, read));
    });
  }

  async input(
    owner: BrowserOwner,
    place: BrowserPlace,
    input: BrowserInput,
    call: BrowserCall,
    read?: BrowserReadOptions,
  ): Promise<BrowserResult> {
    return this.operate(owner, call, async (lease, signal) => {
      const session = this.framed(lease, place);
      const { page } = session;
      return page.operate(call.access, async () => {
        const state = await page.state(signal);
        assertUrlAllowed(state.url, call.access);
        const map = <T extends { point?: BrowserPoint }>(target: T): T => {
          if (!target.point) return target;
          const scale = session.frame!.image;
          if (!scale)
            throw new BrowserError(
              "invalid_input",
              "point 需要上一步结果带有可视区域的截图。请使用 ref，或先用 screenshot:true 观察",
            );
          const point = { x: target.point.x / scale.x, y: target.point.y / scale.y };
          if (
            !(point.x >= 0 && point.y >= 0) ||
            point.x >= state.viewport.width ||
            point.y >= state.viewport.height
          )
            throw new BrowserError("invalid_input", "point 超出截图范围");
          return { ...target, point };
        };
        const mapped =
          input.action === "drag"
            ? { ...input, from: map(input.from), to: map(input.to) }
            : map(input as BrowserInput & { point?: BrowserPoint });
        let applied: BrowserApplied = "no";
        try {
          const verification = await page.input(
            mapped,
            () => {
              if (session.frame?.document !== page.document)
                throw new BrowserError("stale_frame", "页面已跳转，请重新观察");
              // Consumed here: a rejected parameter keeps the frame usable, a sent event does not.
              applied = "unknown";
              session.frame = { ...session.frame, consumed: true };
            },
            signal,
          );
          if (verification.noOp) applied = "no";
          else {
            applied = "yes";
            await page.settle(signal);
          }
          return {
            applied,
            verification,
            ...(await this.outcome(session, call.access, signal, read)),
          };
        } catch (error) {
          // A dialog is the page's answer to the input, not a failure of it.
          if (page.dialog && applied !== "no")
            return { applied: "yes", tabId: session.tab.id, dialog: page.dialog };
          throw this.failure(error, signal, applied);
        }
      });
    });
  }

  async dialog(
    owner: BrowserOwner,
    answer: { tabId?: string; accept: boolean; text?: string },
    call: BrowserCall,
    read?: BrowserReadOptions,
  ): Promise<BrowserResult> {
    return this.operate(owner, call, async (lease, signal) => {
      const session = this.attached(lease, answer.tabId);
      const { page } = session;
      return page.operate(call.access, async () => {
        await page.handleDialog(answer.accept, answer.text, signal);
        return { applied: "yes", ...(await this.outcome(session, call.access, signal, read)) };
      });
    });
  }

  async wait(
    owner: BrowserOwner,
    place: BrowserPlace,
    condition: BrowserCondition,
    timeoutMs: number,
    call: BrowserCall,
    read?: BrowserReadOptions,
  ): Promise<BrowserResult> {
    return this.operate(owner, call, async (lease, signal) => {
      const session = this.framed(lease, place);
      return session.page.operate(call.access, async () => {
        assertUrlAllowed((await session.page.state(signal)).url, call.access);
        const met = await session.page.waitFor(condition, timeoutMs, signal);
        return {
          condition: met ? "satisfied" : "timeout",
          ...(await this.outcome(session, call.access, signal, read)),
        };
      });
    });
  }

  async evaluate(
    owner: BrowserOwner,
    place: BrowserPlace,
    script: string,
    call: BrowserCall,
    target: { frame?: string; ref?: string } = {},
  ) {
    return this.operate(owner, call, async (lease, signal) => {
      const session = this.framed(lease, place);
      const { page } = session;
      return page.operate(call.access, async () => {
        assertUrlAllowed((await page.state(signal)).url, call.access);
        if (session.frame?.document !== page.document)
          throw new BrowserError("stale_frame", "页面已跳转，请重新观察");
        session.frame = { ...session.frame, consumed: true };
        const before = session.frame.snapshot;
        const result = await page.evaluate(script, target, SCRIPT_CHARS, signal);
        await page.settle(signal);
        const after = await this.outcome(session, call.access, signal);
        if (!("snapshot" in after)) return { ...result, ...after };
        // Scripts mostly read. The page itself is repeated only when it changed.
        const { snapshot, ...rest } = after;
        return { ...result, ...rest, ...(rest.update || snapshot === before ? {} : { snapshot }) };
      });
    });
  }

  async logs(
    owner: BrowserOwner,
    options: { tabId?: string; level?: BrowserLogEntry["level"]; limit?: number },
    call: BrowserCall,
  ): Promise<{ tabId: string; total: number; entries: readonly BrowserLogEntry[] }> {
    return this.inPage(owner, options.tabId, call, async ({ page, tab }) => {
      const least = LEVELS.indexOf(options.level ?? "debug");
      const entries = page.allLogs().filter(({ level }) => LEVELS.indexOf(level) >= least);
      return {
        tabId: tab.id,
        total: entries.length,
        entries: entries.slice(-(options.limit ?? 50)),
      };
    });
  }

  /** Bring a tab in front of the user. */
  async show(owner: BrowserOwner, tabId: string | undefined, call: BrowserCall) {
    return this.operate(owner, call, async (lease) => {
      const tab = this.target(lease, tabId);
      tab.show();
      return { shown: tab.id };
    });
  }

  async stopLoading(
    owner: BrowserOwner,
    tabId: string | undefined,
    call: BrowserCall,
    read?: BrowserReadOptions,
  ) {
    return this.inPage(owner, tabId, call, async (session, signal) => {
      await session.page.stopLoading(signal);
      return this.read(session, call.access, signal, read);
    });
  }

  async requests(
    owner: BrowserOwner,
    filter: { tabId?: string; url?: string; type?: string; limit?: number },
    call: BrowserCall,
  ) {
    return this.inPage(owner, filter.tabId, call, async ({ page, tab }) => ({
      tabId: tab.id,
      ...page.network.list(filter),
    }));
  }

  /** One request with its headers and bodies. */
  async request(owner: BrowserOwner, target: { tabId?: string; id: string }, call: BrowserCall) {
    return this.inPage(owner, target.tabId, call, async ({ page, tab }, signal) => {
      const url = page.network.find(target.id)?.url;
      // A page may load from sites the run cannot read by itself.
      if (url) assertUrlAllowed(url, call.access);
      return { tabId: tab.id, request: await page.request(target.id, BODY_CHARS, signal) };
    });
  }

  async audit(owner: BrowserOwner, tabId: string | undefined, call: BrowserCall) {
    return this.inPage(owner, tabId, call, async ({ page, tab }, signal) => ({
      tabId: tab.id,
      ...(await page.audit(signal)),
    }));
  }

  /** Change what the page believes about its device, or restore the real one. */
  async emulate(
    owner: BrowserOwner,
    tabId: string | undefined,
    change: BrowserEmulation | undefined,
    call: BrowserCall,
    read?: BrowserReadOptions,
  ) {
    return this.inPage(owner, tabId, call, async (session, signal) => {
      const emulation = await session.page.emulate(change, signal);
      await session.page.settle(signal);
      return { emulation, ...(await this.outcome(session, call.access, signal, read)) };
    });
  }

  async mock(
    owner: BrowserOwner,
    tabId: string | undefined,
    route: BrowserRoute | undefined,
    call: BrowserCall,
  ) {
    return this.inPage(owner, tabId, call, async ({ page, tab }, signal) => ({
      tabId: tab.id,
      routes: (await page.mock(route, signal)).map(({ body: _body, ...rest }) => rest),
    }));
  }

  async files(owner: BrowserOwner, tabId: string | undefined, call: BrowserCall) {
    return this.inPage(owner, tabId, call, async ({ page, tab }) => ({
      tabId: tab.id,
      files: page.files.all.map((file) => ({ ...file })),
    }));
  }

  async record(
    owner: BrowserOwner,
    target:
      | { tabId?: string; kind: "trace" | "cpu"; start: boolean }
      | { tabId?: string; kind: "heap" },
    call: BrowserCall,
  ) {
    return this.inPage(owner, target.tabId, call, async ({ page, tab }) => {
      if (target.kind === "heap") return { tabId: tab.id, files: [await page.recorder.heap()] };
      if (!target.start) return { tabId: tab.id, files: [await page.recorder.stop(target.kind)] };
      await page.recorder.start(target.kind);
      return { tabId: tab.id, recording: target.kind };
    });
  }

  async analyze(
    owner: BrowserOwner,
    target: { tabId?: string; id: string } & AnalysisQuery,
    call: BrowserCall,
  ) {
    const { tabId, id, ...query } = target;
    return this.inPage(owner, tabId, call, async ({ page, tab }) => ({
      tabId: tab.id,
      analysis: await page.files.analyze(id, query),
    }));
  }

  /** Run something that neither consumes the current frame nor needs one. */
  private inPage<T>(
    owner: BrowserOwner,
    tabId: string | undefined,
    call: BrowserCall,
    run: (session: Session, signal: AbortSignal) => Promise<T>,
  ) {
    return this.operate(owner, call, async (lease, signal) => {
      const tab = this.target(lease, tabId);
      assertUrlAllowed(tab.info().url, call.access);
      const session = await this.session(owner, lease, tab, signal);
      return session.page.operate(call.access, () => run(session, signal));
    });
  }

  async close(owner: BrowserOwner, tabId: string | undefined, call: BrowserCall) {
    return this.operate(owner, call, async (lease) => {
      const tab = this.target(lease, tabId);
      this.assertFree(owner, tab.id);
      if (!this.opened.has(tab.id))
        throw new BrowserError("unsupported_action", "只能关闭由 agent 打开的标签页");
      lease.sessions.get(tab.id)?.page.detach();
      lease.sessions.delete(tab.id);
      if (lease.current === tab.id) lease.current = undefined;
      this.opened.delete(tab.id);
      this.host.close(tab.id);
      return { closed: tab.id };
    });
  }

  /** Stop the run's work and give its tabs back. The tabs stay open. */
  async release(owner: BrowserOwner) {
    const lease = this.leases.get(owner);
    if (!lease) return;
    lease.controller.abort(
      this.stopped.has(owner)
        ? interrupted()
        : new BrowserError("cancelled", "本次浏览器操作已停止"),
    );
    if (lease.presented) this.activity?.({ type: "end", id: lease.id });
    lease.presented = false;
    for (const { page } of lease.sessions.values()) page.detach();
    await lease.pending?.catch(() => {});
    // An attach that was pending during the first pass finished with the operation.
    for (const { page } of lease.sessions.values()) page.detach();
    if (this.leases.get(owner) === lease) this.leases.delete(owner);
  }

  private async operate<T>(
    owner: BrowserOwner,
    { signal, directory }: BrowserCall,
    run: (lease: Lease, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    if (this.stopped.has(owner)) throw interrupted();
    if (!owner.active()) throw new BrowserError("cancelled", "本次浏览器操作已失效");
    let lease = this.leases.get(owner);
    if (!lease) {
      lease = { id: randomUUID(), controller: new AbortController(), sessions: new Map() };
      this.leases.set(owner, lease);
    }
    if (lease.pending) throw new BrowserError("busy", "上一个浏览器操作还在进行");
    const held = lease;
    held.directory ??= directory;
    const current = AbortSignal.any([
      signal,
      held.controller.signal,
      AbortSignal.timeout(OPERATION_TIMEOUT_MS),
    ]);
    // Drop tabs the user closed before resolving any target against them.
    for (const [id, { page }] of held.sessions)
      if (page.closed || !this.host.tab(id)) {
        page.detach();
        held.sessions.delete(id);
      }
    const pending = Promise.resolve().then(() => {
      // A stop can arrive before the operation begins; it must not present control again.
      current.throwIfAborted();
      return run(held, current);
    });
    held.pending = pending;
    try {
      const result = await pending;
      current.throwIfAborted();
      if (!owner.active()) throw new BrowserError("cancelled", "本次浏览器操作已失效");
      return result;
    } catch (error) {
      throw this.failure(error, current, "no");
    } finally {
      held.pending = undefined;
    }
  }

  private failure(error: unknown, signal: AbortSignal, applied: BrowserApplied): BrowserError {
    if (error instanceof BrowserError) {
      return applied === "no" || error.applied !== "no"
        ? error
        : new BrowserError(error.code, error.message, { applied, url: error.url, cause: error });
    }
    if (signal.aborted) {
      const reason: unknown = signal.reason;
      const timeout = reason instanceof Error && reason.name === "TimeoutError";
      return new BrowserError(
        timeout ? "timeout" : "cancelled",
        timeout ? "浏览器操作超时" : "本次浏览器操作已停止",
        { applied, cause: error },
      );
    }
    return new BrowserError("unavailable", error instanceof Error ? error.message : String(error), {
      applied,
      cause: error,
    });
  }

  private target(lease: Lease, tabId = lease.current): BrowserTab {
    if (!tabId)
      throw new BrowserError("target_not_found", "还没有选择标签页，请先 open(url) 或 tabs");
    const tab = this.host.tab(tabId);
    if (!tab) throw new BrowserError("target_closed", "标签页已关闭，请用 tabs 查看剩余标签页");
    return tab;
  }

  private assertFree(owner: BrowserOwner, tabId: string) {
    for (const [other, lease] of this.leases)
      if (other !== owner && lease.sessions.has(tabId))
        throw new BrowserError("busy", "该标签页正由另一个会话使用，请 open 新标签页");
  }

  private attached(lease: Lease, tabId?: string) {
    const session = lease.sessions.get(this.target(lease, tabId).id);
    if (!session) throw new BrowserError("invalid_input", "请先 observe 该标签页");
    return session;
  }

  private async session(owner: BrowserOwner, lease: Lease, tab: BrowserTab, signal: AbortSignal) {
    let session = lease.sessions.get(tab.id);
    if (!session) {
      this.assertFree(owner, tab.id);
      const page = await PageDriver.attach(tab, {
        mac: this.mac,
        directory: () => lease.directory,
        pointer: (point, phase) => {
          if (lease.presented)
            this.activity?.({ type: "pointer", id: lease.id, tabId: tab.id, point, phase });
        },
      });
      if (signal.aborted) {
        page.detach();
        signal.throwIfAborted();
      }
      session = { tab, page };
      lease.sessions.set(tab.id, session);
    }
    this.enter(lease, tab.id);
    return session;
  }

  private enter(lease: Lease, tabId: string) {
    if (lease.presented && lease.current === tabId) return;
    lease.current = tabId;
    lease.presented = true;
    this.activity?.({ type: "tab", id: lease.id, tabId });
  }

  private framed(lease: Lease, place: BrowserPlace) {
    const { frameId, tabId }: Exclude<BrowserPlace, string> =
      typeof place === "string" ? { frameId: place } : place;
    if (frameId === undefined) {
      const session = this.attached(lease, tabId);
      if (!session.frame) throw new BrowserError("stale_frame", "请先 observe 该标签页");
      if (session.frame.document !== session.page.document)
        throw new BrowserError("stale_frame", "页面已跳转，请重新观察");
      this.enter(lease, session.tab.id);
      return session;
    }
    for (const session of lease.sessions.values())
      if (session.frame?.id === frameId && !session.frame.consumed) {
        if (session.frame.document !== session.page.document)
          throw new BrowserError("stale_frame", "页面已跳转，请重新观察");
        this.enter(lease, session.tab.id);
        return session;
      }
    throw new BrowserError("stale_frame", "frameId 已失效，请使用最新结果中的 frame.id");
  }

  /** The page after something was delivered. Failing to read it does not undo the delivery. */
  private async outcome(
    session: Session,
    access: BrowserAccess,
    signal: AbortSignal,
    read?: BrowserReadOptions,
  ): Promise<BrowserResult> {
    const { page } = session;
    try {
      const result = await this.read(session, access, signal, read);
      return { ...page.effects(), ...result };
    } catch (error) {
      if (signal.aborted) throw error;
      const { code, message, url } = this.failure(error, signal, "no");
      return { ...page.effects(), unreadable: { code, message, ...(url ? { url } : {}) } };
    }
  }

  private async read(
    session: Session,
    access: BrowserAccess,
    signal: AbortSignal,
    options: BrowserReadOptions = {},
  ): Promise<BrowserResult> {
    const { page, tab } = session;
    for (let attempt = 0; ; attempt++) {
      if (page.dialog) return { tabId: tab.id, dialog: page.dialog };
      const document = page.document;
      try {
        const observation = await this.observation(session, document, access, signal, options);
        if (page.document === document) return observation;
      } catch (error) {
        if (page.dialog) return { tabId: tab.id, dialog: page.dialog };
        // Contexts and nodes vanish when the page navigates in the middle of a read.
        if (signal.aborted || error instanceof BrowserError || page.document === document)
          throw error;
      }
      if (attempt === 2)
        throw new BrowserError("timeout", "页面在持续跳转，暂时无法读取，请稍后重新观察");
      await page.settle(signal);
    }
  }

  private async observation(
    session: Session,
    document: number,
    access: BrowserAccess,
    signal: AbortSignal,
    options: BrowserReadOptions,
  ): Promise<BrowserObservation> {
    const { page, tab } = session;
    const state = await page.state(signal);
    if (state.url.startsWith("chrome-error:"))
      throw new BrowserError("navigation_failed", "页面没有加载成功，请检查网址后重新 navigate");
    assertUrlAllowed(state.url, access);
    const { text, truncated } = await page.snapshot(SNAPSHOT_CHARS, options.view ?? {}, signal);
    const captured = options.image && (await page.screenshot(options.image, signal));
    const frame: BrowserFrame = {
      id: randomUUID().slice(0, 8),
      tabId: tab.id,
      url: redactUrl(state.url),
      title: state.title,
      loading: page.isLoading(),
      viewport: state.viewport,
      scroll: state.scroll,
    };
    const previous = session.frame;
    const update =
      previous?.snapshot !== undefined && previous.document === document && !options.view
        ? snapshotUpdate(previous.snapshot, text)
        : undefined;
    session.frame = {
      id: frame.id,
      document,
      ...(options.view ? {} : { snapshot: text }),
      ...(captured?.scale ? { image: captured.scale } : {}),
    };
    return {
      frame,
      snapshot: text,
      ...(previous && update ? { update: { since: previous.id, text: update } } : {}),
      truncated,
      ...(captured ? { image: captured.image } : {}),
      ...(captured?.truncated ? { imageTruncated: true } : {}),
      problems: page.problems(),
    };
  }
}
