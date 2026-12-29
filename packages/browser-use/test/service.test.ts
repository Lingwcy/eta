import { expect, test } from "vite-plus/test";
import { BrowserError } from "../src/protocol.ts";
import type { BrowserHost, BrowserTab, CdpTransport } from "../src/protocol.ts";
import type { BrowserActivity } from "../src/presentation.ts";
import { BrowserService } from "../src/service.ts";

/** A page reduced to its address. Real page behaviour is covered by scripts/verify-browser-use. */
class FakePage {
  url = "";
  attached = 0;
  sent: string[] = [];
  /** Replaces the reply of a CDP method; may stay pending or fail. */
  replies = new Map<string, () => Promise<unknown>>();
  attaching: Promise<void> | undefined;
  private listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  private detachments = new Set<(reason: string) => void>();
  constructor(readonly id: string) {}
  emit(method: string, params: Record<string, unknown> = {}) {
    for (const listener of this.listeners) listener(method, params);
  }
  crash() {
    for (const listener of this.detachments) listener("crashed");
  }
  navigated(url: string) {
    this.url = url;
    this.emit("Page.frameNavigated", { frame: { id: "main", url } });
  }
  tab(): BrowserTab {
    return {
      id: this.id,
      info: () => ({
        id: this.id,
        url: this.url,
        title: "Secret title",
        loading: false,
        visible: false,
      }),
      attach: async () => {
        await this.attaching;
        this.attached++;
        return this.transport();
      },
      load: async (url) => this.navigated(url),
      history: () => false,
      capture: async () => () => "",
      show: () => void this.sent.push("show"),
      processId: () => 1,
      onDownload: () => () => {},
      onPopup: () => () => {},
      present: () => 1,
    };
  }
  private transport(): CdpTransport {
    let attached = true;
    return {
      send: async <T>(method: string): Promise<T> => {
        this.sent.push(method);
        const reply = this.replies.get(method);
        if (reply) return (await reply()) as T;
        const values: Record<string, unknown> = {
          "Page.getFrameTree": { frameTree: { frame: { id: "main", url: this.url } } },
          "Accessibility.getFullAXTree": {
            nodes: [
              {
                nodeId: "1",
                ignored: false,
                role: { value: "button" },
                name: { value: "Go" },
                backendDOMNodeId: 1,
              },
            ],
          },
          "DOMSnapshot.captureSnapshot": { documents: [], strings: [] },
          "Runtime.evaluate": {
            result: {
              value: {
                url: this.url,
                title: "Fake",
                viewport: { width: 100, height: 100 },
                scroll: { x: 0, y: 0, width: 100, height: 100 },
              },
            },
          },
        };
        return (values[method] ?? {}) as T;
      },
      onEvent: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      onDetach: (listener) => {
        this.detachments.add(listener);
        return () => this.detachments.delete(listener);
      },
      detach: () => {
        if (attached) this.attached--;
        attached = false;
      },
    };
  }
}

function setup() {
  const pages = new Map<string, FakePage>();
  const activity: BrowserActivity[] = [];
  const add = (id: string, url = "") => {
    const page = new FakePage(id);
    page.url = url;
    pages.set(id, page);
    return page;
  };
  const host: BrowserHost = {
    tabs: () => [...pages.values()].map((page) => page.tab()),
    tab: (id) => pages.get(id)?.tab(),
    open: async () => add(`t${pages.size + 1}`).tab(),
    close: (id) => void pages.delete(id),
  };
  const service = new BrowserService(host, {
    mac: true,
    activity: (event) => activity.push(event),
  });
  const owner = () => {
    const state = { alive: true, active: () => state.alive };
    return state;
  };
  return { service, pages, add, owner, activity };
}
const call = (origins: string[] = [], signal = new AbortController().signal) => ({
  access: { unrestricted: false, approvedOrigins: new Set(origins) },
  signal,
});
const press = { action: "press", keys: ["a"] } as const;
const frameOf = (result: object) => (result as { frame: { id: string; tabId: string } }).frame;
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: unknown) =>
      error instanceof BrowserError ? `${error.code}/${error.applied}` : String(error),
  );

test("an unapproved open tab is neither attached nor described", async () => {
  const { service, add, owner } = setup();
  const page = add("bank", "https://bank.test/account/123");
  const run = owner();
  expect(await service.tabs(run, call())).toMatchObject([{ url: "https://bank.test", title: "" }]);
  expect(await code(service.observe(run, "bank", call()))).toBe("approval_required/no");
  expect(page.attached).toBe(0);
  expect(frameOf(await service.observe(run, "bank", call(["https://bank.test"]))).tabId).toBe(
    "bank",
  );
});

test("input checks the page's address again after the user moved it", async () => {
  const { service, pages, owner } = setup();
  const run = owner();
  const frame = frameOf(await service.open(run, "localhost:1", call()));
  const page = pages.get(frame.tabId)!;
  // Same-document moves keep refs valid, so only the address can reveal them.
  page.url = "https://bank.test/";
  expect(await code(service.input(run, frame.id, press, call()))).toBe("approval_required/no");
  expect(page.sent).not.toContain("Input.dispatchKeyEvent");
});

