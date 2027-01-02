// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  DEFAULT_COST_GUARD_POLICY,
  type ComputeAccount,
  type ComputeSnapshot,
} from "@eta/compute/types";
import { i18n } from "@/i18n";
import { ToastProvider } from "@/components/ui/toast";
import { DesktopCompute } from "./desktop-compute";

let root: Root;
let snapshot: ComputeSnapshot;
let listeners: Array<() => void>;
let bridge: Record<string, ReturnType<typeof vi.fn>>;

const account = (id: string, label: string): ComputeAccount => ({
  id,
  provider: "colab",
  label,
  authStrategy: "oauth2",
  configPath: `/tmp/${id}.json`,
  connected: true,
  costGuard: { ...DEFAULT_COST_GUARD_POLICY },
});

function makeSnapshot(): ComputeSnapshot {
  return {
    cli: { available: true, version: "0.8.0" },
    accounts: [account("main", "Ultra"), account("spare", "Spare")],
    activeAccountId: "main",
    usage: {
      main: {
        balance: 805.82,
        burnRatePerHour: 2.73,
        estimatedHoursRemaining: 295.2,
        baselineBalance: 805.82,
        spentSinceBaseline: 0,
        currencyLabel: "CU",
        checkedAt: 1,
      },
    },
    sessions: {
      main: [
        {
          id: "main:svp",
          name: "svp",
          endpoint: "gpu-l4-s-abc",
          provider: "colab",
          accountId: "main",
          status: "running",
          accelerator: { kind: "gpu", variant: "L4" },
        },
      ],
    },
    errors: {},
    tunnels: [],
    plugins: [],
    pluginRuns: [],
    guardEvents: [],
  } as unknown as ComputeSnapshot;
}

const flush = () =>
  act(async () => {
    await Promise.resolve();
  });

const byText = <T extends HTMLElement>(selector: string, text: string) =>
  [...document.querySelectorAll<T>(selector)].find((element) =>
    element.textContent?.includes(text),
  );

async function poll<T>(read: () => T | undefined | null): Promise<T> {
  let value: T | undefined | null;
  await expect
    .poll(async () => {
      await flush();
      value = read();
      return Boolean(value);
    })
    .toBe(true);
  return value!;
}

