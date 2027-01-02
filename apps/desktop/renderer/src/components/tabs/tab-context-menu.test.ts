// @vitest-environment jsdom
import { act, createElement, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DesktopTabs, type DesktopTab } from "@/agent/desktop-tabs";
import type { DesktopLibraryController } from "@/agent/use-desktop-library";
import type { TabPresentation } from "@/agent/tab-presentations";
import { ThreadActionsProvider } from "@/components/threads/thread-actions";
import { i18n } from "@/i18n";
import { DesktopTabBar } from "./desktop-tab-bar";

let root: Root | undefined;

function toPresentations(tabs: readonly DesktopTab[]): TabPresentation[] {
  return tabs.map((tab) => {
    if (tab.kind === "browser") {
      return {
        id: tab.id,
        kind: "browser",
        title: tab.title || "Browser tab",
        subtitle: tab.url || "New tab",
        text: tab.url,
      };
    }
    if (tab.kind === "settings") {
      return { id: tab.id, kind: "settings", title: "Settings", subtitle: "Eta", text: "Settings" };
    }
    if (tab.kind === "conversation") {
      return {
        id: tab.id,
        kind: "conversation",
        title: tab.threadId ? `Chat ${tab.threadId}` : "New chat",
        subtitle: "Eta",
        text: tab.draft || "Draft",
      };
    }
    return { id: tab.id, kind: tab.kind, title: tab.kind, subtitle: "Eta", text: tab.kind };
  });
}

function fakeDesktop(): DesktopLibraryController {
  return {
    library: {
      projects: [],
      workspaces: [],
      providers: [],
      credentials: [],
      models: [],
      settings: { defaultThinkingLevel: "off" },
      threads: [
        {
          id: "thread-1",
          workspaceId: "workspace-1",
          title: "Saved thread",
          createdAt: 1,
          sessionRef: {
            backendId: "eta",
            metadata: {
              id: "thread-1",
              cwd: "/repo",
              path: "/repo/thread-1",
              createdAt: 1,
              modifiedAt: 1,
              storageVersion: 1,
            },
          },
        },
      ],
    },
    busy: false,
    error: null,
    mainModel: undefined,
    selectMainModel: () => {},
    refresh: async () => {
      throw new Error("unused");
    },
    reload: async () => {},
    act: async (action) => {
      await action();
    },
    updateSettings: async () => {},
    clearError: () => {},
  };
}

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
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => {},
  });
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  await i18n.changeLanguage("zh-CN");
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountTabBar(initialTabs: DesktopTab[], activeId: string) {
  let seq = 0;
  const tabs = new DesktopTabs(() => `new-${++seq}`, { tabs: initialTabs, activeId });
  const onOverlay = vi.fn<(open: boolean) => void>();
  const onTogglePin = vi.fn<(id: string) => void>();
  const desktop = fakeDesktop();

  function Harness() {
    const state = useSyncExternalStore(tabs.subscribe, tabs.getSnapshot, tabs.getSnapshot);
    return createElement(ThreadActionsProvider, {
      desktop,
      onOverlay: () => {},
      onTogglePin,
      pinnedThreadIds: new Set<string>(),
      children: createElement(DesktopTabBar, {
        state,
        tabs,
        items: toPresentations(state.tabs),
        collapsed: false,
        onToggle: () => {},
        inspectorAvailable: false,
        inspectorOpen: false,
        onToggleInspector: () => {},
        onOverlay,
        onPreview: () => {},
      }),
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness)));
  return { tabs, onOverlay, onTogglePin };
}

async function openTabContextMenu(tabId: string) {
  const trigger = document.getElementById(`tab-${tabId}`)!;
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 20 }),
    );
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}

function menuItem(label: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
    node.textContent?.includes(label),
  );
}

