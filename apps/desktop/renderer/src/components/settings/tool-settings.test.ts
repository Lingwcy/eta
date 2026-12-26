// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { WebSearchStatusSnapshot } from "@eta/core/shared/web-search";
import { i18n } from "@/i18n";
import { ToastProvider } from "@/components/ui/toast";
import { ToolSettings } from "./tool-settings";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("ToolSettings toggles web_search/web_fetch, saves API key, and runs connectivity test", async () => {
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
        id: "openai-codex",
        name: "Codex",
        category: "native",
        available: true,
        authSource: "credential",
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
    ],
  };

  const savedKeys: Array<[string, string]> = [];
  const tested: string[] = [];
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
          active: true,
          busy: false,
          onChange: (next) => disabledChanges.push(next),
          onWebSearchChange: () => {},
        }),
      ),
    );
  });

  expect(container.textContent).toContain("Web search · web_search");
  expect(container.textContent).toContain("Web fetch · web_fetch");
  expect(container.textContent).toContain("Reusing signed-in credential");

  const webSearchToggle = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Web search (web_search)"]',
  )!;
  await act(async () => webSearchToggle.click());
  expect(disabledChanges[0]).toEqual(["web_search"]);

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

  // Run connectivity test on Codex native search row.
  const testButtons = [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (btn) => btn.textContent === "Test" && !btn.disabled,
  );
  await act(async () => testButtons[1]!.click());
  expect(tested).toEqual(["openai-codex"]);
  expect(container.textContent).toContain("Connected · 4 results · 180ms");
});
