// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { useDesktopShell } from "./use-desktop-shell";

const fixture = vi.hoisted(() => ({
  github: false,
  diff: false,
  openDiff: undefined as (() => void) | undefined,
  tabs: [{ id: "draft", kind: "conversation", workspaceId: "workspace", draft: "" }] as Array<{
    id: string;
    kind: string;
    workspaceId?: string | null;
    draft?: string;
  }>,
  activeId: "draft",
  history: ["draft"] as string[],
  historyIndex: 0,
  select: vi.fn(),
  newConversation: vi.fn(() => "new-conv"),
  updateConversation: vi.fn(),
}));
vi.mock("./use-desktop-library", () => ({
  useDesktopLibrary: () => ({
    library: {
      projects: [{ id: "project", name: "Repo" }],
      workspaces: [{ id: "workspace", projectId: "project", kind: "project-root" }],
      threads: [],
    },
  }),
}));
vi.mock("./use-schedules", () => ({ useSchedules: () => ({}) }));
vi.mock("./use-subagents", () => ({ useSubagents: () => ({ agents: [], revision: 0 }) }));
vi.mock("./use-desktop-tabs", () => ({
  useDesktopTabs: () => {
    const state = {
      tabs: fixture.tabs,
      activeId: fixture.activeId,
      history: fixture.history,
      historyIndex: fixture.historyIndex,
    };
    return {
      state,
      activity: {
        subscribeEvents: () => () => {},
      },
      tabs: {
        get activeTab() {
          return fixture.tabs.find((tab) => tab.id === fixture.activeId) ?? fixture.tabs[0];
        },
        getSnapshot: () => state,
        select: fixture.select,
        newConversation: fixture.newConversation,
        updateConversation: fixture.updateConversation,
      },
    };
  },
}));
vi.mock("./use-project-git", () => ({
  useProjectGit: () => ({ info: fixture.github ? { status: "ready", github: {} } : undefined }),
}));
vi.mock("./use-code-diff", () => ({
  useCodeDiff: ({ onOpen }: { onOpen: () => void }) => {
    fixture.openDiff = onOpen;
    return { available: fixture.diff };
  },
}));
vi.mock("./use-desktop-shortcuts", () => ({ useDesktopShortcuts: () => () => {} }));
vi.mock("@/browser/use-browser-pages", () => ({ useBrowserPages: () => ({ pages: [] }) }));
vi.mock("./use-tab-presentations", () => ({ useTabPresentations: () => ({ items: [] }) }));

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  fixture.github = false;
  fixture.diff = false;
  fixture.openDiff = undefined;
  fixture.tabs = [{ id: "draft", kind: "conversation", workspaceId: "workspace", draft: "" }];
  fixture.activeId = "draft";
  fixture.history = ["draft"];
  fixture.historyIndex = 0;
  fixture.select.mockReset();
  fixture.newConversation.mockClear();
  fixture.updateConversation.mockReset();
});

test.each(["github", "diff"] as const)(
  "%s availability does not open the sidebar; users can open and close it",
  async (kind) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.defineProperty(window, "eta", { configurable: true, value: {} });
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    function Harness() {
      const shell = useDesktopShell();
      return createElement(
        "button",
        {
          disabled: !shell.inspectorAvailable,
          "aria-expanded": shell.inspectorOpen,
          onClick: shell.toggleInspector,
        },
        shell.inspectorContent,
      );
    }
    await act(async () => root!.render(createElement(Harness)));
    const button = container.querySelector("button")!;
    // Terminal keeps the right sidebar available on every conversation without auto-opening it.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toBe("terminal");
    fixture[kind] = true;
    await act(async () => root!.render(createElement(Harness)));
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await act(async () => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.textContent).toBe(kind);
    await act(async () => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("false");
  },
);

