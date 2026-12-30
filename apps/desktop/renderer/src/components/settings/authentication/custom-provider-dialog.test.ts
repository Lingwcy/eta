// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type {
  CustomProviderSaveInput,
  CustomProviderSummary,
  CustomProviderTestInput,
  CustomProviderTestResult,
} from "@eta/core/shared/custom-providers";
import { i18n } from "@/i18n";
import { CustomProviderDialog } from "./custom-provider-dialog";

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

async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function findButton(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === label,
  );
}

test("create flow validates secrets without trimming, interacts with Select/Collapsible/headers/models, tests connection, and saves", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("en");

  const testCalls: CustomProviderTestInput[] = [];
  const saveCalls: CustomProviderSaveInput[] = [];
  const discovered = Array.from({ length: 10 }, (_, idx) => ({
    id: idx === 0 ? "gpt-6-luna" : idx === 1 ? "gpt-6.1-sol" : `model-${idx}`,
    name: idx === 0 ? "GPT-6 Luna" : idx === 1 ? "GPT-6.1 Sol" : `Model ${idx}`,
  }));

  vi.stubGlobal("eta", {
    testCustomProvider: vi.fn(
      async (input: CustomProviderTestInput): Promise<CustomProviderTestResult> => {
        testCalls.push(input);
        if (input.mode === "discover") {
          return {
            ok: true,
            latencyMs: 95,
            discoveredModels: discovered,
            discoveryOk: true,
          };
        }
        return {
          ok: true,
          latencyMs: 142,
          testedModelId: input.testModelId ?? "gpt-6-luna",
          discoveredModels: discovered,
          discoveryOk: true,
          probeOk: true,
        };
      },
    ),
    saveCustomProvider: vi.fn(async (input: CustomProviderSaveInput) => {
      saveCalls.push(input);
      return { id: "acme-relay", name: input.name } as CustomProviderSummary;
    }),
  });

  const onSaved = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(CustomProviderDialog, {
        open: true,
        onOpenChange,
        onSaved,
      }),
    );
  });

  const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
  const baseUrlInput = document.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!;
  const apiKeyInput = document.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!;

  await setInputValue(nameInput, "Acme Relay");
  await setInputValue(baseUrlInput, "https://relay.example.com/v1");

  // Leading/trailing whitespace in API key must be rejected inline rather than silently trimmed.
  await setInputValue(apiKeyInput, " sk-test-token ");
  expect(apiKeyInput.value).toBe(" sk-test-token ");
  expect(document.body.textContent).toContain("leading or trailing spaces");
  expect(findButton("Save")!.disabled).toBe(true);
  expect(findButton("Fetch models")!.disabled).toBe(true);

  await setInputValue(apiKeyInput, "sk-test-token");
  expect(document.body.textContent).not.toContain("leading or trailing spaces");

  // Real Base UI Select interaction: switch to Anthropic to verify auth header selector appears, then back to Responses.
  const protocolTrigger = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Protocol"]',
  )!;
  await act(async () => protocolTrigger.click());
  const anthropicOpt = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((opt) =>
    opt.textContent?.includes("Anthropic Messages"),
  )!;
  await act(async () => anthropicOpt.click());

  // Expand Advanced Collapsible.
  await act(async () => findButton("Advanced")!.click());
  expect(document.querySelector('button[aria-label="Anthropic auth header"]')).not.toBeNull();

  // Switch back to OpenAI Responses -> Anthropic auth header hides.
  await act(async () => protocolTrigger.click());
  const responsesOpt = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((opt) =>
    opt.textContent?.includes("OpenAI Responses"),
  )!;
  await act(async () => responsesOpt.click());
  expect(document.querySelector('button[aria-label="Anthropic auth header"]')).toBeNull();

  // Configure Model catalog URL & custom HTTP header under Advanced.
  const catalogInput = document.querySelector<HTMLInputElement>(
    'input[aria-label="Model catalog URL"]',
  )!;
  await setInputValue(catalogInput, "https://relay.example.com/v1/models");

  await act(async () => findButton("Add header")!.click());
  const headerNameInput = document.querySelector<HTMLInputElement>(
    'input[aria-label="Header name"]',
  )!;
  const headerValueInput = document.querySelector<HTMLInputElement>(
    'input[aria-label="Header value"]',
  )!;

  // Forbidden hop-by-hop header is rejected inline.
  await setInputValue(headerNameInput, "Host");
  await setInputValue(headerValueInput, "evil.example");
  expect(document.body.textContent).toContain("Invalid or restricted HTTP header name");
  expect(findButton("Save")!.disabled).toBe(true);

  await setInputValue(headerNameInput, "x-relay-authorization");
  await setInputValue(headerValueInput, "test-extension-header");
  expect(document.body.textContent).not.toContain("Invalid or restricted HTTP header name");

  // Add manual model ID.
  const manualInput = document.querySelector<HTMLInputElement>(
    'input[aria-label="Manual model IDs"]',
  )!;
  await setInputValue(manualInput, "gpt-6.1-sol");
  await act(async () => findButton("Add")!.click());
  expect(document.body.textContent).toContain("gpt-6.1-sol");

  // Fetch models via real button click.
  await act(async () => findButton("Fetch models")!.click());
  expect(testCalls).toHaveLength(1);
  expect(testCalls[0]).toMatchObject({
    mode: "discover",
    wireApi: "openai-responses",
    baseUrl: "https://relay.example.com/v1",
    modelCatalogUrl: "https://relay.example.com/v1/models",
    apiKey: "sk-test-token",
    headers: [{ name: "x-relay-authorization", value: "test-extension-header" }],
    manualModels: [{ id: "gpt-6.1-sol" }],
  });
  expect(document.body.textContent).toContain("Fetched 10 models · 95ms");

  // >8 discovered models reveals filter input; uncheck one model to test subset selection.
  const filterInput = document.querySelector<HTMLInputElement>(
    'input[aria-label="Filter discovered models…"]',
  )!;
  expect(filterInput).not.toBeNull();
  await setInputValue(filterInput, "model-9");
  const checkboxes = document.querySelectorAll<HTMLInputElement>(
    'input[type="checkbox"][aria-label]',
  );
  expect(checkboxes).toHaveLength(1);
  expect(checkboxes[0]!.getAttribute("aria-label")).toBe("model-9");
  await act(async () => checkboxes[0]!.click());
  expect(document.body.textContent).toContain("9 / 10 enabled");

  // Probe connectivity with explicit test model ID (gpt-6-luna).
  const testModelInput = document.querySelector<HTMLInputElement>(
    'input[aria-label="Test model ID"]',
  )!;
  await setInputValue(testModelInput, "gpt-6-luna");
  await act(async () => findButton("Test connection")!.click());
  expect(testCalls).toHaveLength(2);
  expect(testCalls[1]).toMatchObject({
    mode: "probe",
    testModelId: "gpt-6-luna",
  });
  expect(document.body.textContent).toContain("Connected · gpt-6-luna · 142ms");

  // Save configuration.
  await act(async () => findButton("Save")!.click());
  expect(saveCalls).toHaveLength(1);
  expect(saveCalls[0]).toMatchObject({
    name: "Acme Relay",
    wireApi: "openai-responses",
    baseUrl: "https://relay.example.com/v1",
    modelCatalogUrl: "https://relay.example.com/v1/models",
    apiKey: "sk-test-token",
    headers: [{ name: "x-relay-authorization", value: "test-extension-header" }],
    modelDiscovery: true,
    manualModels: [{ id: "gpt-6.1-sol" }],
  });
  expect(saveCalls[0]!.enabledModelIds).not.toContain("model-9");
  expect(saveCalls[0]!.enabledModelIds).toHaveLength(9);
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("edit mode preserves stored API key and secret headers without round-tripping raw secrets", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("en");

  const testCalls: CustomProviderTestInput[] = [];
  const saveCalls: CustomProviderSaveInput[] = [];
  const existing: CustomProviderSummary = {
    id: "acme-relay",
    name: "Acme Relay",
    wireApi: "openai-responses",
    baseUrl: "https://relay.example.com/v1",
    modelCatalogUrl: "https://relay.example.com/v1/models",
    hasApiKey: true,
    apiKeyPreview: "sk-t…9999",
    keyOptional: false,
    headers: [
      {
        name: "x-relay-authorization",
        maskedValue: "test…ader",
        secret: true,
      },
      {
        name: "X-Region",
        value: "ap-east",
        secret: false,
      },
    ],
    modelDiscovery: true,
    manualModels: [{ id: "gpt-6.1-sol" }],
    discoveredModels: [{ id: "gpt-6-luna", name: "GPT-6 Luna" }],
    availableModelCount: 2,
  };

  vi.stubGlobal("eta", {
    testCustomProvider: vi.fn(async (input: CustomProviderTestInput) => {
      testCalls.push(input);
      return {
        ok: true,
        latencyMs: 60,
        testedModelId: "gpt-6.1-sol",
        discoveredModels: existing.discoveredModels,
      } satisfies CustomProviderTestResult;
    }),
    saveCustomProvider: vi.fn(async (input: CustomProviderSaveInput) => {
      saveCalls.push(input);
      return existing;
    }),
  });

  const onSaved = vi.fn(async () => {});
  const onOpenChange = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(CustomProviderDialog, {
        open: true,
        provider: existing,
        onOpenChange,
        onSaved,
      }),
    );
  });

  // Raw API key and secret header values must never be prefilled in DOM inputs.
  const apiKeyInput = document.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!;
  expect(apiKeyInput.value).toBe("");
  expect(document.body.textContent).toContain("Saved: sk-t…9999");

  // Advanced auto-expanded because headers/catalogUrl are present.
  const headerValueInputs = document.querySelectorAll<HTMLInputElement>(
    'input[aria-label="Header value"]',
  );
  expect(headerValueInputs).toHaveLength(2);
  expect(headerValueInputs[0]!.value).toBe("");
  expect(headerValueInputs[0]!.placeholder).toContain("test…ader");
  expect(headerValueInputs[1]!.value).toBe("ap-east");

  // Test connection passes existingProviderId and preserveExisting without raw secrets.
  await act(async () => findButton("Test connection")!.click());
  expect(testCalls).toHaveLength(1);
  expect(testCalls[0]).toMatchObject({
    existingProviderId: "acme-relay",
    headers: [
      { name: "x-relay-authorization", preserveExisting: true },
      { name: "X-Region", value: "ap-east" },
    ],
  });
  expect(testCalls[0]!.apiKey).toBeUndefined();
  expect(testCalls[0]!.clearApiKey).toBeUndefined();

  // Save after only renaming preserves stored key and secret header.
  const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
  await setInputValue(nameInput, "Acme Renamed");
  await act(async () => findButton("Save")!.click());

  expect(saveCalls).toHaveLength(1);
  expect(saveCalls[0]).toMatchObject({
    id: "acme-relay",
    name: "Acme Renamed",
    headers: [
      { name: "x-relay-authorization", preserveExisting: true },
      { name: "X-Region", value: "ap-east" },
    ],
  });
  expect(saveCalls[0]!.apiKey).toBeUndefined();
  expect(saveCalls[0]!.clearApiKey).toBeUndefined();
});

