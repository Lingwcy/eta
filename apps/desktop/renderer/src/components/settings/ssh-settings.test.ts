// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { DesktopSettings } from "../../../../src/shared/settings.ts";
import type { SshBinding, SshDiscoverySnapshot, SshProbeResult } from "@eta/core/shared/ssh";
import { i18n } from "@/i18n";
import { ToastProvider } from "@/components/ui/toast";
import { SshSettings } from "./ssh-settings";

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

const baseLibrary: DesktopLibrary = {
  projects: [],
  workspaces: [],
  threads: [],
  models: [],
  providers: [],
  credentials: [],
  settings: {
    defaultThinkingLevel: "off",
    sshMultiplex: true,
    sshIncludeKnownHosts: true,
    sshExtraConfigPaths: ["~/.ssh/work_config"],
    sshSavedHosts: [
      {
        target: "ops@saved.example.com",
        label: "ops@saved.example.com",
        host: "saved.example.com",
        user: "ops",
        remoteCwd: "/srv/app",
        source: "manual",
      },
    ],
  },
};

const sampleSnapshot: SshDiscoverySnapshot = {
  targets: [
    {
      id: "alias:gpu-cluster",
      label: "gpu-cluster",
      target: "gpu-cluster",
      alias: "gpu-cluster",
      host: "10.0.2.8",
      user: "ubuntu",
      port: 2222,
      identityFiles: ["/home/me/.ssh/id_ed25519"],
      sources: ["ssh-config", "cursor"],
      remotePaths: ["/workspace/train"],
      authKind: "identity-file",
    },
    {
      id: "host:192.168.1.126:22",
      label: "192.168.1.126",
      target: "192.168.1.126",
      host: "192.168.1.126",
      identityFiles: [],
      sources: ["known-hosts"],
      remotePaths: [],
      authKind: "unknown",
    },
  ],
  keys: [
    {
      path: "/home/me/.ssh/id_ed25519",
      name: "id_ed25519",
      encrypted: false,
      type: "openssh",
    },
  ],
  agentKeys: [{ fingerprint: "AAAAC3NzaC1lZDI1", type: "ssh-ed25519", comment: "me@laptop" }],
  agentAvailable: true,
  sshAvailable: true,
  scannedAt: Date.now(),
  scannedSources: ["ssh-config", "cursor"],
};

function setInputValue(el: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("SshSettings", () => {
  test("renders environment status, toggles preferences, validates/adds saved host and extra config, and probes hosts", async () => {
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

    const sshSnapshot = vi.fn(async (_refresh?: boolean) => sampleSnapshot);
    const sshProbe = vi.fn(async (binding: SshBinding): Promise<SshProbeResult> =>
      binding.target === "gpu-cluster"
        ? {
            ok: true,
            target: binding.target,
            latencyMs: 24,
            hostname: "gpu-node-01",
            platform: "Linux",
          }
        : {
            ok: false,
            target: binding.target,
            latencyMs: 50,
            errorCode: "unreachable",
            error: "Connection refused",
          },
    );
    vi.stubGlobal("window", Object.assign(window, { eta: { sshSnapshot, sshProbe } }));

    const patches: Partial<DesktopSettings>[] = [];
    const onChange = vi.fn(async (patch: Partial<DesktopSettings>) => {
      patches.push(patch);
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        createElement(
          ToastProvider,
          null,
          createElement(SshSettings, {
            library: baseLibrary,
            active: true,
            busy: false,
            onChange,
          }),
        ),
      );
    });

    expect(sshSnapshot).toHaveBeenCalledWith(false);
    expect(document.body.textContent).toContain("OpenSSH ready");
    expect(document.body.textContent).toContain("gpu-cluster");
    expect(document.body.textContent).toContain("id_ed25519");
    expect(document.body.textContent).toContain("me@laptop");

    // Rescan triggers refresh=true
    const rescanBtn = [...document.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Rescan",
    )!;
    await act(async () => rescanBtn.click());
    expect(sshSnapshot).toHaveBeenCalledWith(true);

    // Toggle multiplex setting
    const enabledBtns = [...document.querySelectorAll("button")].filter(
      (btn) => btn.textContent === "Enabled",
    );
    expect(enabledBtns.length).toBeGreaterThanOrEqual(2);
    await act(async () => enabledBtns[0]!.click());
    expect(patches.at(-1)).toEqual({ sshMultiplex: false });

    // Reject option-smuggling host input on submit and mark input aria-invalid
    const hostInput = document.querySelector<HTMLInputElement>('input[name="sshHost"]')!;
    const addHostBtn = [...document.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Add host",
    )!;
    await act(async () => {
      setInputValue(hostInput, "ssh -o ProxyCommand=evil root@host");
    });
    await act(async () => addHostBtn.click());
    expect(hostInput.getAttribute("aria-invalid")).toBe("true");
    expect(document.body.textContent).toContain("Enter a valid host");

    // Add valid host with remote folder
    const cwdInput = document.querySelector<HTMLInputElement>('input[name="sshRemoteCwd"]')!;
    await act(async () => {
      setInputValue(hostInput, "ssh -p 2222 deploy@prod.example.com");
      setInputValue(cwdInput, "/opt/service");
    });
    await act(async () => addHostBtn.click());
    expect(patches.at(-1)?.sshSavedHosts).toHaveLength(2);
    expect(patches.at(-1)?.sshSavedHosts?.[1]).toMatchObject({
      target: "deploy@prod.example.com",
      port: 2222,
      remoteCwd: "/opt/service",
    });

    // Test all discovered hosts in one click and verify reachable/unreachable summary
    const testAllBtn = [...document.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Test all",
    )!;
    expect(testAllBtn).toBeTruthy();
    await act(async () => testAllBtn.click());
    expect(sshProbe).toHaveBeenCalledWith(expect.objectContaining({ target: "gpu-cluster" }));
    expect(sshProbe).toHaveBeenCalledWith(expect.objectContaining({ target: "192.168.1.126" }));
    expect(document.body.textContent).toContain("Connected · 24ms · gpu-node-01 (Linux)");
    expect(document.body.textContent).toContain("Connection refused");
    expect(document.body.textContent).toContain("1 reachable · 1 unreachable");

    // Search filters the discovered list cleanly
    const searchInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search SSH hosts, IP, or source"]',
    )!;
    await act(async () => {
      setInputValue(searchInput, "gpu-cluster");
    });
    expect(document.body.textContent).toContain("gpu-cluster");
    expect(document.body.textContent).not.toContain("192.168.1.126");

    // Add extra config file
    const configInput = document.querySelector<HTMLInputElement>('input[name="sshConfigPath"]')!;
    const addFileBtn = [...document.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Add file",
    )!;
    await act(async () => {
      setInputValue(configInput, "~/.ssh/lab_config");
    });
    await act(async () => addFileBtn.click());
    expect(patches.at(-1)).toEqual({
      sshExtraConfigPaths: ["~/.ssh/work_config", "~/.ssh/lab_config"],
    });
  });
});
