// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DEFAULT_COST_GUARD_POLICY, type ComputeSnapshot } from "@eta/compute/types";
import type { DesktopPluginsSnapshot } from "../../../../src/shared/plugins.ts";
import { i18n } from "@/i18n";
import { ToastProvider } from "@/components/ui/toast";
import { NavigationRail } from "@/components/sidebar/navigation-rail";
import { DesktopCompute } from "@/components/compute/desktop-compute";
import { DesktopPlugins } from "@/components/plugins/desktop-plugins";
import {
  readCachedComputeSnapshot,
  readCachedPluginsSnapshot,
  warmComputeSnapshot,
  warmPluginsSnapshot,
  writeCachedComputeSnapshot,
} from "./panel-snapshots";

let root: Root;

function makeComputeSnapshot(label: string): ComputeSnapshot {
  return {
    cli: { available: true, version: "0.8.0" },
    accounts: [
      {
        id: "acct-1",
        provider: "colab",
        label,
        authStrategy: "oauth2",
        configPath: "/tmp/acct.json",
        connected: true,
        costGuard: { ...DEFAULT_COST_GUARD_POLICY },
      },
    ],
    activeAccountId: "acct-1",
    usage: {},
    sessions: {},
    errors: {},
    tunnels: [],
    plugins: [],
    pluginRuns: [],
    guardEvents: [],
  } as unknown as ComputeSnapshot;
}

function makePluginsSnapshot(name: string): DesktopPluginsSnapshot {
  return {
    plugins: [
      {
        id: "demo-plugin",
        name,
        version: "1.0.0",
        description: "Demo plugin",
        enabled: true,
        status: "enabled",
        tools: [],
        declaredTools: [],
        skillCount: 0,
        tags: [],
        supportsHealthCheck: false,
        canUninstall: false,
      },
    ],
  } as unknown as DesktopPluginsSnapshot;
}

function stubBridge(overrides: Record<string, unknown>) {
  const proxy = new Proxy(overrides, {
    get: (target, key: string) =>
      target[key] ?? (key.startsWith("subscribe") ? () => () => {} : async () => undefined),
  });
  vi.stubGlobal("eta", proxy);
  return proxy as unknown as Window["eta"];
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const name of ["ResizeObserver", "IntersectionObserver"]) {
    vi.stubGlobal(
      name,
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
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
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

test("hovering rail icons pre-warms snapshots so Compute and Plugins paint data on first render without a spinner flash", async () => {
  const computeSnap = makeComputeSnapshot("Warm GPU");
  const pluginsSnap = makePluginsSnapshot("Warm Extension");
  let resolveLiveCompute!: (value: ComputeSnapshot) => void;
  let resolveLivePlugins!: (value: DesktopPluginsSnapshot) => void;
  const computeSnapshot = vi
    .fn<() => Promise<ComputeSnapshot>>()
    .mockResolvedValueOnce(computeSnap)
    .mockImplementationOnce(
      () =>
        new Promise<ComputeSnapshot>((resolve) => {
          resolveLiveCompute = resolve;
        }),
    );
  const pluginsSnapshot = vi
    .fn<() => Promise<DesktopPluginsSnapshot>>()
    .mockResolvedValueOnce(pluginsSnap)
    .mockImplementationOnce(
      () =>
        new Promise<DesktopPluginsSnapshot>((resolve) => {
          resolveLivePlugins = resolve;
        }),
    );

  stubBridge({
    computeSnapshot,
    computeRefresh: vi.fn(() => new Promise<ComputeSnapshot>(() => {})),
    pluginsSnapshot,
  });

  await act(async () =>
    root.render(
      createElement(NavigationRail, {
        onHome: () => {},
        onCompute: () => {},
        onPlugins: () => {},
        onSettings: () => {},
      }),
    ),
  );

  const computeBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Compute"]')!;
  const pluginsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Plugins"]')!;

  await act(async () => {
    computeBtn.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    pluginsBtn.focus();
    await Promise.resolve();
  });

  expect(computeSnapshot).toHaveBeenCalledTimes(1);
  expect(pluginsSnapshot).toHaveBeenCalledTimes(1);
  expect(readCachedComputeSnapshot()?.accounts[0]?.label).toBe("Warm GPU");
  expect(readCachedPluginsSnapshot()?.plugins[0]?.name).toBe("Warm Extension");

  // Even while the live mount IPC call is still pending, DesktopCompute paints cached content immediately.
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(DesktopCompute, {
          onSettings: () => {},
          onOpenBrowserUrl: () => {},
          onClose: () => {},
        }),
      ),
    ),
  );
  expect(document.body.textContent).toContain("Warm GPU");
  resolveLiveCompute(computeSnap);

  // Same for DesktopPlugins: cached plugin list and detail hero appear immediately on render 1.
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(DesktopPlugins, {
          onSettings: () => {},
          onClose: () => {},
        }),
      ),
    ),
  );
  expect(document.body.textContent).toContain("Warm Extension");
  expect(document.querySelector(".animate-spin")).toBeNull();
  resolveLivePlugins(pluginsSnap);
});

test("stale warmup responses do not overwrite fresher committed snapshots or leak across bridges", async () => {
  let resolveWarmCompute!: (value: ComputeSnapshot) => void;
  let resolveWarmPlugins!: (value: DesktopPluginsSnapshot) => void;
  const bridgeA = stubBridge({
    computeSnapshot: vi.fn(
      () =>
        new Promise<ComputeSnapshot>((resolve) => {
          resolveWarmCompute = resolve;
        }),
    ),
    pluginsSnapshot: vi.fn(
      () =>
        new Promise<DesktopPluginsSnapshot>((resolve) => {
          resolveWarmPlugins = resolve;
        }),
    ),
  });

  // Duplicate warmups coalesce to one in-flight call.
  warmComputeSnapshot();
  warmComputeSnapshot();
  warmPluginsSnapshot();
  warmPluginsSnapshot();

  const fresh = makeComputeSnapshot("Fresh Account");
  writeCachedComputeSnapshot(bridgeA, fresh);
  resolveWarmCompute(makeComputeSnapshot("Stale Account"));
  await Promise.resolve();
  expect(readCachedComputeSnapshot()?.accounts[0]?.label).toBe("Fresh Account");

  // Replacing window.eta isolates the cache and ignores late completions from the previous bridge.
  stubBridge({});
  resolveWarmPlugins(makePluginsSnapshot("Old Bridge Plugin"));
  await Promise.resolve();
  expect(readCachedComputeSnapshot()).toBeNull();
  expect(readCachedPluginsSnapshot()).toBeNull();
});
