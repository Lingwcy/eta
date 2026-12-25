// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { SshBinding, SshDiscoverySnapshot, SshProbeResult } from "@eta/core/shared/ssh";
import type { ComposerEnvironment } from "@/agent/desktop-tabs";
import { restoreTabs } from "@/agent/tab-storage";
import { i18n } from "@/i18n";
import { ComposerContext } from "./composer-context";

let root: Root | undefined;
const animations = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getAnimations");

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (animations) Object.defineProperty(HTMLElement.prototype, "getAnimations", animations);
  else Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
});

async function setupDom(options?: {
  snapshot?: SshDiscoverySnapshot;
  probeResult?: SshProbeResult;
}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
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
  await i18n.changeLanguage("en");

  const snapshot: SshDiscoverySnapshot = options?.snapshot ?? {
    targets: [
      {
        id: "alias:prod-gpu",
        label: "prod-gpu",
        target: "prod-gpu",
        alias: "prod-gpu",
        host: "10.0.1.50",
        user: "ubuntu",
        port: 2222,
        identityFiles: ["/home/me/.ssh/id_ed25519"],
        sources: ["ssh-config", "cursor"],
        remotePaths: ["/srv/ml-project", "/home/ubuntu/work"],
        authKind: "identity-file",
      },
      {
        id: "host:ops@staging.example.com:22",
        label: "Staging Box",
        target: "ops@staging.example.com",
        host: "staging.example.com",
        user: "ops",
        port: 22,
        identityFiles: [],
        sources: ["tabby"],
        remotePaths: [],
        authKind: "agent",
      },
    ],
    keys: [],
    agentKeys: [],
    agentAvailable: true,
    sshAvailable: true,
    scannedAt: Date.now(),
    scannedSources: ["ssh-config", "cursor", "tabby"],
  };

  const sshSnapshot = vi.fn(async (_refresh?: boolean) => snapshot);
  const sshProbe = vi.fn(
    async (binding: SshBinding): Promise<SshProbeResult> =>
      options?.probeResult ?? {
        ok: true,
        target: binding.target,
        latencyMs: 38,
        homeDir: "/home/ubuntu",
        cwd: binding.remoteCwd ?? "/home/ubuntu",
      },
  );

  vi.stubGlobal("window", Object.assign(window, { eta: { sshSnapshot, sshProbe } }));

  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);

  let latestEnv: ComposerEnvironment = "local";
  let latestSsh: SshBinding | undefined;

  function Harness() {
    const [environment, setEnvironment] = useState<ComposerEnvironment>("local");
    const [sshTarget, setSshTarget] = useState<SshBinding | undefined>(undefined);
    latestEnv = environment;
    latestSsh = sshTarget;
    return createElement(ComposerContext, {
      environment,
      onEnvironment: (next) => {
        setEnvironment(next);
        if (next !== "ssh") setSshTarget(undefined);
      },
      sshTarget,
      onSshTarget: setSshTarget,
      onSettings: () => {},
      worktree: false,
      busy: false,
      library: null,
      workspaceId: null,
      onProject: () => {},
      onCreateProject: async () => {},
      worktreeDraft: { enabled: false },
      onWorktreeDraft: () => {},
    });
  }

  await act(async () => {
    root!.render(createElement(Harness));
  });

  return {
    sshSnapshot,
    sshProbe,
    getEnvironment: () => latestEnv,
    getSshTarget: () => latestSsh,
  };
}

function findButtonByText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find((btn) => btn.textContent?.includes(text));
}

