// @vitest-environment jsdom
import { act, createElement, useState } from "react";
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
import { InspectorTabs, type InspectorContent } from "@/components/inspector/inspector-tabs";
import { i18n } from "@/i18n";
import { TerminalPanel } from "./terminal-panel";
import { handleTerminalKeyEvent, type TerminalViewProps } from "./terminal-view";

const viewHooks = vi.hoisted(() => ({
  onSelectionChange: new Map<string, (text: string) => void>(),
  RealTerminalView: undefined as
    | ((props: TerminalViewProps) => ReturnType<typeof createElement>)
    | undefined,
}));

// Keep TerminalView focused on real inspector interactions without requiring canvas metrics in jsdom.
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
            shell: command.target.kind === "ssh" ? "ssh" : "/bin/zsh",
            cwd: command.target.kind === "ssh" ? undefined : "/Users/dev/eta",
            sshTarget:
              command.target.kind === "ssh"
                ? (command.target.binding?.target ?? "prod")
                : undefined,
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
      sshSnapshot: vi.fn(async () => ({
        configPath: "/Users/dev/.ssh/config",
        defaultConfigPath: "/Users/dev/.ssh/config",
        isDefaultConfig: true,
        targets: [
          {
            id: "ssh-1",
            label: "gpu-box",
            target: "gpu-box",
            alias: "gpu-box",
            host: "10.0.0.8",
            user: "ubuntu",
            identityFiles: [],
            sourceFile: "/Users/dev/.ssh/config",
          },
        ],
        sshAvailable: true,
        scannedAt: 1,
      })),
    },
  });
  return {
    commands,
    emit: (event: TerminalEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
}

test("TerminalPanel shares InspectorTabs with Diff/Subagents, preserves sessions across tab switches, supports launcher, Restart, and Add to Chat", async () => {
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

  function Harness({ open = true }: { open?: boolean }) {
    const [content, setContent] = useState<InspectorContent>("terminal");
    const active = open && content === "terminal";
    controller = useTerminal({ activeTab: localTab, tabs: [localTab], library, visible: active });
    return createElement(InspectorTabs, {
      value: content,
      onChange: setContent,
      subagents: createElement("div", null, "Subagents panel"),
      terminal: createElement(TerminalPanel, {
        terminal: controller,
        activeTab: localTab,
        library,
        active,
        onAddToChat,
      }),
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness, { open: true })));

  // Terminal tab auto-spawns first session and portals session pill into InspectorToolbar.
  const sessionTabs = () =>
    container.querySelectorAll<HTMLButtonElement>('[aria-label="Terminal sessions"] [role="tab"]');
  expect(sessionTabs()).toHaveLength(1);
  const firstId = controller.sessionsByTab.get(localTab.id)![0]!.id;

  // Switch InspectorTabs to Subagents -> terminal stays mounted but hidden, toolbar detaches cleanly.
  const subagentsTab = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Subagents"]',
  )!;
  await act(async () => subagentsTab.click());
  expect(
    container
      .querySelector(`[data-testid="mock-terminal-view-${firstId}"]`)!
      .getAttribute("data-visible"),
  ).toBe("false");
  expect(sessionTabs()).toHaveLength(0);

  // Switch back to Terminal -> same session restored, no duplicate create.
  const terminalTab = container.querySelector<HTMLButtonElement>('button[aria-label="Terminal"]')!;
  await act(async () => terminalTab.click());
  expect(commands.filter((cmd) => cmd.type === "create")).toHaveLength(1);
  expect(sessionTabs()).toHaveLength(1);

  // Create a second session via "+" in InspectorToolbar.
  const newBtn = container.querySelector<HTMLButtonElement>('[aria-label="New terminal"]')!;
  await act(async () => newBtn.click());
  expect(sessionTabs()).toHaveLength(2);
  expect(sessionTabs()[1]!.getAttribute("aria-selected")).toBe("true");

  // Launch an SSH terminal from the target launcher popover.
  const pickerTrigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Open terminal in…"]',
  )!;
  await act(async () => pickerTrigger.click());
  const sshOption = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("gpu-box"),
  )!;
  expect(sshOption).toBeDefined();
  await act(async () => sshOption.click());
  expect(commands.at(-1)).toMatchObject({
    type: "create",
    tabId: "tab-local",
    target: {
      kind: "ssh",
      binding: expect.objectContaining({ target: "gpu-box", user: "ubuntu" }),
    },
  });
  expect(sessionTabs()).toHaveLength(3);

  // Switch back to first session and verify Add to Chat.
  await act(async () => sessionTabs()[0]!.click());
  expect(container.textContent).not.toContain("Add to Chat");
  await act(async () => {
    viewHooks.onSelectionChange.get(firstId)?.("AssertionError: expected 1 to be 2\n");
  });
  const addToChatBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("Add to Chat"),
  )!;
  await act(async () => addToChatBtn.click());
  expect(onAddToChat).toHaveBeenCalledWith(
    "tab-local",
    "From terminal (zsh):\n```terminal\nAssertionError: expected 1 to be 2\n```",
  );

  // Emit exit on first session -> Exited strip & Restart appear; clicking Restart spawns replacement.
  await act(async () => {
    emit({ type: "exit", terminalId: firstId, exitCode: 1 });
  });
  expect(container.textContent).toContain("Exited (1)");
  const restartBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("Restart terminal"),
  )!;
  expect(restartBtn).toBeDefined();
  await act(async () => restartBtn.click());
  const restartedId = controller.sessionsByTab.get(localTab.id)![0]!.id;
  expect(restartedId).not.toBe(firstId);
  expect(controller.sessionsByTab.get(localTab.id)![0]!.status).toBe("running");

  // Kill second session via its close button.
  const secondId = controller.sessionsByTab.get(localTab.id)![1]!.id;
  const closeBtns = container.querySelectorAll<HTMLButtonElement>('[aria-label^="Close "]');
  await act(async () => closeBtns[1]!.click());
  expect(commands.some((cmd) => cmd.type === "kill" && cmd.terminalId === secondId)).toBe(true);
  expect(sessionTabs()).toHaveLength(2);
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
    controller = useTerminal({ activeTab: cloudTab, tabs: [cloudTab], library, visible: true });
    return createElement(InspectorTabs, {
      value: "terminal",
      onChange: () => {},
      terminal: createElement(TerminalPanel, {
        terminal: controller,
        activeTab: cloudTab,
        library,
        active: true,
        onAddToChat: vi.fn(),
      }),
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness)));

  expect(commands).toHaveLength(0);
  expect(container.textContent).toContain("Embedded terminal is not available for Cloud Bot chats");

  const cta = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("Open local terminal"),
  )!;
  await act(async () => cta.click());
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    type: "create",
    tabId: "tab-cloud",
    target: { kind: "local-home" },
  });
  expect(container.textContent).toContain("Directory not found; opened in home folder");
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

  const composingEnter = new KeyboardEvent("keydown", {
    key: "Enter",
    isComposing: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => input.dispatchEvent(composingEnter));
  expect(composingEnter.defaultPrevented).toBe(false);

  const normalEnter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => input.dispatchEvent(normalEnter));
  expect(normalEnter.defaultPrevented).toBe(true);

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
  expect(
    handleTerminalKeyEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }), macDeps),
  ).toBe(true);

  const cmdC = new KeyboardEvent("keydown", { key: "c", metaKey: true, cancelable: true });
  expect(handleTerminalKeyEvent(cmdC, macDeps)).toBe(false);
  expect(writeText).toHaveBeenCalledWith("selected text");

  const cmdV = new KeyboardEvent("keydown", { key: "v", metaKey: true, cancelable: true });
  expect(handleTerminalKeyEvent(cmdV, macDeps)).toBe(false);
  expect(cmdV.defaultPrevented).toBe(false);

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

  const cmdF = new KeyboardEvent("keydown", { key: "f", metaKey: true, cancelable: true });
  expect(handleTerminalKeyEvent(cmdF, macDeps)).toBe(false);
  expect(cmdF.defaultPrevented).toBe(true);
  expect(openSearch).toHaveBeenCalledOnce();

  const shiftTab = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
  expect(handleTerminalKeyEvent(shiftTab, macDeps)).toBe(true);
  expect(shiftTab.defaultPrevented).toBe(true);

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