test("a rejected input keeps the frame; a sent one consumes it even when delivery fails", async () => {
  const { service, pages, owner } = setup();
  const run = owner();
  const frame = frameOf(await service.open(run, "localhost:1", call()));
  const page = pages.get(frame.tabId)!;
  expect(
    await code(service.input(run, frame.id, { action: "press", keys: ["bogus"] }, call())),
  ).toBe("invalid_input/no");
  expect(await code(service.input(run, frame.id, { action: "click", ref: "e99" }, call()))).toBe(
    "stale_ref/no",
  );
  page.replies.set("Input.dispatchKeyEvent", () => Promise.reject(new Error("pipe closed")));
  expect(await code(service.input(run, frame.id, press, call()))).toBe("unavailable/unknown");
  page.replies.clear();
  expect(await code(service.input(run, frame.id, press, call()))).toBe("stale_frame/no");
});

test("an old frame is refused after a navigation", async () => {
  const { service, pages, owner } = setup();
  const run = owner();
  const frame = frameOf(await service.open(run, "localhost:1", call()));
  pages.get(frame.tabId)!.navigated("http://localhost:1/next");
  expect(await code(service.input(run, frame.id, press, call()))).toBe("stale_frame/no");
});

test("cancelling settles a command the page never answers", async () => {
  const { service, pages, owner } = setup();
  const run = owner();
  const frame = frameOf(await service.open(run, "localhost:1", call()));
  pages.get(frame.tabId)!.replies.set("Input.dispatchKeyEvent", () => new Promise(() => {}));
  const controller = new AbortController();
  const pending = code(service.input(run, frame.id, press, call([], controller.signal)));
  await expect.poll(() => pages.get(frame.tabId)!.sent).toContain("Input.dispatchKeyEvent");
  expect(await code(service.observe(run, undefined, call()))).toBe("busy/no");
  controller.abort();
  expect(await pending).toBe("cancelled/unknown");
});

test("a page that dies ends its operation", async () => {
  const { service, pages, owner } = setup();
  const run = owner();
  const frame = frameOf(await service.open(run, "localhost:1", call()));
  const page = pages.get(frame.tabId)!;
  page.replies.set("Input.dispatchKeyEvent", () => new Promise(() => {}));
  const pending = code(service.input(run, frame.id, press, call()));
  await expect.poll(() => page.sent).toContain("Input.dispatchKeyEvent");
  page.crash();
  expect(await pending).toBe("target_closed/unknown");
});

test("release frees the tab for another run, leaves it open and keeps the old run out", async () => {
  const { service, pages, owner } = setup();
  const [first, second] = [owner(), owner()];
  const { tabId } = frameOf(await service.open(first, "localhost:1", call()));
  expect(await code(service.observe(second, tabId, call()))).toBe("busy/no");
  first.alive = false;
  await service.release(first);
  expect(pages.get(tabId)!.attached).toBe(0);
  expect(await code(service.observe(first, tabId, call()))).toBe("cancelled/no");
  expect(await code(service.observe(second, tabId, call()))).toBe("resolved");
});

test("a debugger that attaches after the run was released is detached", async () => {
  const { service, add, owner } = setup();
  const page = add("web", "http://localhost:1/");
  const gate = Promise.withResolvers<void>();
  page.attaching = gate.promise;
  const run = owner();
  const pending = code(service.observe(run, "web", call()));
  await Promise.resolve();
  const released = service.release(run);
  gate.resolve();
  expect(await pending).toBe("cancelled/no");
  await released;
  expect(page.attached).toBe(0);
});

test("an agent closes only tabs an agent opened", async () => {
  const { service, pages, add, owner } = setup();
  add("mine", "http://localhost:2/");
  const run = owner();
  const { tabId } = frameOf(await service.open(run, "localhost:1", call()));
  expect(await code(service.close(run, "mine", call()))).toBe("unsupported_action/no");
  await service.close(run, tabId, call());
  expect([...pages.keys()]).toEqual(["mine"]);
});

test("the user's stop interrupts the action and keeps that run out, but no other", async () => {
  const { service, add, owner, activity } = setup();
  const page = add("a", "http://localhost/");
  add("b", "http://localhost/");
  const [stopped, other] = [owner(), owner()];
  await service.tabs(stopped, call());
  // Listing tabs touches none of them, so nothing is shown yet.
  expect(activity).toEqual([]);
  const { id } = frameOf(await service.observe(stopped, "a", call()));
  await service.observe(other, "b", call());
  expect(activity).toMatchObject([
    { type: "tab", tabId: "a" },
    { type: "tab", tabId: "b" },
  ]);
  const control = activity[0]!.id;

  page.replies.set("Input.dispatchKeyEvent", () => new Promise(() => {}));
  const running = code(service.input(stopped, id, press, call()));
  await expect.poll(() => page.sent.includes("Input.dispatchKeyEvent")).toBe(true);
  await service.stop(control);
  expect(await running).toBe("user_interrupted/unknown");
  expect(page.attached).toBe(0);
  expect(activity.slice(2)).toEqual([{ type: "end", id: control }]);
  expect(await code(service.observe(stopped, "a", call()))).toBe("user_interrupted/no");
  expect(await code(service.open(stopped, "http://localhost/", call()))).toBe(
    "user_interrupted/no",
  );
  await service.observe(other, "b", call());

  // A stop in the same moment as the next action must not leave the tab marked as controlled.
  const third = owner();
  const frame = frameOf(await service.observe(third, "a", call()));
  const racing = code(service.input(third, frame.id, press, call()));
  await service.stop(activity.at(-1)!.id);
  expect(await racing).toBe("user_interrupted/no");
  expect(activity.at(-1)).toMatchObject({ type: "end" });

  // A later run may use the tab, and a late stop of the old one does not reach it.
  const next = owner();
  await service.observe(next, "a", call());
  await service.stop(control);
  await service.observe(next, "a", call());
});
