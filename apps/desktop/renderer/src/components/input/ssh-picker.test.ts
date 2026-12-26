// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  SshBinding,
  SshConnectState,
  SshDiscoverySnapshot,
  SshRemoteDirListing,
} from "@eta/core/shared/ssh";
import type { ComposerEnvironment } from "@/agent/desktop-tabs";
import { i18n } from "@/i18n";
import { ComposerContext } from "./composer-context";

const DEFAULT_SNAPSHOT: SshDiscoverySnapshot = {
  configPath: "/Users/dev/.ssh/config",
  defaultConfigPath: "/Users/dev/.ssh/config",
  isDefaultConfig: true,
  sshAvailable: true,
  scannedAt: 1,
  targets: [
    {
      id: "ssh-config:github.com",
      label: "github.com",
      target: "github.com",
      alias: "github.com",
      host: "github.com",
      user: "git",
      identityFiles: [],
      sourceFile: "/Users/dev/.ssh/config",
    },
    {
      id: "ssh-config:win",
      label: "win",
      target: "win",
      alias: "win",
      host: "100.93.133.113",
      user: "15",
      port: 22,
      identityFiles: ["/Users/dev/.ssh/id_ed25519_win"],
      sourceFile: "/Users/dev/.ssh/config",
    },
    {
      id: "ssh-config:win-ip",
      label: "win-ip",
      target: "win-ip",
      alias: "win-ip",
      host: "100.93.133.113",
      user: "15",
      identityFiles: [],
      sourceFile: "/Users/dev/.ssh/config",
    },
  ],
};

const CUSTOM_SNAPSHOT: SshDiscoverySnapshot = {
  configPath: "/Users/dev/.ssh/work_config",
  defaultConfigPath: "/Users/dev/.ssh/config",
  isDefaultConfig: false,
  sshAvailable: true,
  scannedAt: 2,
  targets: [
    {
      id: "ssh-config:gpu-cluster",
      label: "gpu-cluster",
      target: "gpu-cluster",
      alias: "gpu-cluster",
      host: "10.0.8.12",
      user: "ml",
      port: 2222,
      identityFiles: [],
      configFile: "/Users/dev/.ssh/work_config",
      sourceFile: "/Users/dev/.ssh/work_config",
    },
  ],
};

