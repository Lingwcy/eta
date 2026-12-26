// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type {
  TerminalCommand,
  TerminalEvent,
  TerminalSessionInfo,
} from "../../../../src/shared/terminal.ts";
import type { ConversationTab } from "@/agent/desktop-tabs";
import { TerminalStreamHub, useTerminal, type TerminalController } from "@/agent/use-terminal";
import { i18n } from "@/i18n";
import { TerminalDrawer } from "./terminal-drawer";
import { handleTerminalKeyEvent, type TerminalViewProps } from "./terminal-view";

const viewHooks = vi.hoisted(() => ({
  onSelectionChange: new Map<string, (text: string) => void>(),
  RealTerminalView: undefined as
    | ((props: TerminalViewProps) => ReturnType<typeof createElement>)
    | undefined,
}));

// Keep TerminalView focused on real drawer interactions without requiring canvas metrics in jsdom.
vi.mock("./terminal-view", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./terminal-view")>();
  viewHooks.RealTerminalView = actual.TerminalView;
  return {
    ...actual,
    TerminalView: function MockTerminalView(props: TerminalViewProps) {
      viewHooks.onSelectionChange.set(props.terminalId, props.onSelectionChange);
      return createElement(
        "div",
        {
          "data-testid": `mock-terminal-view-${props.terminalId}`,
          "data-visible": String(props.visible),
          "data-search-open": String(props.searchOpen),
        },
        props.terminalId,
      );
    },
  };
});

let root: Root | undefined;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  viewHooks.onSelectionChange.clear();
  document.body.replaceChildren();
  delete (window as Partial<Window>).eta;
  vi.unstubAllGlobals();
});

function makeLibrary(): DesktopLibrary {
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
        id: "bot:1:proj",
        environmentId: "local",
        name: "RemoteRepo",
        rootPath: "/srv/remote",
        createdAt: 1,
      },
    ],
    workspaces: [
      {
        id: "ws-local",
        kind: "project-root",
        projectId: "proj-local",
        cwd: "/Users/dev/eta",
        createdAt: 1,
      },
      {
        id: "bot:1:ws",
        kind: "project-root",
        projectId: "bot:1:proj",
        cwd: "/srv/remote",
        createdAt: 2,
      },
    ],
    threads: [
      {
        id: "bot:1:thread",
        workspaceId: "bot:1:ws",
        title: "Cloud chat",
        createdAt: 1,
        sessionRef: {
          backendId: "eta",
          metadata: {
            id: "s1",
            createdAt: 1,
            storageVersion: 1,
            path: "/tmp/s1",
            cwd: "/srv/remote",
            modifiedAt: 1,
          },
        },
      },
    ],
    settings: {} as DesktopLibrary["settings"],
    models: [],
    providers: [],
    credentials: [],
  };
}