async function type(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const name of ["ResizeObserver", "IntersectionObserver"])
    vi.stubGlobal(
      name,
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
  snapshot = makeSnapshot();
  listeners = [];
  bridge = {
    computeSnapshot: vi.fn(async () => snapshot),
    computeRefresh: vi.fn(async () => snapshot),
    subscribeCompute: vi.fn((listener: () => void) => {
      listeners.push(listener);
      return () => {};
    }),
    computeRestartKernel: vi.fn(async () => snapshot),
    computeUpdateCostGuard: vi.fn(async () => snapshot),
    computePreviewSwitch: vi.fn(async (toAccountId: string) => ({
      fromAccountId: "main",
      toAccountId,
      activeSessionCount: 1,
      activeTunnelCount: 0,
      runningPluginCount: 0,
      costGuardEnabled: false,
      affectedSessions: ["svp"],
    })),
    computeSelectAccount: vi.fn(async () => snapshot),
  };
  // The navigation rail reads unrelated app state; give it inert subscriptions and reads.
  vi.stubGlobal(
    "eta",
    new Proxy(bridge, {
      get: (target, key: string) =>
        target[key] ?? (key.startsWith("subscribe") ? () => () => {} : async () => undefined),
    }),
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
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
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

test("runtime row menu opens and restarts the chosen runtime", async () => {
  await poll(() => byText("p", "svp"));
  const trigger = await poll(() =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Actions for svp"]'),
  );
  await act(async () => trigger.click());
  const restart = await poll(() => byText<HTMLElement>('[role="menuitem"]', "Restart kernel"));
  await act(async () => restart.click());
  await poll(() => bridge.computeRestartKernel!.mock.calls.length > 0 || null);
  expect(bridge.computeRestartKernel).toHaveBeenCalledWith("main", "svp");
});

test("cost guard edits survive snapshot pushes and save as numbers", async () => {
  await act(async () => byText<HTMLElement>('[role="radio"]', "Cost guard")!.click());
  const floor = await poll(() =>
    document.querySelector<HTMLInputElement>('input[aria-label="Balance floor"]'),
  );
  const save = () => byText<HTMLButtonElement>("button", "Save")!;
  expect(save().disabled).toBe(true);
  await type(floor, "12");
  expect(save().disabled).toBe(false);

  // An unrelated push recreates the policy object without changing it.
  snapshot = makeSnapshot();
  await act(async () => listeners.forEach((listener) => listener()));
  await flush();
  expect(floor.value).toBe("12");

  await act(async () => save().click());
  expect(bridge.computeUpdateCostGuard).toHaveBeenCalledWith(
    "main",
    expect.objectContaining({ balanceFloorCu: 12, maxRuntimeMinutes: 240 }),
  );
});

test("switching away from running work asks before changing accounts", async () => {
  const spare = await poll(() => byText<HTMLButtonElement>("aside button", "Spare"));
  await act(async () => spare.click());
  const confirm = await poll(() => byText<HTMLButtonElement>('[role="dialog"] button', "Switch"));
  expect(bridge.computeSelectAccount).not.toHaveBeenCalled();
  await act(async () => confirm.click());
  await poll(() => bridge.computeSelectAccount!.mock.calls.length > 0 || null);
  expect(bridge.computeSelectAccount).toHaveBeenCalledWith("spare");
});

test("adding an account submits the chosen platform with its settings", async () => {
  bridge.computeAddAccount = vi.fn(async () => snapshot);
  const add = await poll(() => byText<HTMLButtonElement>("aside button", "Add account"));
  await act(async () => add.click());
  const name = await poll(() =>
    document.querySelector<HTMLInputElement>('[role="dialog"] input[aria-label="Account name"]'),
  );
  expect(document.querySelector('[role="dialog"] [aria-label="Platform"]')?.textContent).toContain(
    "Google Colab",
  );
  await type(name, "Team A100");
  await act(async () => byText<HTMLButtonElement>('[role="dialog"] button', "Connect")!.click());
  await poll(() => bridge.computeAddAccount!.mock.calls.length > 0 || null);
  expect(bridge.computeAddAccount).toHaveBeenCalledWith({
    provider: "colab",
    label: "Team A100",
    authStrategy: "oauth2",
  });
  await poll(() => (document.querySelector('[role="dialog"]') ? null : true));
});

test("adding an AutoDL account requires a token and submits API settings", async () => {
  bridge.computeAddAccount = vi.fn(async () => snapshot);
  const add = await poll(() => byText<HTMLButtonElement>("aside button", "Add account"));
  await act(async () => add.click());
  const platformTrigger = await poll(() =>
    document.querySelector<HTMLElement>('[role="dialog"] [aria-label="Platform"]'),
  );
  await act(async () => platformTrigger.click());
  const autodlOption = await poll(() => byText<HTMLElement>('[role="option"]', "AutoDL"));
  await act(async () => autodlOption.click());

  const name = await poll(() =>
    document.querySelector<HTMLInputElement>('[role="dialog"] input[aria-label="Account name"]'),
  );
  const token = await poll(() =>
    document.querySelector<HTMLInputElement>('[role="dialog"] input[aria-label="API token / key"]'),
  );
  const connect = () => byText<HTMLButtonElement>('[role="dialog"] button', "Connect")!;

  await type(name, "AutoDL CN");
  expect(connect().disabled).toBe(true);
  await type(token, "adl-tok-123");
  expect(connect().disabled).toBe(false);

  await act(async () => connect().click());
  await poll(() => bridge.computeAddAccount!.mock.calls.length > 0 || null);
  expect(bridge.computeAddAccount).toHaveBeenCalledWith({
    provider: "autodl",
    label: "AutoDL CN",
    authStrategy: "token",
    apiKey: "adl-tok-123",
  });
});

test("AutoDL account shows CNY balance, hides unsupported tabs, and can start stopped instances", async () => {
  snapshot = {
    cli: { available: false, error: "colab missing" },
    accounts: [
      {
        id: "autodl-1",
        provider: "autodl",
        label: "AutoDL Main",
        authStrategy: "token",
        configPath: "https://api.autodl.com",
        hasApiKey: true,
        connected: true,
        costGuard: { ...DEFAULT_COST_GUARD_POLICY },
      },
    ],
    activeAccountId: "autodl-1",
    usage: {
      "autodl-1": {
        balance: 88.5,
        burnRatePerHour: null,
        estimatedHoursRemaining: null,
        baselineBalance: 88.5,
        spentSinceBaseline: 0,
        currencyLabel: "CNY",
        checkedAt: 1,
      },
    },
    sessions: {
      "autodl-1": [
        {
          id: "autodl-1:pro-1",
          name: "pro-1",
          provider: "autodl",
          accountId: "autodl-1",
          status: "stopped",
          accelerator: { kind: "gpu", variant: "RTX 4090 (48G)" },
        },
      ],
    },
    errors: {},
    tunnels: [],
    plugins: [],
    pluginRuns: [],
    guardEvents: [],
    updatedAt: 1,
  };
  bridge.computeStartSession = vi.fn(async () => snapshot);

  await act(async () => listeners.forEach((listener) => listener()));
  await poll(() => byText("span", "88.50"));
  expect(document.body.textContent).toContain("CNY");
  expect(document.body.textContent).not.toContain("Colab CLI not found");
  expect(byText('[role="radio"]', "Plugins")).toBeUndefined();
  expect(byText('[role="radio"]', "Console")).toBeUndefined();

  const startBtn = await poll(() =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Start"]'),
  );
  await act(async () => startBtn.click());
  await poll(() => bridge.computeStartSession!.mock.calls.length > 0 || null);
  expect(bridge.computeStartSession).toHaveBeenCalledWith("autodl-1", "pro-1");
});

test("cost guard clamps pollIntervalSec to [15, 3600] and disables limit inputs while saving", async () => {
  const gate = Promise.withResolvers<typeof snapshot>();
  bridge.computeUpdateCostGuard = vi.fn(() => gate.promise);

  await act(async () => byText<HTMLElement>('[role="radio"]', "Cost guard")!.click());
  const pollInput = await poll(() =>
    document.querySelector<HTMLInputElement>('input[aria-label="Check interval"]'),
  );
  const floorInput = await poll(() =>
    document.querySelector<HTMLInputElement>('input[aria-label="Balance floor"]'),
  );
  const save = () => byText<HTMLButtonElement>("button", "Save")!;

  await type(pollInput, "99999");
  await act(async () => save().click());

  expect(bridge.computeUpdateCostGuard).toHaveBeenCalledWith(
    "main",
    expect.objectContaining({ pollIntervalSec: 3600 }),
  );
  expect(floorInput.disabled).toBe(true);
  expect(pollInput.disabled).toBe(true);

  gate.resolve(snapshot);
  await flush();
  expect(floorInput.disabled).toBe(false);
  expect(pollInput.disabled).toBe(false);
});
