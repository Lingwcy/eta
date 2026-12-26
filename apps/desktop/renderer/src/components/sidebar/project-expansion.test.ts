// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { SchedulesController } from "@/agent/use-schedules";
import { DesktopSidebar } from "@/components/desktop-sidebar";
import { ToastProvider } from "@/components/ui/toast";
import { i18n } from "@/i18n";
import {
  readOpenProjects,
  restoreOpenProjects,
  setProjectOpen,
  SIDEBAR_OPEN_PROJECTS_STORAGE_KEY,
  writeOpenProjects,
} from "./project-expansion";

let root: Root | undefined;
const animations = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getAnimations");

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
  if (animations) Object.defineProperty(HTMLElement.prototype, "getAnimations", animations);
  else Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
});

function setupDom() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("eta", {
    subscribeUpdate: () => () => {},
    updateState: async () => ({ status: "unsupported" }),
  });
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
}

function makeThread(
  id: string,
  projectId: string,
  workspaceId: string,
  title: string,
  modifiedAt: number,
): DesktopLibrary["threads"][number] {
  return {
    id,
    projectId,
    workspaceId,
    title,
    createdAt: modifiedAt,
    sessionRef: {
      backendId: "eta",
      metadata: {
        id,
        cwd: `/repo/${workspaceId}`,
        path: `/repo/${workspaceId}/${id}`,
        createdAt: modifiedAt,
        modifiedAt,
        storageVersion: 1,
      },
    },
  };
}

function makeLibrary(overrides?: Partial<DesktopLibrary>): DesktopLibrary {
  return {
    projects: [
      {
        id: "proj-a",
        environmentId: "local",
        name: "Alpha",
        rootPath: "/repo/alpha",
        createdAt: 1,
      },
      {
        id: "proj-b",
        environmentId: "local",
        name: "Beta",
        rootPath: "/repo/beta",
        createdAt: 2,
      },
    ],
    workspaces: [
      {
        id: "ws-a",
        projectId: "proj-a",
        cwd: "/repo/alpha",
        kind: "project-root",
        createdAt: 1,
      },
      {
        id: "ws-b",
        projectId: "proj-b",
        cwd: "/repo/beta",
        kind: "project-root",
        createdAt: 2,
      },
    ],
    threads: [
      makeThread("t-a1", "proj-a", "ws-a", "Alpha 1", 100),
      makeThread("t-b1", "proj-b", "ws-b", "Beta 1", 700),
      makeThread("t-b2", "proj-b", "ws-b", "Beta 2", 600),
      makeThread("t-b3", "proj-b", "ws-b", "Beta 3", 500),
      makeThread("t-b4", "proj-b", "ws-b", "Beta 4", 400),
      makeThread("t-b5", "proj-b", "ws-b", "Beta 5", 300),
      makeThread("t-b6", "proj-b", "ws-b", "Beta 6", 200),
      makeThread("t-b7", "proj-b", "ws-b", "Beta 7", 100),
    ],
    models: [],
    providers: [],
    credentials: [],
    settings: { defaultThinkingLevel: "off" },
    ...overrides,
  };
}

const emptySchedules: SchedulesController = {
  snapshot: { snapshots: [] },
  error: undefined,
  refresh: async () => {},
  mutate: async () => {
    throw new Error("Unexpected mutate");
  },
};

function renderSidebar(props: {
  library: DesktopLibrary | null;
  workspaceId: string | null;
  threadId: string | null;
  scheduleView?: boolean;
  collapsed?: boolean;
}) {
  return createElement(
    ToastProvider,
    null,
    createElement(DesktopSidebar, {
      library: props.library,
      schedules: emptySchedules,
      scheduleView: props.scheduleView ?? false,
      onScheduleView: () => {},
      onScheduleSaved: () => {},
      runningThreadIds: new Set<string>(),
      workspaceId: props.workspaceId,
      threadId: props.threadId,
      busy: false,
      collapsed: props.collapsed ?? false,
      onExpand: () => {},
      onSelect: () => {},
      onNew: () => {},
      onChoose: () => {},
      onSettings: () => {},
      onSkills: () => {},
    }),
  );
}