test("edit mode handles clearApiKey warning on public host, clearing key on localhost, replacing secret header, and resetting enabledModelIds", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("en");

  const saveCalls: CustomProviderSaveInput[] = [];
  const existing: CustomProviderSummary = {
    id: "relay",
    name: "Relay",
    wireApi: "openai-completions",
    baseUrl: "https://relay.example.com/v1",
    hasApiKey: true,
    apiKeyPreview: "sk-1…9999",
    keyOptional: false,
    headers: [{ name: "X-Api-Token", maskedValue: "tok-…1234", secret: true }],
    modelDiscovery: true,
    manualModels: [],
    enabledModelIds: ["m1"],
    discoveredModels: [
      { id: "m1", name: "M1" },
      { id: "m2", name: "M2" },
    ],
    availableModelCount: 1,
  };

  vi.stubGlobal("eta", {
    saveCustomProvider: vi.fn(async (input: CustomProviderSaveInput) => {
      saveCalls.push(input);
      return existing;
    }),
  });

  const onSaved = vi.fn(async () => {});
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(CustomProviderDialog, {
        open: true,
        provider: existing,
        onOpenChange: () => {},
        onSaved,
      }),
    );
  });

  // Clearing saved key on a public host without explicit auth header warns and blocks Save.
  await act(async () => findButton("Clear key")!.click());
  expect(document.body.textContent).toContain("Enter an API key");
  expect(findButton("Save")!.disabled).toBe(true);

  // Switching to localhost makes key optional so clearApiKey can be saved.
  const baseUrlInput = document.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!;
  await setInputValue(baseUrlInput, "http://127.0.0.1:11434/v1");
  expect(findButton("Save")!.disabled).toBe(false);

  // Replacing secret header value clears preserveExisting.
  const headerValueInput = document.querySelector<HTMLInputElement>(
    'input[aria-label="Header value"]',
  )!;
  await setInputValue(headerValueInput, "new-token-val");

  // Clicking "Select all" resets enabledModelIds subset back to null.
  await act(async () => findButton("Select all")!.click());

  await act(async () => findButton("Save")!.click());
  expect(saveCalls).toHaveLength(1);
  expect(saveCalls[0]).toMatchObject({
    id: "relay",
    clearApiKey: true,
    enabledModelIds: null,
    headers: [{ name: "X-Api-Token", value: "new-token-val" }],
  });
  expect(saveCalls[0]!.apiKey).toBeUndefined();
});

