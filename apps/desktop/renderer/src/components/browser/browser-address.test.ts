// @vitest-environment jsdom
import { act, createElement, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { BrowserPanel } from "./browser-panel";
import { DesktopTabs } from "@/agent/desktop-tabs";
import { useBrowserPages } from "@/browser/use-browser-pages";
import type { BrowserClient } from "@/browser/client";
import { BrowserManager, type BrowserPage } from "../../../../src/main/browser/manager.ts";
import type { BrowserEvent } from "../../../../src/browser/protocol.ts";
import { ToastProvider } from "@/components/ui/toast";
import { i18n } from "@/i18n";

let root: Root;
let manager: BrowserManager;
let tabs: DesktopTabs;
let client: BrowserClient | undefined;
let pages: Map<string, BrowserPage>;
let oldLanguage: string;
const originalAnimations = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getAnimations");
const noop = () => {};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  oldLanguage = i18n.language;
  await i18n.changeLanguage("en");
  const listeners = new Set<(event: BrowserEvent) => void>();
  pages = new Map();
  manager = new BrowserManager(
    (id, changed) => {
      let url = "";
      const page: BrowserPage = {
        state: () => ({
          id,
          url,
          title: "Fixture page",
          loading: false,
          canGoBack: false,
          canGoForward: false,
        }),
        load: async (value) => {
          url = value;
          changed();
        },
        back() {},
        forward() {},
        reload() {},
        stop() {},
        bounds() {},
        visible() {},
        close() {},
        debug: () => Promise.reject(new Error("not debugged")),
        captureFrame: () => Promise.reject(new Error("not debugged")),
        placement: () => ({ bounds: { x: 0, y: 0, width: 1, height: 1 }, focused: false }),
        interceptPopups: () => () => {},
        processId: () => 1,
        present: () => 1,
        interceptDownloads: () => () => {},
        capture: async () => undefined,
      };
      pages.set(id, page);
      return page;
    },
    (event) => {
      for (const listener of listeners) listener(event);
    },
  );
  vi.stubGlobal("eta", {
    browser: manager.command.bind(manager),
    subscribeBrowser: (listener: (event: BrowserEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  let next = 0;
  tabs = new DesktopTabs(() => "tab-" + ++next);
  client = undefined;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  manager.dispose();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  if (originalAnimations)
    Object.defineProperty(HTMLElement.prototype, "getAnimations", originalAnimations);
  else Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
  await i18n.changeLanguage(oldLanguage);
});
async function open(mode: "create" | "navigate") {
  const id = tabs.newBrowser(mode === "create" ? "" : "https://initial.example/");
  function Host() {
    const state = useSyncExternalStore(tabs.subscribe, tabs.getSnapshot);
    const browser = useBrowserPages(tabs, state, noop);
    client = browser.client;
    const tab = state.tabs.find((entry) => entry.id === id);
    if (tab?.kind !== "browser") throw new Error("Browser tab missing");
    return createElement(BrowserPanel, {
      tab,
      tabs,
      client: browser.client,
      state: browser.pages[id],
      visible: true,
    });
  }
  await act(async () => root.render(createElement(ToastProvider, null, createElement(Host))));
  return id;
}
async function enter(value: string) {
  const input = document.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  return input;
}
const addresses = [
  ["localhost?mode=preview", "http://localhost/?mode=preview"],
  ["localhost#debug", "http://localhost/#debug"],
  ["localhost:5173?mode=preview", "http://localhost:5173/?mode=preview"],
  ["localhost:5173#debug", "http://localhost:5173/#debug"],
  ["127.0.0.1:8080?x=1", "http://127.0.0.1:8080/?x=1"],
  ["example.com:8080?x=1", "https://example.com:8080/?x=1"],
  ["example.com:8080#debug", "https://example.com:8080/#debug"],
  ["LOCALHOST:5173/path", "http://localhost:5173/path"],
  ["LOCALHOST:443?x=1", "http://localhost:443/?x=1"],
  ["[::1]?x=1", "https://[::1]/?x=1"],
  ["[::1]:5173#debug", "https://[::1]:5173/#debug"],
  ["localhost.evil.example/path", "https://localhost.evil.example/path"],
  ["localhostexample.com/path", "https://localhostexample.com/path"],
  ["127.example.com/path", "https://127.example.com/path"],
  ["localhost:80/path", "http://localhost/path"],
  ["127.1/path", "http://127.0.0.1/path"],
  ["example.com/path?x=1", "https://example.com/path?x=1"],
  ["example.com:80/path", "https://example.com:80/path"],
  ["http://public.example/?x=1", "http://public.example/?x=1"],
  ["https://localhost:443/?x=1", "https://localhost/?x=1"],
  ["find browser docs", "https://duckduckgo.com/?q=find%20browser%20docs"],
] as const;
const cases = (["create", "navigate"] as const).flatMap((mode) =>
  addresses.map(([input, expected]) => ({ mode, input, expected })),
);
test.each(cases)("browser address $mode: $input", async ({ mode, input, expected }) => {
  const id = await open(mode);
  const field = await enter(input);
  expect(pages.get(id)?.state().url).toBe(expected);
  expect(field.value).toBe(expected);
  expect(client?.getSnapshot()[id]?.error).toBeUndefined();
  expect(tabs.activeTab).toMatchObject({ url: expected });
});
test.each(
  (["create", "navigate"] as const).flatMap((mode) =>
    [
      "javascript:alert(1)",
      "data:text/html,hello",
      "file:///etc/passwd",
      "ftp://example.com",
      "custom://example.com",
    ].map((input) => ({ mode, input })),
  ),
)("browser address $mode refuses $input before load", async ({ mode, input }) => {
  const id = await open(mode);
  await enter(input);
  expect(pages.get(id)?.state().url).toBe(
    mode === "create" ? undefined : "https://initial.example/",
  );
  expect(client?.getSnapshot()[id]?.error).toBeDefined();
  expect(document.body.textContent).toContain(
    i18n.t("browser:browserPanel.thePageCouldNotBeLoaded"),
  );
});

const lan = [
  ["192.168.1.1", "http://192.168.1.1/"],
  ["192.168.1.1:8080", "http://192.168.1.1:8080/"],
  ["10.0.0.5", "http://10.0.0.5/"],
  ["172.16.0.1", "http://172.16.0.1/"],
  ["172.31.255.254", "http://172.31.255.254/"],
  ["169.254.1.1", "http://169.254.1.1/"],
  ["0.0.0.0:3000", "http://0.0.0.0:3000/"],
] as const;
const publicHosts = [
  ["172.32.0.1", "https://172.32.0.1/"],
  ["8.8.8.8", "https://8.8.8.8/"],
  ["192.168.1.1.example.com", "https://192.168.1.1.example.com/"],
  ["[::1]", "https://[::1]/"],
] as const;
test.each(
  (["create", "navigate"] as const).flatMap((mode) =>
    [...lan, ...publicHosts].map(([input, expected]) => ({ mode, input, expected })),
  ),
)(
  "browser address $mode keeps LAN targets reachable over http: $input",
  async ({ mode, input, expected }) => {
    const id = await open(mode);
    const field = await enter(input);
    expect(pages.get(id)?.state().url).toBe(expected);
    expect(field.value).toBe(expected);
    expect(client?.getSnapshot()[id]?.error).toBeUndefined();
  },
);
test.each(
  (["create", "navigate"] as const).flatMap((mode) =>
    ["example.com:99999", "https://example.com:99999/", "http://example.com:65536"].map(
      (input) => ({
        mode,
        input,
      }),
    ),
  ),
)(
  "browser address $mode reports malformed $input in the interface language",
  async ({ mode, input }) => {
    const id = await open(mode);
    const field = await enter(input);
    expect(pages.get(id)?.state().url).toBe(
      mode === "create" ? undefined : "https://initial.example/",
    );
    expect(client?.getSnapshot()[id]?.error).toBeDefined();
    expect(document.body.textContent).toContain(i18n.t("errors:protocol.enterAUrlOrSearchQuery"));
    expect(document.body.textContent).not.toContain("Invalid URL");
    // A rejected address stays in the box so the user can correct the port or host.
    expect(field.value).toBe(input);
  },
);

test("a tab controlled by an agent says so and offers a stop until control ends", async () => {
  const id = await open("navigate");
  const button = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Stop");
  expect(button()).toBeUndefined();
  const interrupt = vi.fn(() => manager.control(id, undefined));
  await act(async () => manager.control(id, interrupt));
  expect(document.querySelector("[role=status]")?.textContent).toContain("Eta is using this page");
  await act(async () => button()!.click());
  expect(interrupt).toHaveBeenCalledOnce();
  expect(button()).toBeUndefined();
});