function projectButton(cwd: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.title === cwd,
  )!;
}

function threadButton(title: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.title === title,
  );
}

describe("project-expansion storage", () => {
  test("validates serialized data, ignores corrupt entries, and handles prototype-like IDs", () => {
    expect(restoreOpenProjects(null).size).toBe(0);
    expect(restoreOpenProjects({ version: 2, openIds: ["ws-a"] }).size).toBe(0);
    expect(restoreOpenProjects({ version: 1, openIds: "ws-a" }).size).toBe(0);
    const restored = restoreOpenProjects({
      version: 1,
      openIds: ["", 42, null, "constructor", "__proto__", "toString", "constructor"],
    });
    expect([...restored]).toEqual(["constructor", "__proto__", "toString"]);

    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    writeOpenProjects(storage, restored);
    expect([...readOpenProjects(storage)]).toEqual(["constructor", "__proto__", "toString"]);
  });

  test("degrades gracefully when storage throws or contains malformed JSON", () => {
    const brokenRead = {
      getItem: () => "{broken",
    };
    expect(readOpenProjects(brokenRead).size).toBe(0);

    const throwingStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(readOpenProjects(throwingStorage).size).toBe(0);
    expect(() => writeOpenProjects(throwingStorage, new Set(["ws-a"]))).not.toThrow();
  });

  test("setProjectOpen ignores empty keys, preserves identity on no-op, and caps entries", () => {
    const initial = new Set(["ws-a"]);
    expect(setProjectOpen(initial, "", true)).toBe(initial);
    expect(setProjectOpen(initial, "ws-a", true)).toBe(initial);
    expect(setProjectOpen(initial, "ws-b", false)).toBe(initial);

    let current: ReadonlySet<string> = new Set();
    for (let i = 0; i < 505; i++) current = setProjectOpen(current, `ws-${i}`, true);
    expect(current.size).toBe(500);
    expect(current.has("ws-0")).toBe(false);
    expect(current.has("ws-504")).toBe(true);
  });
});