test("an explicit diff action opens the sidebar even when initially collapsed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "eta", { configurable: true, value: {} });
  fixture.diff = true;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  function Harness() {
    const shell = useDesktopShell();
    return createElement("div", { "aria-expanded": shell.inspectorOpen }, shell.inspectorContent);
  }
  await act(async () => root!.render(createElement(Harness)));
  expect(container.firstElementChild?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => fixture.openDiff!());
  expect(container.firstElementChild?.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toBe("diff");
});

test("toggleTerminal opens/closes the right inspector on the terminal tab and appendTerminalContextToDraft appends cleanly", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "eta", {
    configurable: true,
    value: {
      terminal: vi.fn(async () => null),
      subscribeTerminal: vi.fn(() => () => {}),
    },
  });
  fixture.tabs = [
    {
      id: "draft",
      kind: "conversation",
      workspaceId: "workspace",
      draft: "Investigate test failure",
    },
    { id: "settings-1", kind: "settings" },
  ];
  fixture.activeId = "settings-1";
  fixture.history = ["draft", "settings-1"];
  fixture.historyIndex = 1;

  let shell!: ReturnType<typeof useDesktopShell>;
  function Harness() {
    shell = useDesktopShell();
    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness)));

  expect(shell.inspectorOpen).toBe(false);
  await act(async () => shell.toggleTerminal());
  expect(shell.inspectorOpen).toBe(true);
  expect(shell.inspectorContent).toBe("terminal");

  await act(async () => shell.toggleTerminal());
  expect(shell.inspectorOpen).toBe(false);

  await act(async () => shell.appendTerminalContextToDraft("draft", "```terminal\nfail\n```"));
  expect(fixture.updateConversation).toHaveBeenCalledWith("draft", {
    draft: "Investigate test failure\n\n```terminal\nfail\n```\n",
  });
  expect(fixture.select).toHaveBeenCalledWith("draft");
});

test("openWorkspaceTerminal opens a workspace shell and openWorkspaceTarget invokes openFileTarget with error reporting", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const terminalCall = vi.fn(async () => ({
    terminalId: "term-1",
    targetKind: "local",
    cwd: "/repo/eta",
    shell: "/bin/zsh",
    cols: 80,
    rows: 24,
    status: "running",
  }));
  const openFileTarget = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("Editor missing"));
  Object.defineProperty(window, "eta", {
    configurable: true,
    value: {
      terminal: terminalCall,
      subscribeTerminal: vi.fn(() => () => {}),
      openFileTarget,
    },
  });

  let shell!: ReturnType<typeof useDesktopShell>;
  function Harness() {
    shell = useDesktopShell();
    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness)));

  await act(async () => {
    shell.openWorkspaceTerminal({ id: "ws-1", kind: "worktree", cwd: "/repo/eta-wt" }, "eta-wt");
  });
  expect(shell.inspectorOpen).toBe(true);
  expect(shell.inspectorContent).toBe("terminal");
  expect(terminalCall).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "create",
      target: { kind: "workspace", workspaceId: "ws-1" },
    }),
  );

  await act(async () => {
    shell.openWorkspaceTarget("ws-1", { kind: "editor", editorId: "cursor" });
    await Promise.resolve();
  });
  expect(openFileTarget).toHaveBeenNthCalledWith(1, {
    workspaceId: "ws-1",
    path: ".",
    mode: { kind: "editor", editorId: "cursor" },
  });
  expect(shell.actionError).toBeNull();

  await act(async () => {
    shell.openWorkspaceTarget("ws-1", { kind: "default" });
    await Promise.resolve();
  });
  expect(shell.actionError).not.toBeNull();

  // Overlapping project menus and thread overlays release independently.
  await act(async () => {
    shell.setProjectOverlay(true);
    shell.setProjectOverlay(true);
  });
  expect(shell.overlay).toBe(true);
  await act(async () => {
    shell.setProjectOverlay(false);
  });
  expect(shell.overlay).toBe(true);
  await act(async () => {
    shell.setProjectOverlay(false);
  });
  expect(shell.overlay).toBe(false);
});