let root: Root | undefined;
let previousLanguage: string;
const originalAnimations = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getAnimations");

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  previousLanguage = i18n.language;
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  await i18n.changeLanguage(previousLanguage);
  if (originalAnimations) {
    Object.defineProperty(HTMLElement.prototype, "getAnimations", originalAnimations);
  } else {
    delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setupHarness(options?: {
  onConnectStart?: (binding: SshBinding) => SshConnectState;
  onConnectState?: (id: string) => SshConnectState | null;
  onConnectAnswer?: (id: string, promptId: string, value: string) => SshConnectState;
  onListDirs?: (binding: SshBinding, path?: string) => SshRemoteDirListing;
}) {
  const sshSnapshot = vi.fn(async (configPath?: string) =>
    configPath === "/Users/dev/.ssh/work_config" ? CUSTOM_SNAPSHOT : DEFAULT_SNAPSHOT,
  );
  const chooseSshConfigFile = vi.fn(async () => "/Users/dev/.ssh/work_config");
  let sessionSeq = 0;
  const states = new Map<string, SshConnectState>();
  const sshConnectStart = vi.fn(async (binding: SshBinding): Promise<SshConnectState> => {
    const state =
      options?.onConnectStart?.(binding) ??
      ({
        id: `sess-${++sessionSeq}`,
        status: "connected",
        target: binding.target,
        result: {
          ok: true,
          target: binding.target,
          latencyMs: 38,
          homeDir: "/home/dev",
          cwd: "/home/dev",
        },
      } satisfies SshConnectState);
    states.set(state.id, state);
    return state;
  });
  const sshConnectState = vi.fn(
    async (id: string) => options?.onConnectState?.(id) ?? states.get(id) ?? null,
  );
  const sshConnectAnswer = vi.fn(async (id: string, promptId: string, value: string) => {
    const next =
      options?.onConnectAnswer?.(id, promptId, value) ??
      ({
        id,
        status: "connected",
        target: states.get(id)?.target ?? "host",
        result: {
          ok: true,
          target: states.get(id)?.target ?? "host",
          latencyMs: 55,
          homeDir: "/home/dev",
        },
      } satisfies SshConnectState);
    states.set(id, next);
    return next;
  });
  const sshConnectCancel = vi.fn(async (id: string) => {
    const prev = states.get(id);
    const cancelled: SshConnectState = { id, status: "cancelled", target: prev?.target ?? "host" };
    states.set(id, cancelled);
    return cancelled;
  });
  const sshListDirs = vi.fn(
    async (binding: SshBinding, path?: string): Promise<SshRemoteDirListing> => {
      if (options?.onListDirs) return options.onListDirs(binding, path);
      if (path === "/") {
        return {
          path: "/",
          entries: [
            { name: "home", path: "/home", kind: "dir", hidden: false },
            { name: "srv", path: "/srv", kind: "dir", hidden: false },
          ],
        };
      }
      if (path === "/home/dev/projects") {
        return {
          path: "/home/dev/projects",
          parent: "/home/dev",
          entries: [
            { name: "eta-app", path: "/home/dev/projects/eta-app", kind: "dir", hidden: false },
            {
              name: "package.json",
              path: "/home/dev/projects/package.json",
              kind: "file",
              hidden: false,
            },
          ],
        };
      }
      return {
        path: "/home/dev",
        parent: "/home",
        entries: [
          { name: ".config", path: "/home/dev/.config", kind: "dir", hidden: true },
          { name: "projects", path: "/home/dev/projects", kind: "dir", hidden: false },
          { name: "scripts", path: "/home/dev/scripts", kind: "dir", hidden: false },
          { name: "README.md", path: "/home/dev/README.md", kind: "file", hidden: false },
        ],
      };
    },
  );
  const configPathUpdates: Array<string | null> = [];
  vi.stubGlobal("eta", {
    sshSnapshot,
    chooseSshConfigFile,
    sshConnectStart,
    sshConnectState,
    sshConnectAnswer,
    sshConnectCancel,
    sshListDirs,
  });

  let currentEnv: ComposerEnvironment = "local";
  let currentSsh: SshBinding | undefined;

  function Harness() {
    const [environment, setEnvironment] = useState<ComposerEnvironment>("local");
    const [sshTarget, setSshTarget] = useState<SshBinding | undefined>();
    const [sshConfigPath, setSshConfigPath] = useState<string | undefined>();
    currentEnv = environment;
    currentSsh = sshTarget;
    return createElement(ComposerContext, {
      environment,
      onEnvironment: (next) => {
        setEnvironment(next);
        if (next !== "ssh") setSshTarget(undefined);
      },
      sshTarget,
      onSshTarget: (binding) => {
        setEnvironment("ssh");
        setSshTarget(binding);
      },
      onSshConfigPathChange: async (next) => {
        configPathUpdates.push(next);
        setSshConfigPath(next ?? undefined);
      },
      onSettings: () => {},
      worktree: false,
      busy: false,
      library: {
        projects: [],
        workspaces: [],
        threads: [],
        models: [],
        credentials: [],
        providers: [],
        quotaConnections: [],
        settings: {
          defaultThinkingLevel: "off",
          ...(sshConfigPath ? { sshConfigPath } : {}),
        },
      } as never,
      workspaceId: null,
      onProject: () => {},
      onCreateProject: async () => {},
      worktreeDraft: { enabled: false },
      onWorktreeDraft: () => {},
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(Harness));
  });

  return {
    sshSnapshot,
    chooseSshConfigFile,
    sshConnectStart,
    sshConnectAnswer,
    sshConnectCancel,
    sshListDirs,
    configPathUpdates,
    getEnvironment: () => currentEnv,
    getSshTarget: () => currentSsh,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Chat SSH Host submenu, connectivity light, interactive auth, and remote folder picker", () => {
  it("probes connectivity on select, turns green, and unlocks remote folder browsing without re-probing", async () => {
    const { sshSnapshot, sshConnectStart, sshListDirs, getEnvironment, getSshTarget } =
      await setupHarness();

    const envTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose where to run"]',
    )!;
    expect(envTrigger.textContent).toContain("This computer");

    await act(async () => {
      envTrigger.click();
    });

    const sshSubmenuTrigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("SSH Host"))!;
    await act(async () => {
      sshSubmenuTrigger.click();
    });
    await flushMicrotasks();

    expect(sshSnapshot).toHaveBeenCalledTimes(1);

    const searchInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search Hosts…"]',
    )!;
    await act(async () => {
      setInputValue(searchInput, "win-ip");
    });

    const winIpOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (item) => item.textContent?.includes("win-ip"),
    )!;
    await act(async () => {
      winIpOption.click();
    });
    await flushMicrotasks();

    expect(getEnvironment()).toBe("ssh");
    expect(sshConnectStart).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-ssh-status="connected"]')).not.toBeNull();

    // Folder picker appears once green
    const folderTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose remote folder"]',
    )!;
    expect(folderTrigger).not.toBeNull();
    expect(folderTrigger.textContent).toContain("~");

    await act(async () => {
      folderTrigger.click();
    });
    await flushMicrotasks();

    expect(sshListDirs).toHaveBeenCalledWith(
      expect.objectContaining({ target: "win-ip" }),
      "/home/dev",
    );
    expect(document.body.textContent).toContain("Open Remote Folder");
    // Shows visible folders and read-only file previews, hides dotfiles by default
    expect(document.body.textContent).toContain("projects");
    expect(document.body.textContent).toContain("README.md");
    expect(document.body.textContent).not.toContain(".config");

    // Toggle hidden files reveals `.config` immediately without an extra SSH round-trip
    const showHiddenBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Show hidden files"]',
    )!;
    await act(async () => {
      showHiddenBtn.click();
    });
    expect(document.body.textContent).toContain(".config");

    // Click into `projects`, see `package.json`, then click Open Folder
    const projectsBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("projects"),
    )!;
    await act(async () => {
      projectsBtn.click();
    });
    await flushMicrotasks();

    expect(sshListDirs).toHaveBeenCalledWith(
      expect.objectContaining({ target: "win-ip" }),
      "/home/dev/projects",
    );
    expect(document.body.textContent).toContain("package.json");

    const openFolderBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "Open Folder",
    )!;
    await act(async () => {
      openFolderBtn.click();
    });
    await flushMicrotasks();

    expect(getSshTarget()?.remoteCwd).toBe("/home/dev/projects");
    expect(folderTrigger.textContent).toContain("projects");
    // Changing remote folder must NOT re-probe the already-connected host
    expect(sshConnectStart).toHaveBeenCalledTimes(1);
  });

  it("opens interactive passphrase prompt when credentials are not in ssh-agent, then turns green", async () => {
    let answered = false;
    const { sshConnectAnswer } = await setupHarness({
      onConnectStart: (binding) => ({
        id: "auth-sess-1",
        status: "prompt",
        target: binding.target,
        prompt: {
          id: "prompt-1",
          message: "Enter passphrase for key '/Users/dev/.ssh/id_ed25519':",
          secret: true,
        },
      }),
      onConnectState: (id) =>
        answered
          ? {
              id,
              status: "connected",
              target: "win",
              result: { ok: true, target: "win", latencyMs: 44, homeDir: "/home/dev" },
            }
          : {
              id,
              status: "prompt",
              target: "win",
              prompt: {
                id: "prompt-1",
                message: "Enter passphrase for key '/Users/dev/.ssh/id_ed25519':",
                secret: true,
              },
            },
      onConnectAnswer: (id) => {
        answered = true;
        return { id, status: "connecting", target: "win" };
      },
    });

    const envTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose where to run"]',
    )!;
    await act(async () => {
      envTrigger.click();
    });
    const sshSubmenuTrigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("SSH Host"))!;
    await act(async () => {
      sshSubmenuTrigger.click();
    });
    await flushMicrotasks();

    const winOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (item) => item.textContent === "win",
    )!;
    await act(async () => {
      winOption.click();
    });
    await flushMicrotasks();

    // Auth modal auto-opened with OpenSSH prompt and masked password field
    expect(document.body.textContent).toContain("Enter passphrase for key");
    const secretInput = document.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(secretInput).not.toBeNull();
    // Folder picker stays hidden until green
    expect(document.querySelector('button[aria-label="Choose remote folder"]')).toBeNull();

    await act(async () => {
      setInputValue(secretInput, "my-key-passphrase");
    });
    const submitBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.type === "submit",
    )!;
    await act(async () => {
      submitBtn.click();
    });
    expect(sshConnectAnswer).toHaveBeenCalledWith("auth-sess-1", "prompt-1", "my-key-passphrase");

    // Wait for next poll tick to observe `connected`
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 160));
    });

    expect(document.querySelector('[data-ssh-status="connected"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="Choose remote folder"]')).not.toBeNull();
  });

  it("shows red status light and retry button on failure, and hides folder picker until retry succeeds", async () => {
    let attempt = 0;
    const { sshConnectStart } = await setupHarness({
      onConnectStart: (binding) => {
        attempt += 1;
        if (attempt === 1) {
          return {
            id: "fail-1",
            status: "failed",
            target: binding.target,
            error: "Connection refused",
            errorCode: "unreachable",
          };
        }
        return {
          id: "ok-2",
          status: "connected",
          target: binding.target,
          result: { ok: true, target: binding.target, latencyMs: 25, homeDir: "/home/dev" },
        };
      },
    });

    const envTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose where to run"]',
    )!;
    await act(async () => {
      envTrigger.click();
    });
    const sshSubmenuTrigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("SSH Host"))!;
    await act(async () => {
      sshSubmenuTrigger.click();
    });
    await flushMicrotasks();

    const winOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (item) => item.textContent === "win",
    )!;
    await act(async () => {
      winOption.click();
    });
    await flushMicrotasks();

    expect(document.querySelector('[data-ssh-status="failed"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="Choose remote folder"]')).toBeNull();

    const retryBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Retry SSH connection"]',
    )!;
    expect(retryBtn).not.toBeNull();

    await act(async () => {
      retryBtn.click();
    });
    await flushMicrotasks();

    expect(sshConnectStart).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-ssh-status="connected"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="Choose remote folder"]')).not.toBeNull();
  });

  it("supports Choose File…, Use default, and manual user@host:port connection in Open SSH Host dialog", async () => {
    const { chooseSshConfigFile, configPathUpdates, getEnvironment, getSshTarget } =
      await setupHarness();

    const envTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose where to run"]',
    )!;
    await act(async () => {
      envTrigger.click();
    });
    const sshSubmenuTrigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("SSH Host"))!;
    await act(async () => {
      sshSubmenuTrigger.click();
    });

    const connectAction = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("Connect to SSH Host…"),
    )!;
    await act(async () => {
      connectAction.click();
    });
    await flushMicrotasks();

    const chooseFileBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("Choose File…"),
    )!;
    await act(async () => {
      chooseFileBtn.click();
    });
    await flushMicrotasks();

    expect(chooseSshConfigFile).toHaveBeenCalledOnce();
    expect(configPathUpdates).toEqual(["/Users/dev/.ssh/work_config"]);
    expect(document.body.textContent).toContain("gpu-cluster");

    const resetBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("Use default"),
    )!;
    await act(async () => {
      resetBtn.click();
    });
    await flushMicrotasks();
    expect(configPathUpdates).toEqual(["/Users/dev/.ssh/work_config", null]);

    const manualInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="user@host:port"]',
    )!;
    await act(async () => {
      setInputValue(manualInput, "deploy@10.0.0.5:2222");
    });
    const connectBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.type === "submit",
    )!;
    await act(async () => {
      connectBtn.click();
    });
    await flushMicrotasks();

    expect(getEnvironment()).toBe("ssh");
    expect(getSshTarget()).toMatchObject({
      target: "deploy@10.0.0.5",
      host: "10.0.0.5",
      user: "deploy",
      port: 2222,
      source: "manual",
    });
    expect(document.querySelector('[data-ssh-status="connected"]')).not.toBeNull();
  });
});
