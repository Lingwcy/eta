// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { CustomProviderSummary } from "@eta/core/shared/custom-providers";
import type { DesktopLibrary } from "../../../../../src/bridge.ts";
import { i18n } from "@/i18n";
import { ToastProvider } from "@/components/ui/toast";
import { DesktopSettings } from "@/components/desktop-settings";
import { AuthenticationSettings } from "./authentication-settings";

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
  await i18n.changeLanguage("zh-CN");
});

function setupDomGlobals() {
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
}

function makeLibrary(overrides: Partial<DesktopLibrary> = {}): DesktopLibrary {
  return {
    projects: [],
    workspaces: [],
    threads: [],
    settings: { defaultThinkingLevel: "off" },
    models: [],
    providers: [
      { id: "openai", name: "OpenAI", methods: ["api_key"] },
      { id: "openai-codex", name: "Codex", accountLabel: "ChatGPT", methods: ["oauth"] },
    ],
    credentials: [],
    customProviders: [],
    ...overrides,
  };
}

const sampleCustom: CustomProviderSummary = {
  id: "acme-relay",
  name: "Acme Relay",
  wireApi: "openai-responses",
  baseUrl: "https://relay.example.com/v1",
  hasApiKey: true,
  apiKeyPreview: "sk-t…9999",
  keyOptional: false,
  headers: [],
  modelDiscovery: true,
  manualModels: [{ id: "gpt-6.1-sol" }],
  discoveredModels: [{ id: "gpt-6-luna", name: "GPT-6 Luna" }],
  availableModelCount: 2,
};

function findButton(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === label,
  );
}

test("custom provider entry appears only in api_key login, not oauth, and opens config panel", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("en");
  vi.stubGlobal("eta", {
    refreshCustomProvider: vi.fn(),
    deleteCustomProvider: vi.fn(),
  });

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const props = {
    library: makeLibrary(),
    busy: false,
    act: async (action: () => Promise<void>) => {
      await action();
    },
    reconnect: vi.fn(),
    refresh: vi.fn(async () => {}),
  };

  // OAuth tab must not show Custom entry or Add custom button.
  await act(async () => {
    root!.render(createElement(AuthenticationSettings, { ...props, method: "oauth" }));
  });
  expect(findButton("Add custom")).toBeUndefined();
  expect(findButton("Configure")).toBeUndefined();
  expect(container.textContent).not.toContain("Connect third-party APIs");

  // API key tab renders empty Custom card and Add custom button.
  await act(async () => {
    root!.render(createElement(AuthenticationSettings, { ...props, method: "api_key" }));
  });
  expect(findButton("Add custom")).toBeDefined();
  expect(container.textContent).toContain("Custom");
  expect(container.textContent).toContain("Connect third-party APIs");

  // Clicking Configure opens the configuration panel dialog.
  await act(async () => findButton("Configure")!.click());
  expect(document.body.textContent).toContain("Add custom provider");
  expect(document.querySelector('input[aria-label="Base URL"]')).not.toBeNull();
});

