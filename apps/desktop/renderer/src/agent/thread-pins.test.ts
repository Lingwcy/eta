// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { ThreadMetadata } from "@eta/core/shared/threads";
import type { DesktopLibrary } from "../../../src/bridge.ts";
import { i18n } from "@/i18n";
import { ThreadPins, sortThreadsWithPins } from "./thread-pins";
import { useDesktopLibrary } from "./use-desktop-library";
import { visibleThreads } from "@/components/sidebar/visible-threads";
import { RecentThreads } from "@/components/sidebar/recent-threads";
import { ProjectGroup } from "@/components/sidebar/project-group";
import { ThreadActionsProvider, ThreadContextMenu } from "@/components/threads/thread-actions";
import { Dialog } from "@/components/ui/dialog";
import { ThreadSearchContent } from "@/components/sidebar/thread-search-content";

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  vi.unstubAllGlobals();
  await i18n.changeLanguage("zh-CN");
});

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, value: string) => {
      data.set(k, value);
    },
  };
}

function makeThread(
  id: string,
  opts: {
    workspaceId?: string;
    projectId?: string | null;
    modifiedAt?: number;
    archivedAt?: number;
  } = {},
): ThreadMetadata {
  const modifiedAt = opts.modifiedAt ?? 100;
  return {
    id,
    workspaceId: opts.workspaceId ?? "ws-1",
    projectId: opts.projectId ?? "p-1",
    title: `Chat ${id}`,
    createdAt: modifiedAt,
    ...(opts.archivedAt !== undefined ? { archivedAt: opts.archivedAt } : {}),
    sessionRef: {
      backendId: "eta",
      metadata: {
        id,
        cwd: "/repo/eta",
        path: `/repo/eta/${id}`,
        createdAt: modifiedAt,
        modifiedAt,
        storageVersion: 1,
      },
    },
  };
}

test("ThreadPins persists and reopens prototype-hazard keys, validates corrupt storage, and syncs across windows", () => {
  const storage = memoryStorage();
  let now = 1000;
  const first = new ThreadPins(storage, () => now);
  const second = new ThreadPins(storage, () => now);
  const bus = new EventTarget();
  const disconnect = second.connect(bus);

  // Supports prototype-name IDs cleanly on both writes and reopen.
  expect(first.toggle("constructor")).toBe(true);
  now = 2000;
  first.pin("__proto__");
  now = 3000;
  first.pin("bot:cloud-1");
  // Rejects empty ID without corrupting stored pins.
  first.pin("");

  const reopened = new ThreadPins(storage);
  expect([...reopened.getSnapshot().ids]).toEqual(["bot:cloud-1", "__proto__", "constructor"]);
  expect(reopened.isPinned("toString")).toBe(false);

  // Cross-window storage event updates peer instances.
  bus.dispatchEvent(new StorageEvent("storage", { key: "eta.thread-pins.v1" }));
  expect(second.isPinned("__proto__")).toBe(true);

  expect(first.toggle("__proto__")).toBe(false);
  expect(first.isPinned("__proto__")).toBe(false);
  expect(new ThreadPins(storage).isPinned("__proto__")).toBe(false);

  // Corrupted or non-finite timestamps are discarded cleanly without throwing.
  const corrupt = memoryStorage({
    "eta.thread-pins.v1": JSON.stringify({
      version: 1,
      pins: [
        { threadId: "valid", pinnedAt: 500 },
        { threadId: "", pinnedAt: 600 },
        { threadId: "bad-time", pinnedAt: Number.POSITIVE_INFINITY },
        { threadId: "neg", pinnedAt: -5 },
      ],
    }),
  });
  expect([...new ThreadPins(corrupt).getSnapshot().ids]).toEqual(["valid"]);

  disconnect();
});

