// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { WebSearchSettings, WebSearchStatusSnapshot } from "@eta/core/shared/web-search";
import { i18n } from "@/i18n";
import { ToastProvider } from "@/components/ui/toast";
import type { InputModel } from "@/components/input/types";
import { ToolSettings } from "./tool-settings";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("ToolSettings toggles web tools, groups providers with brand logos, selects search models, saves keys/URLs, and runs connectivity tests", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");

  let status: WebSearchStatusSnapshot = {
    mode: "auto",
    providers: [
      {
        id: "tavily",
        name: "Tavily",
        category: "search",
        available: false,
        authSource: "none",
        requiresKey: true,
      },
      {
        id: "exa",
        name: "Exa",
        category: "search",
        available: true,
        authSource: "keyless",
        requiresKey: false,
      },
      {
        id: "searxng",
        name: "SearXNG",
        category: "search",
        available: false,
        authSource: "none",
        requiresKey: false,
      },
      {
        id: "openai-codex",
        name: "Codex",
        category: "native",
        available: true,
        authSource: "credential",
        requiresKey: true,
        defaultModel: "gpt-6-luna",
        model: "gpt-6-luna",
      },
      {
        id: "deepseek",
        name: "DeepSeek",
        category: "native",
        available: true,
        authSource: "credential",
        requiresKey: true,
      },
    ],
  };

  const models: InputModel[] = [
    {
      provider: "openai-codex",
      id: "gpt-5.6-luna",
      name: "GPT-5.6 Luna",
      thinkingLevels: ["low", "medium", "high"],
    },
    {
      provider: "openai-codex",
      id: "gpt-6-luna",
      name: "GPT-6 Luna",
      thinkingLevels: ["low", "medium", "high"],
    },
    {
      provider: "openai-codex",
      id: "gpt-6.2-sol",
      name: "GPT-6.2 Sol",
      thinkingLevels: ["low", "medium", "high"],
    },
  ];

  const savedKeys: Array<[string, string]> = [];
  const tested: string[] = [];
  const webSearchUpdates: WebSearchSettings[] = [];
  window.eta = {
    webSearchStatus: async () => status,
    setWebSearchKey: async (providerId: string, apiKey: string) => {
      savedKeys.push([providerId, apiKey]);
      status = {
        ...status,
        providers: status.providers.map((p) =>
          p.id === providerId ? { ...p, available: true, authSource: "credential" } : p,
        ),
      };
      return status;
    },
    removeWebSearchKey: async () => status,
    testWebSearch: async (providerId: string) => {
      tested.push(providerId);
      return {
        ok: true,
        provider: providerId as "openai-codex",
        providerName: "Codex",
        resultCount: 4,
        durationMs: 180,
      };
    },
  } as unknown as typeof window.eta;

  const disabledChanges: string[][] = [];
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(
        ToastProvider,
        null,
        createElement(ToolSettings, {
          disabledTools: [],
          webSearch: { provider: "auto" },
          models,
          active: true,
          busy: false,
          onChange: (next) => disabledChanges.push(next),
          onWebSearchChange: (next) => webSearchUpdates.push(next),
        }),
      ),
    );
  });

  expect(container.textContent).toContain("Web search · web_search");
  expect(container.textContent).toContain("Web fetch · web_fetch");
  expect(container.textContent).toContain("Model & account search");
  expect(container.textContent).toContain("Dedicated search engines");
  expect(container.textContent).toContain("Reusing signed-in credential");
  expect(container.textContent).toContain("Direct search API (0 LLM tokens)");
  expect(container.querySelectorAll("img").length).toBeGreaterThanOrEqual(5);

  const webSearchToggle = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Web search (web_search)"]',
  )!;
  await act(async () => webSearchToggle.click());
  expect(disabledChanges[0]).toEqual(["web_search"]);

  // Select a custom search model for Codex (GPT-5.6 Luna).
  const codexModelTrigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Codex search model"]',
  )!;
  expect(codexModelTrigger.textContent).toContain("Default (GPT-6 Luna)");
  await act(async () => codexModelTrigger.click());
  const lunaOption = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === "GPT-5.6 Luna",
  )!;
  await act(async () => lunaOption.click());
  expect(webSearchUpdates.at(-1)).toMatchObject({
    provider: "auto",
    models: { "openai-codex": "gpt-5.6-luna" },
  });

  // DeepSeek uses a direct search endpoint and must not render a model selector.
  expect(container.querySelector('button[aria-label="DeepSeek search model"]')).toBeNull();

  // Open Tavily key editor and save a key.
  const addKeyButtons = [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (btn) => btn.textContent === "Add key",
  );
  await act(async () => addKeyButtons[0]!.click());
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Tavily API key"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "tvly-secret-123",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const saveButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent === "Save",
  )!;
  await act(async () => saveButton.click());
  expect(savedKeys).toEqual([["tavily", "tvly-secret-123"]]);

  // Open SearXNG URL editor on demand and save an instance URL.
  expect(container.querySelector('input[aria-label="SearXNG URL"]')).toBeNull();
  const setUrlButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent === "Set URL",
  )!;
  await act(async () => setUrlButton.click());
  const urlInput = container.querySelector<HTMLInputElement>('input[aria-label="SearXNG URL"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      urlInput,
      "http://localhost:8080",
    );
    urlInput.dispatchEvent(new Event("input", { bubbles: true }));
    urlInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const saveUrlButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent === "Save",
  )!;
  await act(async () => saveUrlButton.click());
  expect(webSearchUpdates.at(-1)).toMatchObject({ searxngUrl: "http://localhost:8080" });

  // Run connectivity test on Codex native search row (first enabled Test button in native section).
  const testButtons = [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (btn) => btn.textContent === "Test" && !btn.disabled,
  );
  await act(async () => testButtons[0]!.click());
  expect(tested).toEqual(["openai-codex"]);
  expect(container.textContent).toContain("Connected · 4 results · 180ms");
});