function setupBridge(infoOverrides?: Partial<TerminalSessionInfo>) {
  const listeners = new Set<(event: TerminalEvent) => void>();
  const commands: TerminalCommand[] = [];
  Object.defineProperty(window, "eta", {
    configurable: true,
    value: {
      terminal: vi.fn(async (command: TerminalCommand) => {
        commands.push(command);
        if (command.type === "create") {
          return {
            terminalId: command.terminalId,
            tabId: command.tabId,
            targetKind: command.target.kind === "ssh" ? "ssh" : "local",
            shell: "/bin/zsh",
            cwd: "/Users/dev/eta",
            status: "running",
            ...infoOverrides,
          } satisfies TerminalSessionInfo;
        }
        return null;
      }),
      terminalWrite: vi.fn(),
      terminalResize: vi.fn(),
      terminalAck: vi.fn(),
      subscribeTerminal: vi.fn((listener: (event: TerminalEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
    },
  });
  return {
    commands,
    emit: (event: TerminalEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
}

test("drawer open/hide preserves sessions, supports create/switch/kill, exited Restart, and Add to Chat", async () => {
  const { commands, emit } = setupBridge();
  const library = makeLibrary();
  const onAddToChat = vi.fn();
  let controller!: TerminalController;

  const localTab: ConversationTab = {
    id: "tab-local",
    kind: "conversation",
    workspaceId: "ws-local",
    draft: "",
  };

  function Harness() {
    controller = useTerminal({ activeTab: localTab, tabs: [localTab], library });
    return createElement(TerminalDrawer, {
      terminal: controller,
      activeTab: localTab,
      workspaceActive: true,
      onAddToChat,
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness)));

  const drawer = () => container.querySelector<HTMLElement>("#terminal-drawer")!;
  expect(drawer().getAttribute("aria-hidden")).toBe("true");
  expect(drawer().className).toContain("hidden");

  // Open drawer -> auto-spawns first session.
  await act(async () => controller.openTerminal(localTab.id));
  expect(drawer().getAttribute("aria-hidden")).toBe("false");
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
  const firstId = controller.sessionsByTab.get(localTab.id)![0]!.id;

  // Hide drawer -> session stays mounted (preserved), drawer hidden.
  const hideBtn = container.querySelector<HTMLButtonElement>('[aria-label="Hide terminal"]')!;
  await act(async () => hideBtn.click());
  expect(drawer().getAttribute("aria-hidden")).toBe("true");
  expect(container.querySelector(`[data-testid="mock-terminal-view-${firstId}"]`)).not.toBeNull();
  expect(
    container
      .querySelector(`[data-testid="mock-terminal-view-${firstId}"]`)!
      .getAttribute("data-visible"),
  ).toBe("false");

  // Reopen -> same session still active, no duplicate create.
  await act(async () => controller.openTerminal(localTab.id));
  expect(commands.filter((cmd) => cmd.type === "create")).toHaveLength(1);

  // Create a second session via "+".
  const newBtn = container.querySelector<HTMLButtonElement>('[aria-label="New terminal"]')!;
  await act(async () => newBtn.click());
  const tabs = container.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  expect(tabs).toHaveLength(2);
  expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");

  // Switch back to first tab.
  await act(async () => tabs[0]!.click());
  expect(
    container.querySelectorAll<HTMLButtonElement>('[role="tab"]')[0]!.getAttribute("aria-selected"),
  ).toBe("true");

  // Report selection on first terminal -> "Add to Chat" button appears and appends formatted snippet.
  expect(container.textContent).not.toContain("Add to Chat");
  await act(async () => {
    viewHooks.onSelectionChange.get(firstId)?.("AssertionError: expected 1 to be 2\n");
  });
  const addToChatBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("Add to Chat"),
  )!;
  expect(addToChatBtn).toBeDefined();
  await act(async () => addToChatBtn.click());
  expect(onAddToChat).toHaveBeenCalledWith(
    "tab-local",
    "From terminal (zsh):\n```terminal\nAssertionError: expected 1 to be 2\n```",
  );

  // Emit exit on first session -> exited badge & Restart button appear; clicking Restart spawns replacement.
  await act(async () => {
    emit({ type: "exit", terminalId: firstId, exitCode: 1 });
  });
  expect(container.textContent).toContain("Exited (1)");
  const restartBtn = container.querySelector<HTMLButtonElement>('[aria-label="Restart terminal"]')!;
  await act(async () => restartBtn.click());
  const restartedId = controller.sessionsByTab.get(localTab.id)![0]!.id;
  expect(restartedId).not.toBe(firstId);
  expect(controller.sessionsByTab.get(localTab.id)![0]!.status).toBe("running");

  // Kill second session via close button.
  const secondId = controller.sessionsByTab.get(localTab.id)![1]!.id;
  const closeBtns = container.querySelectorAll<HTMLButtonElement>('[aria-label^="Close "]');
  await act(async () => closeBtns[1]!.click());
  expect(commands.some((cmd) => cmd.type === "kill" && cmd.terminalId === secondId)).toBe(true);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
});

test("Cloud Bot tab shows notice and Open local terminal CTA spawns local-home shell", async () => {
  const { commands } = setupBridge({ fallbackHome: true });
  const library = makeLibrary();
  let controller!: TerminalController;

  const cloudTab: ConversationTab = {
    id: "tab-cloud",
    kind: "conversation",
    threadId: "bot:1:thread",
    workspaceId: "bot:1:ws",
    draft: "",
  };

  function Harness() {
    controller = useTerminal({ activeTab: cloudTab, tabs: [cloudTab], library });
    return createElement(TerminalDrawer, {
      terminal: controller,
      activeTab: cloudTab,
      workspaceActive: true,
      onAddToChat: vi.fn(),
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness)));

  await act(async () => controller.openTerminal(cloudTab.id));
  expect(commands).toHaveLength(0);
  expect(container.textContent).toContain("Embedded terminal is not available for Cloud Bot chats");

  const cta = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("Open local terminal"),
  )!;
  expect(cta).toBeDefined();

  await act(async () => cta.click());
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: "create",
    tabId: "tab-cloud",
    target: { kind: "local-home" },
  });
  expect(container.textContent).toContain("Directory not found; opened in home folder");
});

test("unconfigured SSH draft shows actionable notice with Open local terminal CTA", async () => {
  const { commands } = setupBridge();
  const library = makeLibrary();
  let controller!: TerminalController;

  const sshDraftTab: ConversationTab = {
    id: "tab-ssh-draft",
    kind: "conversation",
    workspaceId: null,
    environment: "ssh",
    draft: "",
  };

  function Harness() {
    controller = useTerminal({ activeTab: sshDraftTab, tabs: [sshDraftTab], library });
    return createElement(TerminalDrawer, {
      terminal: controller,
      activeTab: sshDraftTab,
      workspaceActive: true,
      onAddToChat: vi.fn(),
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness)));

  await act(async () => controller.openTerminal(sshDraftTab.id));
  expect(commands).toHaveLength(0);
  expect(container.textContent).toContain("Select an SSH host first");

  const cta = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("Open local terminal"),
  )!;
  await act(async () => cta.click());
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: "create",
    tabId: "tab-ssh-draft",
    target: { kind: "local-home" },
  });
});

