// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopLibrary } from "../../../src/bridge.ts";
import type {
  TerminalCommand,
  TerminalEvent,
  TerminalSessionInfo,
} from "../../../src/shared/terminal.ts";
import { i18n } from "@/i18n";
import type { ConversationTab } from "./desktop-tabs";
import { resolveTabTerminalTarget, useTerminal, type TerminalController } from "./use-terminal";

let root: Root | undefined;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  delete (window as Partial<Window>).eta;
  vi.unstubAllGlobals();
});

function makeLibrary(overrides?: Partial<DesktopLibrary>): DesktopLibrary {
  return {
    projects: [
      {
        id: "proj-local",
        environmentId: "local",
        name: "Eta",
        rootPath: "/Users/dev/eta",
        createdAt: 1,
      },
      {
        id: "bot:1:proj-cloud",
        environmentId: "local",
        name: "CloudRepo",
        rootPath: "/srv/cloud",
        createdAt: 1,
      },
    ],
    workspaces: [
      {
        id: "ws-root",
        kind: "project-root",
        projectId: "proj-local",
        cwd: "/Users/dev/eta",
        createdAt: 1,
      },
      {
        id: "ws-wt",
        kind: "worktree",
        projectId: "proj-local",
        cwd: "/Users/dev/eta/.worktrees/feat-pty",
        createdAt: 2,
      },
      {
        id: "bot:1:ws-cloud",
        kind: "project-root",
        projectId: "bot:1:proj-cloud",
        cwd: "/srv/cloud",
        createdAt: 3,
      },
      {
        id: "ws-temp",
        kind: "temporary",
        projectId: null,
        cwd: "/Users/dev/.eta/temporary/1968d2dc77297d3325051674b1234567",
        createdAt: 4,
      },
    ],
    threads: [
      {
        id: "thread-wt",
        workspaceId: "ws-wt",
        title: "Worktree thread",
        createdAt: 1,
        sessionRef: {
          backendId: "eta",
          metadata: {
            id: "s1",
            createdAt: 1,
            storageVersion: 1,
            path: "/tmp/s1",
            cwd: "/Users/dev/eta/.worktrees/feat-pty",
            modifiedAt: 1,
          },
        },
      },
      {
        id: "thread-ssh",
        workspaceId: "ws-root",
        ssh: { target: "prod-box", user: "deploy", remoteCwd: "/srv/app" },
        title: "SSH thread",
        createdAt: 2,
        sessionRef: {
          backendId: "eta",
          metadata: {
            id: "s2",
            createdAt: 2,
            storageVersion: 1,
            path: "/tmp/s2",
            cwd: "/srv/app",
            modifiedAt: 2,
          },
        },
      },
      {
        id: "bot:1:thread-cloud",
        workspaceId: "bot:1:ws-cloud",
        title: "Cloud thread",
        createdAt: 3,
        sessionRef: {
          backendId: "eta",
          metadata: {
            id: "s3",
            createdAt: 3,
            storageVersion: 1,
            path: "/tmp/s3",
            cwd: "/srv/cloud",
            modifiedAt: 3,
          },
        },
      },
    ],
    settings: {} as DesktopLibrary["settings"],
    models: [],
    providers: [],
    credentials: [],
    ...overrides,
  };
}

function makeTab(overrides: Partial<ConversationTab> = {}): ConversationTab {
  return {
    id: "tab-1",
    kind: "conversation",
    workspaceId: "ws-root",
    draft: "",
    ...overrides,
  };
}