test("ThreadPins preserves in-memory pins when storage writes fail, handles storage clear events, and validates toggle return", () => {
  const backing = new Map<string, string>();
  let failWrites = true;
  const flakyStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, value: string) => {
      if (failWrites) throw new DOMException("Quota exceeded", "QuotaExceededError");
      backing.set(k, value);
    },
  };

  let now = 1000;
  const pins = new ThreadPins(flakyStorage, () => now);
  pins.pin("t1");
  now = 2000;
  pins.pin("t2");
  expect([...pins.getSnapshot().ids]).toEqual(["t2", "t1"]);

  pins.unpin("t1");
  expect([...pins.getSnapshot().ids]).toEqual(["t2"]);

  // Once storage recovers, the next write persists the full in-memory set.
  failWrites = false;
  now = 3000;
  pins.pin("t3");
  expect([...new ThreadPins(flakyStorage).getSnapshot().ids]).toEqual(["t3", "t2"]);

  // Cross-window storage.clear() dispatches StorageEvent with key === null.
  const bus = new EventTarget();
  const disconnect = pins.connect(bus);
  backing.clear();
  bus.dispatchEvent(new StorageEvent("storage", { key: null }));
  expect([...pins.getSnapshot().ids]).toEqual([]);
  disconnect();

  // Invalid clock value does not pin and toggle accurately returns false.
  const invalidClockPins = new ThreadPins(memoryStorage(), () => Number.NaN);
  expect(invalidClockPins.toggle("t-invalid")).toBe(false);
  expect(invalidClockPins.isPinned("t-invalid")).toBe(false);
});

test("sortThreadsWithPins and visibleThreads surface pinned chats first and keep them above the fold", () => {
  const threads = [
    makeThread("t1", { modifiedAt: 600 }),
    makeThread("t2", { modifiedAt: 500 }),
    makeThread("t3", { modifiedAt: 400 }),
    makeThread("t4", { modifiedAt: 300 }),
    makeThread("t5", { modifiedAt: 200 }),
    makeThread("t6", { modifiedAt: 100 }),
    makeThread("t7", { modifiedAt: 50 }),
  ];
  const order = new Map([
    ["t6", 100],
    ["t7", 200],
  ]);
  const sorted = sortThreadsWithPins(threads, order);
  expect(sorted.map((t) => t.id)).toEqual(["t7", "t6", "t1", "t2", "t3", "t4", "t5"]);

  // Collapsed visibleThreads keeps all pinned chats visible even if > 5 threads are pinned.
  const sixPins = new Set(["t1", "t2", "t3", "t4", "t5", "t6"]);
  expect(
    visibleThreads(threads, { expanded: false, threadId: null, pinnedThreadIds: sixPins }).map(
      (t) => t.id,
    ),
  ).toEqual(["t1", "t2", "t3", "t4", "t5", "t6"]);
});

test("ThreadContextMenu pins, unpins (including archived pinned threads), and clears pin on delete", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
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
  await i18n.changeLanguage("en");

  const activeThread = makeThread("a");
  const archivedPinned = makeThread("b", { archivedAt: 999 });
  const library: DesktopLibrary = {
    projects: [],
    workspaces: [],
    threads: [activeThread, archivedPinned],
    models: [],
    providers: [],
    credentials: [],
    settings: { defaultThinkingLevel: "off", locale: "en" },
  };
  const deleteThread = vi.fn(async () => {});
  vi.stubGlobal("eta", {
    library: async () => library,
    subscribeLibrary: () => () => {},
    deleteThread,
  });

  const pinnedIds = new Set<string>(["b"]);
  const onTogglePin = vi.fn((id: string) => {
    if (pinnedIds.has(id)) pinnedIds.delete(id);
    else pinnedIds.add(id);
  });
  const onDeleteThread = vi.fn((id: string) => pinnedIds.delete(id));

  function Host() {
    const desktop = useDesktopLibrary();
    return createElement(ThreadActionsProvider, {
      desktop,
      onOverlay: () => {},
      pinnedThreadIds: new Set(pinnedIds),
      onTogglePin,
      onDeleteThread,
      children: ["a", "b"].map((id) =>
        createElement(ThreadContextMenu, {
          id,
          key: id,
          children: createElement("button", { id }, id),
        }),
      ),
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Host)));

  const flushRaf = () =>
    act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  const findItem = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === label,
    );

  // Pin active thread "a".
  await act(async () => {
    document
      .getElementById("a")!
      .dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: 40, clientY: 40 }),
      );
  });
  await act(async () => findItem("Pin")!.click());
  expect(onTogglePin).toHaveBeenLastCalledWith("a");
  await flushRaf();

  // Archived pinned thread "b" still offers Unpin so there is no one-way door.
  await act(async () => {
    document
      .getElementById("b")!
      .dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: 40, clientY: 40 }),
      );
  });
  await act(async () => findItem("Unpin")!.click());
  expect(onTogglePin).toHaveBeenLastCalledWith("b");
  await flushRaf();

  // Deleting pinned thread "a" invokes onDeleteThread cleanup.
  await act(async () => {
    document
      .getElementById("a")!
      .dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: 40, clientY: 40 }),
      );
  });
  await act(async () => findItem("Delete permanently")!.click());
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await Promise.resolve();
  });
  expect(deleteThread).toHaveBeenCalledExactlyOnceWith("a");
  expect(onDeleteThread).toHaveBeenCalledExactlyOnceWith("a");
});