test("closing during an in-flight test drops stale completion when reopened, and save errors preserve form state", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("en");

  const heldTest = Promise.withResolvers<CustomProviderTestResult>();
  const saveCustomProvider = vi.fn(async () => {
    throw new Error("Simulated save failure");
  });

  vi.stubGlobal("eta", {
    testCustomProvider: vi.fn(() => heldTest.promise),
    saveCustomProvider,
  });

  const onSaved = vi.fn(async () => {});
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  function renderDialog(open: boolean, provider?: CustomProviderSummary) {
    return act(async () => {
      root!.render(
        createElement(CustomProviderDialog, {
          open,
          provider,
          onOpenChange: () => {},
          onSaved,
        }),
      );
    });
  }

  await renderDialog(true);
  await setInputValue(
    document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!,
    "First Relay",
  );
  await setInputValue(
    document.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!,
    "http://127.0.0.1:8080/v1",
  );

  // Start in-flight fetch (localhost does not require API key).
  await act(async () => findButton("Fetch models")!.click());
  expect(document.body.textContent).toContain("Fetching…");

  // Close and reopen for a clean create session before the old request finishes.
  await renderDialog(false);
  await renderDialog(true);

  await act(async () => {
    heldTest.resolve({
      ok: true,
      latencyMs: 25,
      discoveredModels: [{ id: "stale-model", name: "Stale Model" }],
      discoveryOk: true,
    });
  });

  // Stale discovery results must never appear in the newly opened dialog.
  expect(document.body.textContent).not.toContain("stale-model");
  expect(document.body.textContent).not.toContain("Fetched 1 model");

  // Failed save keeps user's draft intact and displays inline alert.
  const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
  const baseUrlInput = document.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!;
  await setInputValue(nameInput, "Local Ollama");
  await setInputValue(baseUrlInput, "http://localhost:11434/v1");
  await act(async () => findButton("Save")!.click());

  expect(saveCustomProvider).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("Simulated save failure");
  expect(nameInput.value).toBe("Local Ollama");
  expect(baseUrlInput.value).toBe("http://localhost:11434/v1");
  expect(onSaved).not.toHaveBeenCalled();
});