function installTerminalBridge(
  handler?: (command: TerminalCommand) => Promise<TerminalSessionInfo | null>,
) {
  const listeners = new Set<(event: TerminalEvent) => void>();
  const commands: TerminalCommand[] = [];
  const terminal = vi.fn(async (command: TerminalCommand) => {
    commands.push(command);
    if (handler) return handler(command);
    if (command.type === "create") {
      return {
        terminalId: command.terminalId,
        tabId: command.tabId,
        targetKind: command.target.kind === "ssh" ? "ssh" : "local",
        shell: command.target.kind === "ssh" ? "ssh" : "/bin/zsh",
        cwd: command.target.kind === "ssh" ? undefined : "/Users/dev/eta",
        sshTarget:
          command.target.kind === "ssh" ? (command.target.binding?.target ?? "remote") : undefined,
        status: "running",
      } satisfies TerminalSessionInfo;
    }
    return null;
  });
  Object.defineProperty(window, "eta", {
    configurable: true,
    value: {
      terminal,
      terminalWrite: vi.fn(),
      terminalResize: vi.fn(),
      terminalAck: vi.fn(),
      subscribeTerminal: vi.fn((listener: (event: TerminalEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
    },
  });
  const emit = (event: TerminalEvent) => {
    for (const listener of listeners) listener(event);
  };
  return { terminal, commands, emit };
}

test("resolveTabTerminalTarget resolves workspace, authoritative worktree, SSH, cloud, and local-home targets", () => {
  const library = makeLibrary();

  // Local project root draft
  expect(resolveTabTerminalTarget(makeTab({ workspaceId: "ws-root" }), library)).toEqual({
    kind: "ready",
    target: { kind: "workspace", workspaceId: "ws-root" },
    targetLabel: "eta",
    isWorktree: false,
  });

  // Thread's authoritative worktree workspaceId beats stale tab.workspaceId
  expect(
    resolveTabTerminalTarget(makeTab({ threadId: "thread-wt", workspaceId: "ws-root" }), library),
  ).toEqual({
    kind: "ready",
    target: { kind: "workspace", threadId: "thread-wt", workspaceId: "ws-wt" },
    targetLabel: "feat-pty",
    isWorktree: true,
  });

  // Thread's authoritative SSH binding beats stale local tab fields
  expect(
    resolveTabTerminalTarget(
      makeTab({ threadId: "thread-ssh", workspaceId: "ws-root", environment: "local" }),
      library,
    ),
  ).toEqual({
    kind: "ready",
    target: {
      kind: "ssh",
      threadId: "thread-ssh",
      binding: { target: "prod-box", user: "deploy", remoteCwd: "/srv/app" },
    },
    targetLabel: "deploy@prod-box",
  });

  // Unconfigured SSH draft
  expect(
    resolveTabTerminalTarget(
      makeTab({ workspaceId: null, environment: "ssh", ssh: undefined }),
      library,
    ),
  ).toEqual({
    kind: "ssh-unconfigured",
    targetLabel: "SSH",
  });

  // Cloud Bot thread and cloud draft
  expect(
    resolveTabTerminalTarget(
      makeTab({ threadId: "bot:1:thread-cloud", workspaceId: "bot:1:ws-cloud" }),
      library,
    ),
  ).toEqual({
    kind: "cloud-unsupported",
    targetLabel: "CloudRepo",
  });
  expect(
    resolveTabTerminalTarget(makeTab({ workspaceId: null, environment: "cloud" }), library),
  ).toEqual({
    kind: "cloud-unsupported",
    targetLabel: "Terminal",
  });

  // Temporary workspace uses friendly label instead of raw UUID directory basename
  expect(resolveTabTerminalTarget(makeTab({ workspaceId: "ws-temp" }), library)).toEqual({
    kind: "ready",
    target: { kind: "workspace", workspaceId: "ws-temp" },
    targetLabel: "Temporary",
    isWorktree: false,
  });

  // Local draft without workspace falls back to local-home
  expect(resolveTabTerminalTarget(makeTab({ workspaceId: null }), library)).toEqual({
    kind: "ready",
    target: { kind: "local-home" },
    targetLabel: "Local",
  });
});

test("opening drawer auto-spawns first session, buffers early stdout before mount, and kills tab sessions on close", async () => {
  const { commands, emit } = installTerminalBridge();
  const library = makeLibrary();
  let controller!: TerminalController;

  function Harness({
    tabs,
    activeTab,
  }: {
    tabs: readonly ConversationTab[];
    activeTab: ConversationTab | undefined;
  }) {
    controller = useTerminal({ activeTab, tabs, library });
    return null;
  }

  const tabA = makeTab({ id: "constructor", workspaceId: "ws-root" });
  const tabB = makeTab({ id: "__proto__", threadId: "thread-wt", workspaceId: "ws-root" });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(Harness, { tabs: [tabA, tabB], activeTab: tabA }));
  });

  expect(controller.open).toBe(false);
  expect(commands).toHaveLength(0);

  // Opening drawer auto-spawns a session targeting ws-root.
  await act(async () => {
    controller.toggleTerminal(tabA.id);
  });
  expect(controller.open).toBe(true);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: "create",
    tabId: "constructor",
    target: { kind: "workspace", workspaceId: "ws-root" },
  });

  const sessionsA = controller.sessionsByTab.get("constructor")!;
  expect(sessionsA).toHaveLength(1);
  expect(sessionsA[0]!.status).toBe("running");
  expect(sessionsA[0]!.title).toBe("zsh");

  // Early output emitted before TerminalView attaches is buffered and flushed on attach.
  const firstId = sessionsA[0]!.id;
  emit({ type: "data", terminalId: firstId, data: "hello " });
  emit({ type: "data", terminalId: firstId, data: "world\r\n" });

  const received: string[] = [];
  const detach = controller.streamHub.attach(firstId, {
    write: (chunk) => received.push(chunk),
    clear: vi.fn(),
    focus: vi.fn(),
  });
  expect(received).toEqual(["hello ", "world\r\n"]);

  // Live output after attach routes directly without buffering.
  emit({ type: "data", terminalId: firstId, data: "$ " });
  expect(received).toEqual(["hello ", "world\r\n", "$ "]);
  detach();

  // Hiding and reopening preserves the running session without respawning.
  await act(async () => controller.toggleTerminal(tabA.id));
  expect(controller.open).toBe(false);
  await act(async () => controller.toggleTerminal(tabA.id));
  expect(controller.open).toBe(true);
  expect(commands).toHaveLength(1);
  expect(controller.sessionsByTab.get("constructor")).toHaveLength(1);

  // Closing conversation tab A sends kill-tab and removes its sessions.
  await act(async () => {
    root!.render(createElement(Harness, { tabs: [tabB], activeTab: tabB }));
  });
  expect(commands.some((cmd) => cmd.type === "kill-tab" && cmd.tabId === "constructor")).toBe(true);
  expect(controller.sessionsByTab.has("constructor")).toBe(false);
  // Switching to tab B while drawer is open auto-spawns its worktree terminal.
  expect(
    commands.some(
      (cmd) =>
        cmd.type === "create" &&
        cmd.tabId === "__proto__" &&
        cmd.target.kind === "workspace" &&
        cmd.target.workspaceId === "ws-wt",
    ),
  ).toBe(true);
});