test("renders saved custom providers with refresh, edit, search, and delete confirmation", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("en");

  const refreshCustomProvider = vi.fn(async () => sampleCustom);
  const deleteCustomProvider = vi.fn(async () => {});
  const refresh = vi.fn(async () => {});
  vi.stubGlobal("eta", {
    refreshCustomProvider,
    deleteCustomProvider,
  });

  const library = makeLibrary({
    providers: [
      { id: "openai", name: "OpenAI", methods: ["api_key"] },
      { id: "acme-relay", name: "Acme Relay", methods: [] },
    ],
    customProviders: [sampleCustom],
  });

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(AuthenticationSettings, {
        library,
        method: "api_key",
        busy: false,
        act: async (action) => {
          await action();
        },
        reconnect: vi.fn(),
        refresh,
      }),
    );
  });

  // Displays custom section above built-in without duplicating Acme Relay in built-in list.
  expect(container.textContent).toContain("Custom providers");
  expect(container.textContent).toContain("Built-in providers");
  expect(container.textContent).toContain("Acme Relay");
  expect(container.textContent).toContain("Responses · relay.example.com · 2 available models");

  // Search filters custom providers without showing bogus "No matching providers" when custom matches.
  const searchInput = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search model providers"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      searchInput,
      "acme",
    );
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    searchInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(container.textContent).toContain("Acme Relay");
  expect(container.textContent).not.toContain("OpenAI");
  expect(container.textContent).not.toContain("No matching providers");

  // Refresh action invokes IPC and refreshes library.
  const refreshButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Refresh models for Acme Relay"]',
  )!;
  await act(async () => refreshButton.click());
  expect(refreshCustomProvider).toHaveBeenCalledWith("acme-relay");
  expect(refresh).toHaveBeenCalledTimes(1);

  // Edit button opens CustomProviderDialog in edit mode.
  await act(async () => findButton("Update configuration")!.click());
  expect(document.body.textContent).toContain("Edit Acme Relay");
  await act(async () => findButton("Cancel")!.click());
  expect(document.body.textContent).not.toContain("Edit Acme Relay");

  // Delete button opens confirmation dialog; confirm invokes deleteCustomProvider.
  const deleteButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Delete Acme Relay"]',
  )!;
  await act(async () => deleteButton.click());
  expect(document.body.textContent).toContain("Delete custom provider?");
  await act(async () => findButton("Delete")!.click());
  expect(deleteCustomProvider).toHaveBeenCalledWith("acme-relay");
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).not.toContain("Delete custom provider?");
});

test("DesktopSettings defaults to api-keys tab when defaultProvider is a custom provider", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("en");
  vi.stubGlobal("eta", {
    updateState: async () => ({ status: "idle" }),
    subscribeUpdate: () => () => {},
  });

  const library = makeLibrary({
    settings: {
      defaultProvider: "acme-relay",
      defaultModel: "gpt-6.1-sol",
      defaultThinkingLevel: "off",
    },
    customProviders: [sampleCustom],
  });

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(
        ToastProvider,
        null,
        createElement(DesktopSettings, {
          library,
          busy: false,
          error: null,
          updateSettings: async () => {},
          act: async (action) => {
            await action();
          },
          reconnect: () => {},
          refreshAuthentication: async () => {},
          onClose: () => {},
        }),
      ),
    );
  });

  expect(container.textContent).toContain("Sign in with an API key");
  expect(container.textContent).toContain("Acme Relay");
});

test("refresh and delete failures surface actionable alerts without dismissing delete confirmation, and zh-CN copy renders", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("zh-CN");

  vi.stubGlobal("eta", {
    refreshCustomProvider: vi.fn(async () => {
      throw new Error("Relay timeout");
    }),
    deleteCustomProvider: vi.fn(async () => {
      throw new Error("Delete failed");
    }),
  });

  const library = makeLibrary({
    providers: [
      { id: "openai", name: "OpenAI", methods: ["api_key"] },
      { id: "acme-relay", name: "Acme Relay", methods: [] },
    ],
    customProviders: [sampleCustom],
  });

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(AuthenticationSettings, {
        library,
        method: "api_key",
        busy: false,
        act: async (action) => {
          await action();
        },
        reconnect: vi.fn(),
        refresh: vi.fn(async () => {}),
      }),
    );
  });

  expect(container.textContent).toContain("新增自定义");
  expect(container.textContent).toContain("自定义服务");

  // Failed refresh shows inline alert.
  const refreshButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="刷新 Acme Relay 的模型"]',
  )!;
  await act(async () => refreshButton.click());
  expect(container.textContent).toContain("Relay timeout");

  // Failed delete keeps confirmation dialog open with error alert.
  const deleteButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="删除 Acme Relay"]',
  )!;
  await act(async () => deleteButton.click());
  expect(document.body.textContent).toContain("删除自定义服务？");
  await act(async () => findButton("删除")!.click());
  expect(document.body.textContent).toContain("Delete failed");
  expect(document.body.textContent).toContain("删除自定义服务？");
});