test("successful empty discovery clears stale discovered models while failed discovery preserves them", async () => {
  setupDomGlobals();
  await i18n.changeLanguage("en");

  const testCustomProvider = vi
    .fn<() => Promise<CustomProviderTestResult>>()
    .mockResolvedValueOnce({
      ok: false,
      discoveredModels: [],
      discoveryOk: false,
      discoveryError: "HTTP 502 Bad Gateway",
    })
    .mockResolvedValueOnce({
      ok: true,
      latencyMs: 32,
      discoveredModels: [],
      discoveryOk: true,
    });

  vi.stubGlobal("eta", {
    testCustomProvider,
  });

  const existing: CustomProviderSummary = {
    id: "relay",
    name: "Relay",
    wireApi: "openai-responses",
    baseUrl: "http://127.0.0.1:8080/v1",
    hasApiKey: false,
    keyOptional: true,
    headers: [],
    modelDiscovery: true,
    manualModels: [],
    discoveredModels: [{ id: "old-model", name: "Old Model" }],
    availableModelCount: 1,
  };

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(CustomProviderDialog, {
        open: true,
        provider: existing,
        onOpenChange: () => {},
        onSaved: async () => {},
      }),
    );
  });

  expect(document.body.textContent).toContain("old-model");

  // Failed discovery preserves previously discovered models.
  await act(async () => findButton("Fetch models")!.click());
  expect(document.body.textContent).toContain("HTTP 502 Bad Gateway");
  expect(document.body.textContent).toContain("old-model");

  // Successful empty discovery clears stale discovered models.
  await act(async () => findButton("Fetch models")!.click());
  expect(document.body.textContent).toContain("Fetched 0 models · 32ms");
  expect(document.body.textContent).not.toContain("old-model");
});