test("restart replaces exited session in-place and in-flight create killed before resolution disposes itself", async () => {
  const pendingResolvers = new Map<string, (info: TerminalSessionInfo | null) => void>();
  const { commands, emit } = installTerminalBridge((command) => {
    if (command.type === "create") {
      return new Promise<TerminalSessionInfo | null>((resolve) => {
        pendingResolvers.set(command.terminalId, resolve);
      });
    }
    return Promise.resolve(null);
  });

  const library = makeLibrary();
  let controller!: TerminalController;
  function Harness({
    tabs,
    activeTab,
  }: {
    tabs: readonly ConversationTab[];
    activeTab: ConversationTab;
  }) {
    controller = useTerminal({ activeTab, tabs, library });
    return null;
  }

  const tab = makeTab({ id: "tab-1", workspaceId: "ws-root" });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(Harness, { tabs: [tab], activeTab: tab }));
  });

  await act(async () => controller.openTerminal(tab.id));
  const initialId = controller.sessionsByTab.get(tab.id)![0]!.id;

  // Exit arrives BEFORE create resolves — must stay exited when create finishes!
  await act(async () => {
    emit({ type: "exit", terminalId: initialId, exitCode: 127 });
  });
  await act(async () => {
    pendingResolvers.get(initialId)!({
      terminalId: initialId,
      tabId: tab.id,
      targetKind: "local",
      shell: "/bin/zsh",
      cwd: "/Users/dev/eta",
      status: "running",
    });
  });
  const afterExit = controller.sessionsByTab.get(tab.id)![0]!;
  expect(afterExit.status).toBe("exited");
  expect(afterExit.exitCode).toBe(127);

  // Restart spawns a brand-new terminalId in-place.
  await act(async () => {
    controller.restartSession(tab.id, initialId);
  });
  const restarted = controller.sessionsByTab.get(tab.id)![0]!;
  expect(restarted.id).not.toBe(initialId);
  expect(restarted.status).toBe("starting");
  expect(controller.activeSessionByTab.get(tab.id)).toBe(restarted.id);

  // Kill the restarted session BEFORE its create resolves — late resolution must dispose via kill!
  await act(async () => {
    controller.killSession(tab.id, restarted.id);
  });
  const killCountBeforeLateResolve = commands.filter(
    (cmd) => cmd.type === "kill" && cmd.terminalId === restarted.id,
  ).length;
  expect(killCountBeforeLateResolve).toBe(1);

  await act(async () => {
    pendingResolvers.get(restarted.id)!({
      terminalId: restarted.id,
      tabId: tab.id,
      targetKind: "local",
      shell: "/bin/zsh",
      cwd: "/Users/dev/eta",
      status: "running",
    });
  });

  expect(controller.sessionsByTab.get(tab.id)).toBeUndefined();
  expect(
    commands.filter((cmd) => cmd.type === "kill" && cmd.terminalId === restarted.id).length,
  ).toBe(2);
});
