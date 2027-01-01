// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import { i18n } from "@/i18n";
import { ProjectGroup } from "./project-group";

vi.mock("../threads/thread-actions", () => ({
  ThreadContextMenu: ({ children }: { children: unknown }) => children,
}));

type Workspace = DesktopLibrary["workspaces"][number];
type Thread = DesktopLibrary["threads"][number];

const makeWorkspace = (id: string, kind: Workspace["kind"], cwd = `/repo/${id}`) =>
  ({ id, kind, projectId: "project", cwd, createdAt: 1 }) as Workspace;
const makeThread = (id: string) => ({ id, title: id }) as Thread;

let root: Root | undefined;
let container: HTMLElement;

beforeEach(async () => {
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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  await i18n.changeLanguage("zh-CN");
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function openContextMenu(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: 80, clientY: 80 }),
    );
  });
}

async function flushAnimations() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  });
}

function findMenuItem(label: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === label,
  );
}

test("local project and worktree context menus trigger new chat, terminal, external editors, file manager, and copy path", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  const onNew = vi.fn();
  const onOpenTerminal = vi.fn();
  const onOpenTarget = vi.fn();
  const onOverlay = vi.fn();
  const idle = new Set<string>();
  const rootWorkspace = makeWorkspace("ws-root", "project-root", "/repo/eta");
  const branchWorkspace = makeWorkspace("ws-feat", "worktree", "/repo/eta-feat");

  await act(async () =>
    root!.render(
      createElement(ProjectGroup, {
        name: "eta",
        workspace: rootWorkspace,
        threads: [makeThread("t-main")],
        running: false,
        worktrees: [
          {
            name: "feat",
            workspace: branchWorkspace,
            threads: [makeThread("t-feat")],
            running: false,
          },
        ],
        workspaceId: null,
        threadId: "t-feat",
        runningThreadIds: idle,
        scheduledThreadIds: idle,
        worktreeThreadIds: new Set(["t-feat"]),
        archived: false,
        editors: [
          { id: "vscode", name: "Visual Studio Code" },
          { id: "cursor", name: "Cursor" },
        ],
        onSelect: () => {},
        onNew,
        onOpenTerminal,
        onOpenTarget,
        onOverlay,
      }),
    ),
  );

  const rootRow = container.querySelector<HTMLElement>('[title="/repo/eta"]')!;
  const branchRow = container.querySelector<HTMLElement>('[title="/repo/eta-feat"]')!;

  // 1. Open in terminal from project root context menu.
  await openContextMenu(rootRow);
  expect(onOverlay).toHaveBeenCalledWith(true);
  const openTerminalItem = findMenuItem("Open in terminal");
  expect(openTerminalItem).toBeDefined();
  await act(async () => openTerminalItem!.click());
  expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith(rootWorkspace, "eta");
  expect(onOverlay).toHaveBeenLastCalledWith(false);
  await flushAnimations();
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0);

  // 2. Open with submenu lists detected editors and file manager options.
  await openContextMenu(rootRow);
  const openWithTrigger = findMenuItem("Open with");
  expect(openWithTrigger).toBeDefined();
  await act(async () => openWithTrigger!.click());
  const cursorItem = findMenuItem("Cursor");
  expect(cursorItem).toBeDefined();
  await act(async () => cursorItem!.click());
  expect(onOpenTarget).toHaveBeenLastCalledWith("ws-root", { kind: "editor", editorId: "cursor" });
  expect(onOverlay).toHaveBeenLastCalledWith(false);
  await flushAnimations();
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0);

  // 2b. Open in file manager & reveal in file manager from Open with submenu.
  await openContextMenu(rootRow);
  await act(async () => findMenuItem("Open with")!.click());
  const openFolderItem = findMenuItem("Open in Finder") ?? findMenuItem("Open in file manager");
  expect(openFolderItem).toBeDefined();
  await act(async () => openFolderItem!.click());
  expect(onOpenTarget).toHaveBeenLastCalledWith("ws-root", { kind: "default" });
  await flushAnimations();

  await openContextMenu(rootRow);
  await act(async () => findMenuItem("Open with")!.click());
  const revealItem = findMenuItem("Show in Finder") ?? findMenuItem("Show in file manager");
  expect(revealItem).toBeDefined();
  await act(async () => revealItem!.click());
  expect(onOpenTarget).toHaveBeenLastCalledWith("ws-root", { kind: "reveal" });
  await flushAnimations();
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0);

  // 3. Copy path on nested worktree copies that worktree's exact directory path.
  await openContextMenu(branchRow);
  const copyItem = findMenuItem("Copy path");
  expect(copyItem).toBeDefined();
  await act(async () => copyItem!.click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith("/repo/eta-feat");
  await flushAnimations();

  // 4. New chat on nested worktree targets that worktree workspace ID.
  await openContextMenu(branchRow);
  const newChatItem = findMenuItem("New chat");
  expect(newChatItem).toBeDefined();
  await act(async () => newChatItem!.click());
  expect(onNew).toHaveBeenCalledExactlyOnceWith("ws-feat");
  await flushAnimations();
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0);
});

test("cloud projects hide local-only terminal and open-with actions while keeping new chat and copy path", async () => {
  const onNew = vi.fn();
  const onOpenTerminal = vi.fn();
  const onOpenTarget = vi.fn();
  const idle = new Set<string>();
  const cloudWorkspace = makeWorkspace("bot:ws-cloud", "project-root", "/srv/bot/repo");

  await act(async () =>
    root!.render(
      createElement(ProjectGroup, {
        name: "cloud-repo",
        workspace: cloudWorkspace,
        threads: [],
        running: false,
        workspaceId: null,
        threadId: null,
        runningThreadIds: idle,
        scheduledThreadIds: idle,
        worktreeThreadIds: idle,
        archived: false,
        editors: [{ id: "vscode", name: "Visual Studio Code" }],
        onSelect: () => {},
        onNew,
        onOpenTerminal,
        onOpenTarget,
      }),
    ),
  );

  const cloudRow = container.querySelector<HTMLElement>('[title="/srv/bot/repo"]')!;
  await openContextMenu(cloudRow);
  expect(findMenuItem("New chat")).toBeDefined();
  expect(findMenuItem("Copy path")).toBeDefined();
  expect(findMenuItem("Open in terminal")).toBeUndefined();
  expect(findMenuItem("Open with")).toBeUndefined();
});

test("unmounting an open project context menu releases overlay state and archived projects hide new chat", async () => {
  const onOverlay = vi.fn();
  const idle = new Set<string>();
  const workspace = makeWorkspace("ws-arch", "project-root", "/repo/archived");

  await act(async () =>
    root!.render(
      createElement(ProjectGroup, {
        name: "archived",
        workspace,
        threads: [],
        running: false,
        workspaceId: null,
        threadId: null,
        runningThreadIds: idle,
        scheduledThreadIds: idle,
        worktreeThreadIds: idle,
        archived: true,
        onSelect: () => {},
        onNew: vi.fn(),
        onOpenTerminal: vi.fn(),
        onOpenTarget: vi.fn(),
        onOverlay,
      }),
    ),
  );

  const row = container.querySelector<HTMLElement>('[title="/repo/archived"]')!;
  await openContextMenu(row);
  expect(onOverlay).toHaveBeenLastCalledWith(true);
  expect(findMenuItem("New chat")).toBeUndefined();
  expect(findMenuItem("Open in terminal")).toBeDefined();

  await act(async () => root!.render(null));
  expect(onOverlay).toHaveBeenLastCalledWith(false);
});
