// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopLibrary } from "../../../src/bridge.ts";
import { i18n } from "@/i18n";
import { DesktopTabs } from "./desktop-tabs";
import type { DesktopLibraryController } from "./use-desktop-library";
import type { DesktopTabController } from "./use-desktop-tabs";
import type { ThreadActivityEvent } from "./thread-activity";
import { pickPriorityUnreadKind, ThreadUnread, type ThreadUnreadKind } from "./thread-unread";
import { shouldMarkEventUnread, useThreadUnread } from "./use-thread-unread";
import { presentTab } from "./tab-presentations";
import { TabIcon } from "@/components/tabs/tab-icon";
import { ThreadItemStatus } from "@/components/sidebar/thread-item-status";
import { ProjectGroup } from "@/components/sidebar/project-group";
import { ThreadActionsProvider, ThreadContextMenu } from "@/components/threads/thread-actions";

let root: Root | undefined;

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
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  localStorage.clear();
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  await i18n.changeLanguage("zh-CN");
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    data,
  };
}

function makeThread(id: string, workspaceId = "ws-1") {
  return {
    id,
    workspaceId,
    title: `Thread ${id}`,
    createdAt: 1,
    sessionRef: {
      backendId: "eta" as const,
      metadata: {
        id,
        cwd: "/repo",
        path: `/repo/${id}`,
        createdAt: 1,
        modifiedAt: 1,
        storageVersion: 1,
      },
    },
  };
}

test("ThreadUnread persists, validates, syncs across windows, prunes, and handles prototype keys safely", () => {
  let now = 1000;
  const storage = createMemoryStorage();
  const store = new ThreadUnread(storage, () => ++now);

  store.markUnread("constructor", "completed");
  store.markUnread("__proto__", "failed");
  store.markUnread("toString", "completed");
  expect(store.isUnread("constructor")).toBe(true);
  expect(store.getKind("constructor")).toBe("completed");
  expect(store.getKind("__proto__")).toBe("failed");
  expect(store.getKind("valueOf")).toBeUndefined();

  // Reopen from persisted JSON preserves prototype keys accurately.
  const reopened = new ThreadUnread(storage, () => ++now);
  expect(reopened.getKind("constructor")).toBe("completed");
  expect(reopened.getKind("__proto__")).toBe("failed");
  expect(reopened.getKind("toString")).toBe("completed");

  // Corrupt entries are ignored while valid entries survive.
  storage.setItem(
    "eta.thread-unread.v1",
    JSON.stringify({
      version: 1,
      entries: [
        { threadId: "valid", kind: "completed", updatedAt: 500 },
        { threadId: "bad-kind", kind: "unknown", updatedAt: 500 },
        { threadId: "", kind: "failed", updatedAt: 500 },
        { threadId: "bad-ts", kind: "failed", updatedAt: Number.POSITIVE_INFINITY },
      ],
    }),
  );
  const validated = new ThreadUnread(storage);
  expect([...validated.getSnapshot().ids]).toEqual(["valid"]);

  // Cross-window storage event sync.
  const target = new EventTarget();
  const disconnect = reopened.connect(target);
  const listener = vi.fn();
  reopened.subscribe(listener);
  target.dispatchEvent(Object.assign(new Event("storage"), { key: "eta.thread-unread.v1" }));
  expect(listener).toHaveBeenCalledTimes(1);
  expect([...reopened.getSnapshot().ids]).toEqual(["valid"]);
  disconnect();

  // Toggle and prune.
  expect(reopened.toggle("valid")).toBe(false);
  expect(reopened.toggle("thread-a")).toBe(true);
  reopened.markUnread("thread-b", "failed");
  reopened.prune(new Set(["thread-b"]));
  expect([...reopened.getSnapshot().ids]).toEqual(["thread-b"]);

  // Priority helper prefers failed over completed and ignores running threads.
  expect(
    pickPriorityUnreadKind(
      ["thread-a", "thread-b"],
      new Map<string, ThreadUnreadKind>([
        ["thread-a", "completed"],
        ["thread-b", "failed"],
      ]),
    ),
  ).toBe("failed");
  expect(
    pickPriorityUnreadKind(
      ["thread-a", "thread-b"],
      new Map<string, ThreadUnreadKind>([
        ["thread-a", "completed"],
        ["thread-b", "failed"],
      ]),
      new Set(["thread-b"]),
    ),
  ).toBe("completed");
});