test("real TerminalView guards IME Enter in inline search and closes cleanly on Escape", async () => {
  setupBridge();
  const hub = new TerminalStreamHub();
  const onSearchOpenChange = vi.fn();
  const RealTerminalView = viewHooks.RealTerminalView!;

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      createElement(RealTerminalView, {
        terminalId: "term-search-1",
        visible: true,
        status: "running",
        searchOpen: true,
        onSearchOpenChange,
        onSelectionChange: vi.fn(),
        streamHub: hub,
      }),
    );
  });

  const input = container.querySelector<HTMLInputElement>('input[aria-label="Find in terminal"]')!;
  expect(input).not.toBeNull();

  // IME composing Enter must NOT be prevented or close/submit search.
  const composingEnter = new KeyboardEvent("keydown", {
    key: "Enter",
    isComposing: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => input.dispatchEvent(composingEnter));
  expect(composingEnter.defaultPrevented).toBe(false);

  // Regular Enter calls preventDefault to run findNext.
  const normalEnter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => input.dispatchEvent(normalEnter));
  expect(normalEnter.defaultPrevented).toBe(true);

  // Escape closes search bar.
  const esc = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => input.dispatchEvent(esc));
  expect(esc.defaultPrevented).toBe(true);
  expect(onSearchOpenChange).toHaveBeenCalledWith(false);
});

test("handleTerminalKeyEvent enforces macOS, Windows, Linux, search, and global shortcut rules", () => {
  const writeInput = vi.fn();
  const openSearch = vi.fn();
  const selectAll = vi.fn();
  const clearSelection = vi.fn();
  const paste = vi.fn();
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText, readText: vi.fn(() => Promise.resolve("pasted")) },
  });

  const macDeps = {
    isMac: true,
    isWindows: false,
    hasSelection: () => true,
    getSelection: () => "selected text",
    clearSelection,
    selectAll,
    paste,
    writeInput,
    openSearch,
  };

  // Ctrl+` and macOS Cmd+J bypass xterm (return false)
  expect(
    handleTerminalKeyEvent(
      new KeyboardEvent("keydown", { key: "`", code: "Backquote", ctrlKey: true }),
      macDeps,
    ),
  ).toBe(false);
  expect(
    handleTerminalKeyEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true }), macDeps),
  ).toBe(false);
  expect(
    handleTerminalKeyEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }), macDeps),
  ).toBe(false);

  // macOS Ctrl+C stays SIGINT (returns true) even with selection
  expect(
    handleTerminalKeyEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }), macDeps),
  ).toBe(true);

  // macOS Cmd+C copies selection; Cmd+V returns false without preventDefault
  const cmdC = new KeyboardEvent("keydown", { key: "c", metaKey: true, cancelable: true });
  expect(handleTerminalKeyEvent(cmdC, macDeps)).toBe(false);
  expect(writeText).toHaveBeenCalledWith("selected text");

  const cmdV = new KeyboardEvent("keydown", { key: "v", metaKey: true, cancelable: true });
  expect(handleTerminalKeyEvent(cmdV, macDeps)).toBe(false);
  expect(cmdV.defaultPrevented).toBe(false);

  // macOS Cmd+Left/Right/Backspace and Option+Left/Right translate to readline escapes
  handleTerminalKeyEvent(
    new KeyboardEvent("keydown", { key: "ArrowLeft", metaKey: true }),
    macDeps,
  );
  handleTerminalKeyEvent(
    new KeyboardEvent("keydown", { key: "ArrowRight", metaKey: true }),
    macDeps,
  );
  handleTerminalKeyEvent(
    new KeyboardEvent("keydown", { key: "Backspace", metaKey: true }),
    macDeps,
  );
  handleTerminalKeyEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true }), macDeps);
  handleTerminalKeyEvent(
    new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true }),
    macDeps,
  );
  expect(writeInput.mock.calls.map((c) => c[0])).toEqual([
    "\x01",
    "\x05",
    "\x15",
    "\x1bb",
    "\x1bf",
  ]);

  // Cmd+F opens inline search on macOS
  const cmdF = new KeyboardEvent("keydown", { key: "f", metaKey: true, cancelable: true });
  expect(handleTerminalKeyEvent(cmdF, macDeps)).toBe(false);
  expect(cmdF.defaultPrevented).toBe(true);
  expect(openSearch).toHaveBeenCalledOnce();

  // Shift+Tab calls preventDefault and returns true so PTY gets it
  const shiftTab = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
  expect(handleTerminalKeyEvent(shiftTab, macDeps)).toBe(true);
  expect(shiftTab.defaultPrevented).toBe(true);

  // Windows Ctrl+C copies when selected, stays SIGINT when unselected
  const winSelected = { ...macDeps, isMac: false, isWindows: true, hasSelection: () => true };
  expect(
    handleTerminalKeyEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }), winSelected),
  ).toBe(false);
  expect(clearSelection).toHaveBeenCalledOnce();

  const winUnselected = { ...winSelected, hasSelection: () => false };
  expect(
    handleTerminalKeyEvent(
      new KeyboardEvent("keydown", { key: "c", ctrlKey: true }),
      winUnselected,
    ),
  ).toBe(true);
});