describe("DesktopSidebar project expansion and active-thread reveal", () => {
  test("auto-reveals the active thread's project when library loads and keeps older active thread visible", async () => {
    setupDom();
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    // Mount before library arrives (startup race).
    await act(async () =>
      root!.render(renderSidebar({ library: null, workspaceId: "ws-b", threadId: "t-b7" })),
    );

    const library = makeLibrary();
    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: "ws-b", threadId: "t-b7" })),
    );

    expect(projectButton("/repo/alpha").getAttribute("aria-expanded")).toBe("false");
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("true");
    const activeRow = threadButton("Beta 7");
    expect(activeRow).toBeDefined();
    expect(activeRow?.getAttribute("aria-current")).toBe("page");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  test("respects manual collapse, highlights the collapsed folder, and re-reveals on thread switch", async () => {
    setupDom();
    const library = makeLibrary();
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: "ws-b", threadId: "t-b7" })),
    );
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("true");
    expect(projectButton("/repo/beta").className).not.toContain("bg-contrast/[0.08]");
    expect(threadButton("Beta 7")).toBeDefined();
    expect(threadButton("Beta 6")).toBeUndefined();

    // Expand and collapse "Show more": Beta 6 toggles while active Beta 7 remains visible.
    const showMore = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes(i18n.t("navigation:projectGroup.showMore")),
    )!;
    await act(async () => showMore.click());
    expect(threadButton("Beta 6")).toBeDefined();

    const showLess = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes(i18n.t("navigation:projectGroup.showLess")),
    )!;
    await act(async () => showLess.click());
    expect(threadButton("Beta 6")).toBeUndefined();
    expect(threadButton("Beta 7")).toBeDefined();

    // Manually collapse Beta folder: active thread hides and folder picks up the selected style.
    await act(async () => projectButton("/repo/beta").click());
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("false");
    expect(projectButton("/repo/beta").className).toContain("bg-contrast/[0.08]");
    expect(projectButton("/repo/beta").getAttribute("aria-current")).toBeNull();

    // Round-trip through Settings (threadId temporarily null) must not force Beta open again.
    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: null, threadId: null })),
    );
    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: "ws-b", threadId: "t-b7" })),
    );
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("false");

    // Switching to another thread (Alpha 1) and back to Beta 7 re-reveals Beta and Beta 7.
    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: "ws-a", threadId: "t-a1" })),
    );
    expect(projectButton("/repo/alpha").getAttribute("aria-expanded")).toBe("true");
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("false");

    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: "ws-b", threadId: "t-b7" })),
    );
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("true");
    expect(threadButton("Beta 7")).toBeDefined();
  });

  test("preserves open and expanded state across Recent/Schedules switches and across remounts", async () => {
    setupDom();
    const library = makeLibrary({
      projects: [
        {
          id: "proj-proto",
          environmentId: "local",
          name: "Proto",
          rootPath: "/repo/proto",
          createdAt: 1,
        },
        {
          id: "proj-b",
          environmentId: "local",
          name: "Beta",
          rootPath: "/repo/beta",
          createdAt: 2,
        },
      ],
      workspaces: [
        {
          id: "__proto__",
          projectId: "proj-proto",
          cwd: "/repo/proto",
          kind: "project-root",
          createdAt: 1,
        },
        {
          id: "constructor",
          projectId: "proj-b",
          cwd: "/repo/beta",
          kind: "project-root",
          createdAt: 2,
        },
      ],
      threads: [
        makeThread("t-p1", "proj-proto", "__proto__", "Proto 1", 100),
        makeThread("t-b1", "proj-b", "constructor", "Beta 1", 700),
        makeThread("t-b2", "proj-b", "constructor", "Beta 2", 600),
        makeThread("t-b3", "proj-b", "constructor", "Beta 3", 500),
        makeThread("t-b4", "proj-b", "constructor", "Beta 4", 400),
        makeThread("t-b5", "proj-b", "constructor", "Beta 5", 300),
        makeThread("t-b6", "proj-b", "constructor", "Beta 6", 200),
      ],
    });
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: "__proto__", threadId: null })),
    );
    expect(projectButton("/repo/proto").getAttribute("aria-expanded")).toBe("false");
    expect(projectButton("/repo/proto").getAttribute("aria-current")).toBe("page");

    // Open both projects and click "Show more" on Beta.
    await act(async () => projectButton("/repo/proto").click());
    await act(async () => projectButton("/repo/beta").click());
    const showMore = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes(i18n.t("navigation:projectGroup.showMore")),
    )!;
    await act(async () => showMore.click());
    expect(threadButton("Beta 6")).toBeDefined();

    // Switch to Recent view and back: open & expanded states survive.
    const recentButton = document.querySelector<HTMLButtonElement>(
      `[aria-label="${i18n.t("navigation:projectSidebar.recentChats")}"]`,
    )!;
    await act(async () => recentButton.click());
    await act(async () => recentButton.click());
    expect(projectButton("/repo/proto").getAttribute("aria-expanded")).toBe("true");
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("true");
    expect(threadButton("Beta 6")).toBeDefined();

    // Switch to Schedules view and back: open & expanded states still survive.
    await act(async () =>
      root!.render(
        renderSidebar({ library, workspaceId: "__proto__", threadId: null, scheduleView: true }),
      ),
    );
    await act(async () =>
      root!.render(
        renderSidebar({ library, workspaceId: "__proto__", threadId: null, scheduleView: false }),
      ),
    );
    expect(projectButton("/repo/proto").getAttribute("aria-expanded")).toBe("true");
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("true");
    expect(threadButton("Beta 6")).toBeDefined();

    // Remounting restores persisted open projects from localStorage (including __proto__ & constructor).
    await act(async () => root!.unmount());
    expect(localStorage.getItem(SIDEBAR_OPEN_PROJECTS_STORAGE_KEY)).toContain("__proto__");
    root = createRoot(container);
    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: null, threadId: null })),
    );
    expect(projectButton("/repo/proto").getAttribute("aria-expanded")).toBe("true");
    expect(projectButton("/repo/beta").getAttribute("aria-expanded")).toBe("true");
  });

  test("reveals the owning project-root group when the active thread runs in a worktree", async () => {
    setupDom();
    const library = makeLibrary({
      projects: [
        {
          id: "proj-a",
          environmentId: "local",
          name: "Alpha",
          rootPath: "/repo/alpha",
          createdAt: 1,
        },
      ],
      workspaces: [
        {
          id: "ws-root",
          projectId: "proj-a",
          cwd: "/repo/alpha",
          kind: "project-root",
          createdAt: 1,
        },
        {
          id: "ws-wt",
          projectId: "proj-a",
          cwd: "/repo/alpha-wt",
          kind: "worktree",
          createdAt: 2,
        },
      ],
      threads: [makeThread("t-wt", "proj-a", "ws-wt", "Worktree chat", 100)],
    });
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: "ws-wt", threadId: "t-wt" })),
    );

    expect(projectButton("/repo/alpha").getAttribute("aria-expanded")).toBe("true");
    expect(projectButton("/repo/alpha-wt")).toBeUndefined();
    expect(threadButton("Worktree chat")?.getAttribute("aria-current")).toBe("page");
  });

  test("reveals and persists both parent project and nested worktree checkout for a worktree-owned thread", async () => {
    setupDom();
    const worktreeThread: DesktopLibrary["threads"][number] = {
      ...makeThread("t-wt-nested", "proj-a", "ws-wt", "Nested worktree chat", 100),
      projectId: undefined,
    };
    const library = makeLibrary({
      projects: [
        {
          id: "proj-a",
          environmentId: "local",
          name: "Alpha",
          rootPath: "/repo/alpha",
          createdAt: 1,
        },
      ],
      workspaces: [
        {
          id: "ws-root",
          projectId: "proj-a",
          cwd: "/repo/alpha",
          kind: "project-root",
          createdAt: 1,
        },
        {
          id: "ws-wt",
          projectId: "proj-a",
          cwd: "/repo/alpha-wt",
          kind: "worktree",
          createdAt: 2,
        },
      ],
      threads: [worktreeThread],
    });
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () =>
      root!.render(renderSidebar({ library, workspaceId: "ws-wt", threadId: "t-wt-nested" })),
    );

    expect(projectButton("/repo/alpha").getAttribute("aria-expanded")).toBe("true");
    expect(projectButton("/repo/alpha-wt").getAttribute("aria-expanded")).toBe("true");
    expect(threadButton("Nested worktree chat")?.getAttribute("aria-current")).toBe("page");

    // Collapsing the nested worktree highlights the worktree row, not the open parent project.
    await act(async () => projectButton("/repo/alpha-wt").click());
    expect(projectButton("/repo/alpha-wt").getAttribute("aria-expanded")).toBe("false");
    expect(projectButton("/repo/alpha-wt").className).toContain("bg-contrast/[0.08]");
    expect(projectButton("/repo/alpha").className).not.toContain("bg-contrast/[0.08]");

    // Collapsing the parent project highlights the parent project folder.
    await act(async () => projectButton("/repo/alpha").click());
    expect(projectButton("/repo/alpha").getAttribute("aria-expanded")).toBe("false");
    expect(projectButton("/repo/alpha").className).toContain("bg-contrast/[0.08]");
  });
});