test("shouldMarkEventUnread ignores active focused viewing and non-terminal events", () => {
  expect(
    shouldMarkEventUnread(
      { kind: "completed", threadId: "t1", operationId: "op1" },
      { activeThreadId: "t1", windowFocused: true, documentVisible: true },
    ),
  ).toBeNull();
  expect(
    shouldMarkEventUnread(
      { kind: "completed", threadId: "t1", operationId: "op1" },
      { activeThreadId: "t1", windowFocused: false, documentVisible: true },
    ),
  ).toBe("completed");
  expect(
    shouldMarkEventUnread(
      { kind: "failed", threadId: "t2", operationId: "op2" },
      { activeThreadId: "t1", windowFocused: true, documentVisible: true },
    ),
  ).toBe("failed");
  expect(
    shouldMarkEventUnread(
      { kind: "approval", threadId: "t2", requestId: "req1" },
      { activeThreadId: "t1", windowFocused: true, documentVisible: true },
    ),
  ).toBeNull();
});

test("useThreadUnread marks background completions, clears on view/focus/run, and keeps manual unread on active chat", async () => {
  const listeners = new Set<(event: ThreadActivityEvent) => void>();
  let focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);

  const tabs = new DesktopTabs(undefined, {
    tabs: [
      { id: "tab-1", kind: "conversation", threadId: "t1", workspaceId: "ws-1", draft: "" },
      { id: "tab-2", kind: "conversation", threadId: "t2", workspaceId: "ws-1", draft: "" },
    ],
    activeId: "tab-1",
  });

  let runningThreadIds = new Set<string>();
  let library: DesktopLibrary = {
    projects: [],
    workspaces: [],
    providers: [],
    credentials: [],
    models: [],
    settings: { defaultThinkingLevel: "off" },
    threads: [makeThread("t1"), makeThread("t2")],
  };
  let latest!: ReturnType<typeof useThreadUnread>;

  function Harness() {
    const desktop = { library } as unknown as DesktopLibraryController;
    const navigation = {
      tabs,
      state: tabs.getSnapshot(),
      runningThreadIds,
      activity: {
        subscribeEvents: (listener: (event: ThreadActivityEvent) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    } as unknown as DesktopTabController;
    latest = useThreadUnread({ desktop, navigation });
    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const rerender = async () => {
    await act(async () => root!.render(createElement(Harness)));
  };
  await rerender();

  // Background thread finishes -> marked completed; active focused thread finishes -> stays read.
  await act(async () => {
    for (const listener of listeners) {
      listener({ kind: "completed", threadId: "t1", operationId: "op-1" });
      listener({ kind: "failed", threadId: "t2", operationId: "op-2" });
    }
  });
  expect(latest.unreadThreads.get("t1")).toBeUndefined();
  expect(latest.unreadThreads.get("t2")).toBe("failed");

  // Navigating to t2 clears its unread marker automatically.
  tabs.select("tab-2");
  await rerender();
  expect(latest.unreadThreads.get("t2")).toBeUndefined();

  // Manual "Mark as unread" on the currently active chat sticks!
  await act(async () => {
    latest.toggleUnreadThread("t2");
  });
  expect(latest.unreadThreads.get("t2")).toBe("completed");

  // Starting a fresh run clears unread on that thread.
  runningThreadIds = new Set(["t2"]);
  await rerender();
  expect(latest.unreadThreads.get("t2")).toBeUndefined();
  runningThreadIds = new Set();
  await rerender();

  // Unfocused window completion marks active thread unread, then returning focus clears it.
  focused = false;
  await act(async () => {
    for (const listener of listeners) {
      listener({ kind: "completed", threadId: "t2", operationId: "op-3" });
    }
  });
  expect(latest.unreadThreads.get("t2")).toBe("completed");

  focused = true;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(latest.unreadThreads.get("t2")).toBeUndefined();

  // Deleting a thread from the library prunes its unread entry.
  await act(async () => {
    latest.markThreadUnread("t1", "completed");
  });
  expect(latest.unreadThreads.get("t1")).toBe("completed");
  library = { ...library, threads: [makeThread("t2")] };
  await rerender();
  expect(latest.unreadThreads.get("t1")).toBeUndefined();
});

test("sidebar rows, collapsed projects, tabs, and thread context menu render unread states accurately", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const unreadMap = new Map<string, ThreadUnreadKind>([
    ["t1", "completed"],
    ["t2", "failed"],
  ]);

  // Tab presentation + TabIcon.
  const tabItem = presentTab(
    { id: "tab-2", kind: "conversation", threadId: "t2", workspaceId: "ws-1", draft: "" },
    null,
    undefined,
    undefined,
    new Set(),
    unreadMap,
  );
  expect(tabItem.unread).toBe("failed");

  const toggleUnread = vi.fn();
  const threads = [
    makeThread("t1"),
    makeThread("t2"),
    makeThread("t3"),
    makeThread("t4"),
    makeThread("t5"),
    makeThread("t6"),
  ];
  const hiddenUnreadMap = new Map<string, ThreadUnreadKind>([["t6", "failed"]]);
  const desktop = {
    library: {
      projects: [],
      workspaces: [
        {
          id: "ws-1",
          projectId: "p-1",
          kind: "project-root" as const,
          cwd: "/repo",
          createdAt: 1,
        },
      ],
      providers: [],
      credentials: [],
      models: [],
      settings: { defaultThinkingLevel: "off" as const },
      threads,
    },
    busy: false,
    error: null,
    mainModel: undefined,
    selectMainModel: () => {},
    refresh: async () => {
      throw new Error("unused");
    },
    reload: async () => {},
    act: async (action: () => Promise<void>) => {
      await action();
    },
    updateSettings: async () => {},
    clearError: () => {},
  } as DesktopLibraryController;

  await act(async () => {
    root!.render(
      createElement(ThreadActionsProvider, {
        desktop,
        onOverlay: () => {},
        unreadThreads: unreadMap,
        runningThreadIds: new Set(["t3"]),
        onToggleUnread: toggleUnread,
        children: createElement(
          "div",
          null,
          createElement(TabIcon, { item: tabItem }),
          createElement(ThreadItemStatus, {
            running: false,
            scheduled: false,
            worktree: false,
            unread: "completed",
          }),
          createElement(ThreadItemStatus, {
            running: true,
            scheduled: false,
            worktree: false,
            unread: "failed",
          }),
          createElement(ProjectGroup, {
            name: "Repo",
            workspace: desktop.library!.workspaces[0]!,
            threads,
            running: false,
            workspaceId: null,
            threadId: null,
            runningThreadIds: new Set<string>(),
            scheduledThreadIds: new Set<string>(),
            worktreeThreadIds: new Set<string>(),
            unreadThreads: hiddenUnreadMap,
            archived: false,
            openWorkspaces: new Set(["ws-1"]),
            onWorkspaceOpenChange: () => {},
            onSelect: () => {},
          }),
          createElement(ThreadContextMenu, {
            id: "t1",
            children: createElement("button", { id: "row-t1", type: "button" }, "Thread 1"),
          }),
          createElement(ThreadContextMenu, {
            id: "t3",
            children: createElement("button", { id: "row-t3", type: "button" }, "Thread 3"),
          }),
        ),
      }),
    );
  });

  // TabIcon shows failed unread badge; ThreadItemStatus shows completed dot and hides unread when running.
  expect(container.querySelector('[data-tab-unread="failed"]')).not.toBeNull();
  expect(container.querySelectorAll('[data-thread-unread="completed"]')).toHaveLength(1);
  expect(container.querySelector('[data-thread-unread="failed"]')).toBeNull();
  // ProjectGroup is open, but t6 is hidden below the 5-row fold -> project header surfaces failed unread badge!
  expect(container.querySelector('[data-project-unread="failed"]')).not.toBeNull();

  // Context menu on unread thread offers "Mark as read" and toggles unread state.
  await act(async () => {
    document.getElementById("row-t1")!.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 20,
        clientY: 20,
      }),
    );
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  const markRead = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
    node.textContent?.includes("Mark as read"),
  );
  expect(markRead).toBeDefined();
  await act(async () => {
    markRead!.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(toggleUnread).toHaveBeenCalledWith("t1");

  // Running thread hides "Mark as unread" so users don't mark an active run unread prematurely.
  await act(async () => {
    document.getElementById("row-t3")!.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 20,
        clientY: 20,
      }),
    );
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  const markUnread = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
    node.textContent?.includes("Mark as unread"),
  );
  expect(markUnread).toBeUndefined();
});