test("right-clicking a browser tab exposes Copy URL and batch close actions while syncing overlay state", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  const { tabs, onOverlay } = await mountTabBar(
    [
      {
        id: "conv",
        kind: "conversation",
        threadId: "thread-1",
        workspaceId: "workspace-1",
        draft: "",
      },
      { id: "web", kind: "browser", url: "https://example.com/docs", title: "Docs" },
      { id: "settings", kind: "settings" },
    ],
    "conv",
  );

  await openTabContextMenu("web");
  expect(onOverlay).toHaveBeenLastCalledWith(true);
  expect(menuItem("Copy URL")).toBeDefined();
  expect(menuItem("Close tab")).toBeDefined();
  expect(menuItem("Close other tabs")?.getAttribute("aria-disabled")).not.toBe("true");
  expect(menuItem("Close tabs to the right")?.getAttribute("aria-disabled")).not.toBe("true");
  expect(menuItem("Reopen closed tab")?.getAttribute("aria-disabled")).toBe("true");
  // Browser tab does not render thread-only actions.
  expect(menuItem("Pin")).toBeUndefined();

  await act(async () => {
    menuItem("Copy URL")!.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(writeText).toHaveBeenCalledWith("https://example.com/docs");
  expect(onOverlay).toHaveBeenLastCalledWith(false);

  // Close tabs to the right from the browser tab closes Settings, then Reopen brings it back.
  await openTabContextMenu("web");
  await act(async () => {
    menuItem("Close tabs to the right")!.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(tabs.getSnapshot().tabs.map((tab) => tab.id)).toEqual(["conv", "web"]);

  await openTabContextMenu("web");
  expect(menuItem("Close tabs to the right")?.getAttribute("aria-disabled")).toBe("true");
  expect(menuItem("Reopen closed tab")?.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => {
    menuItem("Reopen closed tab")!.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(tabs.getSnapshot().tabs.map((tab) => tab.id)).toEqual(["conv", "web", "settings"]);
});

test("right-clicking a saved chat tab composes tab management and thread actions in one menu", async () => {
  const { tabs, onTogglePin } = await mountTabBar(
    [
      {
        id: "conv",
        kind: "conversation",
        threadId: "thread-1",
        workspaceId: "workspace-1",
        draft: "",
      },
      { id: "draft", kind: "conversation", workspaceId: null, draft: "" },
    ],
    "conv",
  );

  await openTabContextMenu("conv");
  expect(menuItem("Close tab")).toBeDefined();
  expect(menuItem("Close other tabs")).toBeDefined();
  expect(menuItem("Pin")).toBeDefined();
  expect(menuItem("Rename")).toBeDefined();

  await act(async () => {
    menuItem("Pin")!.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(onTogglePin).toHaveBeenCalledWith("thread-1");

  // Unsent draft tab still opens the tab context menu without thread actions.
  await openTabContextMenu("draft");
  expect(menuItem("Close other tabs")).toBeDefined();
  expect(menuItem("Close tabs to the right")?.getAttribute("aria-disabled")).toBe("true");
  expect(menuItem("Rename")).toBeUndefined();

  await act(async () => {
    menuItem("Close other tabs")!.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(tabs.getSnapshot().tabs.map((tab) => tab.id)).toEqual(["draft"]);

  // Single-tab header keeps Reopen closed tab available and disables batch-close items.
  await openTabContextMenu("draft");
  expect(menuItem("Close other tabs")?.getAttribute("aria-disabled")).toBe("true");
  expect(menuItem("Close tabs to the right")?.getAttribute("aria-disabled")).toBe("true");
  expect(menuItem("Reopen closed tab")?.getAttribute("aria-disabled")).not.toBe("true");
});

test("unmounting while a tab context menu is open releases overlay state cleanly", async () => {
  const { onOverlay } = await mountTabBar(
    [
      { id: "draft", kind: "conversation", workspaceId: null, draft: "" },
      { id: "settings", kind: "settings" },
    ],
    "draft",
  );

  await openTabContextMenu("settings");
  expect(onOverlay).toHaveBeenLastCalledWith(true);

  await act(async () => {
    root?.unmount();
    root = undefined;
  });
  expect(onOverlay).toHaveBeenLastCalledWith(false);
});