describe("Composer SSH picker interaction", () => {
  test("switches environment to SSH, scans local hosts, selects a host, probes it, and sets remote cwd", async () => {
    const { sshSnapshot, sshProbe, getEnvironment, getSshTarget } = await setupDom();

    // Open EnvironmentPicker and pick SSH
    const envTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose where to run"]',
    );
    expect(envTrigger).toBeTruthy();
    await act(async () => {
      envTrigger!.click();
    });

    const sshOption = findButtonByText("SSH");
    expect(sshOption).toBeTruthy();
    await act(async () => {
      sshOption!.click();
    });

    expect(getEnvironment()).toBe("ssh");
    expect(sshSnapshot).toHaveBeenCalled();

    // Open SshPicker popover
    const sshTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose SSH host"]',
    );
    expect(sshTrigger).toBeTruthy();
    await act(async () => {
      sshTrigger!.click();
    });

    // Both discovered hosts appear in the list
    expect(document.body.textContent).toContain("prod-gpu");
    expect(document.body.textContent).toContain("Staging Box");

    // Click `prod-gpu`
    const prodOption = [...document.querySelectorAll('[role="option"]')].find((el) =>
      el.textContent?.includes("prod-gpu"),
    ) as HTMLElement | undefined;
    expect(prodOption).toBeTruthy();
    await act(async () => {
      prodOption!.click();
    });

    expect(getSshTarget()).toMatchObject({
      target: "prod-gpu",
      host: "10.0.1.50",
      user: "ubuntu",
      port: 2222,
      remoteCwd: "/srv/ml-project",
    });
    expect(sshProbe).toHaveBeenCalledWith(
      expect.objectContaining({ target: "prod-gpu", remoteCwd: "/srv/ml-project" }),
    );

    // Reopen SshPicker: shows Connected status and remote folder row
    const changeTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Change SSH host"]',
    );
    expect(changeTrigger).toBeTruthy();
    await act(async () => {
      changeTrigger!.click();
    });

    expect(document.body.textContent).toContain("Connected · 38ms");

    // Switch to remote folder inline editor and pick secondary discovered path
    const folderBtn = findButtonByText("Remote folder");
    expect(folderBtn).toBeTruthy();
    await act(async () => {
      folderBtn!.click();
    });

    const altPathBtn = findButtonByText("/home/ubuntu/work");
    expect(altPathBtn).toBeTruthy();
    await act(async () => {
      altPathBtn!.click();
    });

    expect(getSshTarget()?.remoteCwd).toBe("/home/ubuntu/work");
  });

  test("supports custom host inline input and rejects option-smuggled values", async () => {
    const { getSshTarget } = await setupDom();

    const envTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose where to run"]',
    )!;
    await act(async () => envTrigger.click());
    await act(async () => findButtonByText("SSH")!.click());

    const sshTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose SSH host"]',
    )!;
    await act(async () => sshTrigger.click());
    await act(async () => findButtonByText("Custom host…")!.click());

    const input = document.querySelector<HTMLInputElement>('input[aria-label="Custom host…"]');
    expect(input).toBeTruthy();

    // Enter invalid option-smuggling input first
    const setInputValue = (el: HTMLInputElement, value: string) => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      descriptor?.set?.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      setInputValue(input!, "ssh -o ProxyCommand=evil user@host");
    });
    const confirmBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Use this host"]',
    )!;
    await act(async () => confirmBtn.click());
    expect(document.body.textContent).toContain("Enter a valid host");
    expect(getSshTarget()).toBeUndefined();

    // Enter valid pasted ssh command
    await act(async () => {
      setInputValue(input!, "ssh -p 2200 deploy@example.internal");
    });
    await act(async () => confirmBtn.click());

    expect(getSshTarget()).toMatchObject({
      target: "deploy@example.internal",
      host: "example.internal",
      user: "deploy",
      port: 2200,
      source: "manual",
    });
  });

  test("persists and safely restores SSH tabs in tab-storage", () => {
    const restored = restoreTabs({
      version: 1,
      activeId: "tab-ssh",
      tabs: [
        {
          id: "tab-ssh",
          kind: "conversation",
          workspaceId: null,
          environment: "ssh",
          ssh: {
            target: "prod-gpu",
            host: "10.0.1.50",
            user: "ubuntu",
            port: 2222,
            remoteCwd: "/srv/app",
            source: "ssh-config",
          },
          draft: "check nvidia-smi",
        },
        {
          id: "tab-bad-ssh",
          kind: "conversation",
          workspaceId: null,
          environment: "ssh",
          ssh: { target: "-oProxyCommand=evil" },
          draft: "",
        },
      ],
    });

    expect(restored?.tabs).toHaveLength(2);
    const first = restored?.tabs[0];
    expect(first?.kind === "conversation" && first.environment).toBe("ssh");
    expect(first?.kind === "conversation" && first.ssh).toMatchObject({
      target: "prod-gpu",
      remoteCwd: "/srv/app",
    });
    // Invalid SSH binding is dropped on restore rather than poisoning tab state
    const second = restored?.tabs[1];
    expect(second?.kind === "conversation" && second.ssh).toBeUndefined();
  });
});
