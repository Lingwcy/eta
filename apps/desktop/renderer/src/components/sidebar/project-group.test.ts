// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import { ProjectGroup } from "./project-group";

vi.mock("../threads/thread-actions", () => ({
  ThreadContextMenu: ({ children }: { children: unknown }) => children,
}));

type Workspace = DesktopLibrary["workspaces"][number];
type Thread = DesktopLibrary["threads"][number];
const workspace = (id: string, kind: Workspace["kind"]) =>
  ({ id, kind, projectId: "project", cwd: `/repo/${id}` }) as Workspace;
const thread = (id: string) => ({ id, title: id }) as Thread;

let root: Root;
let container: HTMLElement;
beforeEach(() => {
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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const row = (title: string) => container.querySelector<HTMLButtonElement>(`[title="${title}"]`);

async function render(threadId: string | null, onNew: (id: string) => void = () => {}) {
  const idle = new Set<string>();
  await act(async () =>
    root.render(
      createElement(ProjectGroup, {
        name: "Repo",
        workspace: workspace("root", "project-root" as Workspace["kind"]),
        threads: [thread("main-chat")],
        running: false,
        worktrees: [
          {
            name: "feature",
            workspace: workspace("feature", "worktree"),
            threads: [thread("branch-chat")],
            running: false,
          },
          { name: "idle", workspace: workspace("idle", "worktree"), threads: [], running: false },
        ],
        workspaceId: null,
        threadId,
        runningThreadIds: idle,
        scheduledThreadIds: idle,
        worktreeThreadIds: idle,
        archived: false,
        onSelect: () => {},
        onNew,
      }),
    ),
  );
}

test("opening a chat reveals its project once and respects a later collapse", async () => {
  await render(null);
  expect(row("main-chat")).toBeNull();
  await render("main-chat");
  expect(row("main-chat")).not.toBeNull();
  await act(async () => row("/repo/root")!.click());
  await render("main-chat");
  expect(row("/repo/root")!.getAttribute("aria-expanded")).toBe("false");
});

test("a chat in a worktree reveals both levels, and empty worktrees take no row", async () => {
  await render("branch-chat");
  expect(row("/repo/feature")).not.toBeNull();
  expect(row("branch-chat")).not.toBeNull();
  expect(row("/repo/idle")).toBeNull();
});

test("the row action starts a chat in that project without toggling it", async () => {
  const onNew = vi.fn();
  await render(null, onNew);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label$="· Repo"]')!.click(),
  );
  expect(onNew).toHaveBeenCalledExactlyOnceWith("root");
  expect(row("/repo/root")!.getAttribute("aria-expanded")).toBe("false");
});

test("running threads in projects and worktrees display their live activity badge", async () => {
  const idle = new Set<string>();
  const runningThreadIds = new Set(["main-chat", "branch-chat"]);
  const threadActivities = new Map([
    ["main-chat", { badge: "python" as const, summary: "python3 train.py" }],
    ["branch-chat", { badge: "git" as const, summary: "git diff" }],
  ]);
  await act(async () =>
    root.render(
      createElement(ProjectGroup, {
        name: "Repo",
        workspace: workspace("root", "project-root" as Workspace["kind"]),
        threads: [thread("main-chat")],
        running: true,
        worktrees: [
          {
            name: "feature",
            workspace: workspace("feature", "worktree"),
            threads: [thread("branch-chat")],
            running: true,
          },
        ],
        workspaceId: null,
        threadId: "branch-chat",
        runningThreadIds,
        threadActivities,
        scheduledThreadIds: idle,
        worktreeThreadIds: idle,
        archived: false,
        onSelect: () => {},
      }),
    ),
  );
  expect(
    row("main-chat")?.querySelector("[data-activity-badge]")?.getAttribute("data-activity-badge"),
  ).toBe("python");
  expect(
    row("branch-chat")?.querySelector("[data-activity-badge]")?.getAttribute("data-activity-badge"),
  ).toBe("git");
});