test("ThreadUnread preserves in-memory state when storage getItem throws on storage events and prefers failed on equal timestamps", () => {
  let failGet = false;
  const backing = createMemoryStorage();
  const flakyStorage = {
    getItem: (k: string) => {
      if (failGet) throw new Error("storage blocked");
      return backing.getItem(k);
    },
    setItem: (k: string, v: string) => {
      backing.setItem(k, v);
    },
  };

  // Equal-timestamp duplicate prefers failed over completed.
  backing.setItem(
    "eta.thread-unread.v1",
    JSON.stringify({
      version: 1,
      entries: [
        { threadId: "t-tie", kind: "completed", updatedAt: 1000 },
        { threadId: "t-tie", kind: "failed", updatedAt: 1000 },
      ],
    }),
  );
  const store = new ThreadUnread(flakyStorage, () => 2000);
  expect(store.getKind("t-tie")).toBe("failed");

  // When storage.getItem throws during a cross-window storage event, in-memory unread state survives.
  const target = new EventTarget();
  const disconnect = store.connect(target);
  const listener = vi.fn();
  store.subscribe(listener);
  failGet = true;
  target.dispatchEvent(Object.assign(new Event("storage"), { key: "eta.thread-unread.v1" }));
  expect(store.getKind("t-tie")).toBe("failed");
  expect(listener).not.toHaveBeenCalled();
  disconnect();
});