test("RecentThreads, ProjectGroup, and Command Palette surface pinned badges, sections, and Pin/Unpin quick actions", async () => {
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
  await i18n.changeLanguage("en");

  const t1 = makeThread("t1", { modifiedAt: 300 });
  const t2 = makeThread("t2", { modifiedAt: 100 });
  const workspace = {
    id: "ws-1",
    projectId: "p-1",
    kind: "project-root" as const,
    cwd: "/repo/eta",
    createdAt: 1,
  };
  const library: DesktopLibrary = {
    projects: [
      { id: "p-1", environmentId: "local", name: "eta", rootPath: "/repo/eta", createdAt: 1 },
    ],
    workspaces: [workspace],
    threads: [t1, t2],
    models: [],
    providers: [],
    credentials: [],
    settings: { defaultThinkingLevel: "off", locale: "en" },
  };
  const pinnedIds = new Set(["t2"]);
  const pinnedOrder = new Map([["t2", 900]]);
  const idle = new Set<string>();

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  // RecentThreads shows a dedicated Pinned section above Today without duplicating "t2".
  await act(async () =>
    root!.render(
      createElement(RecentThreads, {
        library,
        visits: [
          { threadId: "t1", visitedAt: Date.now() },
          { threadId: "t2", visitedAt: Date.now() },
        ],
        archived: false,
        selected: null,
        running: idle,
        scheduled: idle,
        worktrees: idle,
        pinned: pinnedIds,
        pinnedOrder,
        onSelect: () => {},
      }),
    ),
  );
  const headings = [...container.querySelectorAll("section > p")].map((el) => el.textContent);
  expect(headings).toEqual(["Pinned", "Today"]);
  expect(container.querySelectorAll("button")).toHaveLength(2);
  expect(container.querySelector('[aria-label="Pinned"]')).not.toBeNull();

  // ProjectGroup renders the Pinned status badge on pinned chats.
  await act(async () =>
    root!.render(
      createElement(ProjectGroup, {
        name: "eta",
        workspace,
        threads: [t2, t1],
        running: false,
        workspaceId: "ws-1",
        threadId: "t1",
        runningThreadIds: idle,
        scheduledThreadIds: idle,
        worktreeThreadIds: idle,
        pinnedThreadIds: pinnedIds,
        archived: false,
        onSelect: () => {},
      }),
    ),
  );
  expect(container.querySelector('[aria-label="Pinned"]')).not.toBeNull();

  // Command Palette sorts pinned chats first and offers Pin/Unpin chat quick action.
  const onTogglePinChat = vi.fn();
  const onClose = vi.fn();
  await act(async () =>
    root!.render(
      createElement(
        Dialog,
        { open: true },
        createElement(ThreadSearchContent, {
          library,
          archived: false,
          busy: false,
          canCreate: true,
          runningThreadIds: idle,
          pinnedThreadIds: pinnedIds,
          pinnedThreadOrder: pinnedOrder,
          activeThreadPinned: true,
          onTogglePinChat,
          onSelect: () => {},
          onNew: () => {},
          onChoose: () => {},
          onSkills: () => {},
          onClose,
        }),
      ),
    ),
  );
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
    (el) => el.textContent ?? "",
  );
  expect(options[0]).toContain("Chat t2");
  expect(options[1]).toContain("Chat t1");
  const unpinAction = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
    el.textContent?.includes("Unpin chat"),
  );
  expect(unpinAction).toBeDefined();
  await act(async () => unpinAction!.click());
  expect(onClose).toHaveBeenCalledOnce();
  expect(onTogglePinChat).toHaveBeenCalledOnce();
});
