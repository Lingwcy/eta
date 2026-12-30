// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { i18n } from "@/i18n";
import { ModelPicker } from "./model-picker";
import { resolveModelMarkId } from "./provider-mark";
import {
  isMonochromeProviderLogo,
  providerLogoUrl,
} from "../settings/authentication/provider-logo-assets";
import {
  ETA_HARNESS_CATEGORY_ID,
  modelPickerCategoryForProvider,
  modelPickerProviderName,
  modelPickerProviders,
  visiblePickerModels,
} from "./model-picker-options";
import type { InputModel } from "./types";

const models = [
  { id: "shared", name: "GPT Mini", provider: "openai", thinkingLevels: ["off", "high"] },
  { id: "shared", name: "GPT Mini", provider: "github-copilot", thinkingLevels: ["off", "high"] },
  { id: "haiku", name: "Claude Haiku", provider: "github-copilot", thinkingLevels: ["off"] },
  { id: "custom", name: "Local model", provider: "custom", thinkingLevels: ["off"] },
  {
    id: "gemini-4-neon-high",
    name: "Gemini Neon (High)",
    provider: "antigravity",
    thinkingLevels: ["off", "high"],
  },
  { id: "gpt-5.4", name: "GPT-5.4", provider: "codex", thinkingLevels: ["off", "high"] },
  {
    id: "anthropic/claude-sonnet-4-5",
    name: "claude-sonnet-4-5 (anthropic)",
    provider: "pi",
    thinkingLevels: ["off", "medium"],
  },
] satisfies InputModel[];

const providers = [
  { id: "openai", name: "OpenAI" },
  { id: "github-copilot", name: "GitHub Copilot" },
  { id: "anthropic", name: "Anthropic" },
];

test("consolidates Eta providers under Eta and separates detected native harnesses", () => {
  expect(modelPickerProviders(models, providers)).toEqual([
    { id: ETA_HARNESS_CATEGORY_ID, name: "Eta" },
    { id: "antigravity", name: "Antigravity" },
    { id: "codex", name: "Codex" },
    { id: "pi", name: "Pi" },
  ]);
  expect(modelPickerCategoryForProvider("openai")).toBe(ETA_HARNESS_CATEGORY_ID);
  expect(modelPickerCategoryForProvider("magpie")).toBe(ETA_HARNESS_CATEGORY_ID);
  expect(modelPickerCategoryForProvider("antigravity")).toBe("antigravity");

  expect(visiblePickerModels(models, providers, ETA_HARNESS_CATEGORY_ID, "")).toEqual(
    models.slice(0, 4),
  );
  expect(visiblePickerModels(models, providers, "antigravity", "")).toEqual([models[4]]);
  expect(visiblePickerModels(models, providers, "codex", "")).toEqual([models[5]]);
  expect(visiblePickerModels(models, providers, "pi", "")).toEqual([models[6]]);
  expect(visiblePickerModels(models, providers, null, "")).toEqual(models);
});

test("omits Eta category when only external harnesses are detected and hides undetected harnesses", () => {
  const onlyAgy: InputModel[] = [models[4]!];
  expect(modelPickerProviders(onlyAgy, [])).toEqual([{ id: "antigravity", name: "Antigravity" }]);

  const onlyBuiltins = models.slice(0, 4);
  expect(modelPickerProviders(onlyBuiltins, providers)).toEqual([
    { id: ETA_HARNESS_CATEGORY_ID, name: "Eta" },
  ]);
});

test("dynamic Magpie models live under Eta while keeping Magpie searchable and labeled", () => {
  const magpieModels: InputModel[] = [
    { id: "shared", name: "Shared", provider: "magpie", thinkingLevels: ["off"] },
    { id: "shared", name: "Shared", provider: "custom", thinkingLevels: ["off"] },
  ];
  expect(modelPickerProviders(magpieModels, [])).toEqual([
    { id: ETA_HARNESS_CATEGORY_ID, name: "Eta" },
  ]);
  expect(modelPickerProviderName("magpie", [])).toBe("Magpie");
  expect(modelPickerProviderName("magpie", [{ id: "magpie", name: "Custom name" }])).toBe(
    "Custom name",
  );
  expect(visiblePickerModels(magpieModels, [], ETA_HARNESS_CATEGORY_ID, "Magpie")).toEqual([
    magpieModels[0],
  ]);
});

test("custom third-party relay providers group under Eta, display their friendly name, and resolve model marks", () => {
  const relayModels: InputModel[] = [
    {
      id: "gpt-6.1-sol",
      name: "gpt-6.1-sol",
      provider: "acme-relay",
      thinkingLevels: ["off", "high"],
    },
    { id: "gpt-6-luna", name: "gpt-6-luna", provider: "acme-relay", thinkingLevels: ["off"] },
  ];
  const relayProviders = [{ id: "acme-relay", name: "Acme Relay" }];
  expect(modelPickerCategoryForProvider("acme-relay")).toBe(ETA_HARNESS_CATEGORY_ID);
  expect(modelPickerProviders(relayModels, relayProviders)).toEqual([
    { id: ETA_HARNESS_CATEGORY_ID, name: "Eta" },
  ]);
  expect(modelPickerProviderName("acme-relay", relayProviders)).toBe("Acme Relay");
  expect(visiblePickerModels(relayModels, relayProviders, ETA_HARNESS_CATEGORY_ID, "Acme")).toEqual(
    relayModels,
  );
  expect(resolveModelMarkId("acme-relay", "gpt-6.1-sol")).toBe("openai");
  expect(resolveModelMarkId("acme-relay", "gpt-6-luna")).toBe("openai");
});

test("search spans Eta and external harnesses and clearing restores the active category", () => {
  expect(visiblePickerModels(models, providers, "antigravity", "  gPt  ")).toEqual([
    models[0],
    models[1],
    models[5],
  ]);
  expect(visiblePickerModels(models, providers, "codex", "GitHub Copilot")).toEqual(
    models.slice(1, 3),
  );
  expect(visiblePickerModels(models, providers, ETA_HARNESS_CATEGORY_ID, "Antigravity")).toEqual([
    models[4],
  ]);
  expect(visiblePickerModels(models, providers, "antigravity", "   ")).toEqual([models[4]]);
  expect(visiblePickerModels(models, providers, null, "missing")).toEqual([]);
});

test("resolves official full-color brand marks for harnesses and models across all providers", () => {
  expect(providerLogoUrl("antigravity")).toBeTruthy();
  expect(providerLogoUrl("codex")).toBeTruthy();
  expect(providerLogoUrl("pi")).toBeTruthy();
  expect(isMonochromeProviderLogo("antigravity")).toBe(false);
  expect(isMonochromeProviderLogo("codex")).toBe(false);
  expect(isMonochromeProviderLogo("gemini")).toBe(false);
  expect(isMonochromeProviderLogo("claude")).toBe(false);
  expect(isMonochromeProviderLogo("deepseek")).toBe(false);
  expect(isMonochromeProviderLogo("pi")).toBe(true);
  expect(isMonochromeProviderLogo("openai")).toBe(true);

  expect(resolveModelMarkId("antigravity", "gemini-4-neon-high")).toBe("gemini");
  expect(resolveModelMarkId("antigravity", "claude-opus-5-5-high")).toBe("claude");
  expect(resolveModelMarkId("codex", "gpt-5.4")).toBe("openai");
  expect(resolveModelMarkId("pi", "astra/gpt-6-astra")).toBe("openai");
  expect(resolveModelMarkId("pi", "deepseek/deepseek-v4-pro")).toBe("deepseek");
  expect(resolveModelMarkId("pi", "google-ai-ultra/gemini-4-neon")).toBe("gemini");
  expect(resolveModelMarkId("pi", "minimax-cn/MiniMax-M4")).toBe("minimax");
  expect(resolveModelMarkId("pi", "opencode-go/qwen4-max")).toBe("qwen");
  expect(resolveModelMarkId("pi", "opencode-go/kimi-k3")).toBe("kimi");
  expect(resolveModelMarkId("pi", "opencode-go/glm-5.4")).toBe("zai");
  expect(resolveModelMarkId("pi", "opencode-go/grok-4.7")).toBe("xai");
  expect(resolveModelMarkId("pi", "opencode-go/hy4")).toBe("hunyuan");
  expect(resolveModelMarkId("pi", "lmstudio/minicpm5-2b")).toBe("lmstudio");
  expect(resolveModelMarkId("pi", "opencode-go/beam-contributor")).toBe("opencode-go");
  expect(resolveModelMarkId("opencode-go", "gemini-4-argon")).toBe("gemini");
  expect(resolveModelMarkId("opencode-go", "deepseek-v4-pro")).toBe("deepseek");
  expect(resolveModelMarkId("opencode-go", "glm-5.2")).toBe("zai");
  expect(resolveModelMarkId("opencode-go", "beam-free")).toBe("opencode-go");
  expect(resolveModelMarkId("openai", "gpt-4o")).toBe("openai");
});

test("ModelPicker popup switches between Eta and detected external harnesses", async () => {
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

  const onChange = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        createElement(ModelPicker, {
          model: models[0],
          models,
          providers,
          disabled: false,
          onChange,
        }),
      );
    });

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          `[aria-label="${i18n.t("chat:modelPicker.chooseAModelAndThinkingLevel")}"]`,
        )!
        .click();
    });

    // Rail contains All models + Eta + Antigravity + Codex + Pi (not OpenAI / GitHub Copilot).
    const navButtons = [
      ...document.querySelectorAll<HTMLButtonElement>("nav[aria-label] button[aria-label]"),
    ].map((btn) => btn.getAttribute("aria-label"));
    expect(navButtons).toEqual(["All models", "Eta", "Antigravity", "Codex", "Pi"]);

    // Inside Eta, rows still retain their original provider label (e.g. OpenAI, GitHub Copilot).
    expect(document.body.textContent).toContain("OpenAI");
    expect(document.body.textContent).toContain("GitHub Copilot");
    expect(document.body.textContent).not.toContain("Gemini Neon (High)");

    // Switching to Antigravity filters exclusively to Antigravity models and allows selection.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('nav button[aria-label="Antigravity"]')!.click();
    });
    expect(document.body.textContent).toContain("Gemini Neon (High)");
    expect(document.body.textContent).not.toContain("Claude Haiku");

    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[aria-pressed][title="antigravity/gemini-4-neon-high"]')!
        .click();
    });
    expect(onChange).toHaveBeenCalledWith(models[4], "off");
  } finally {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
    vi.unstubAllGlobals();
    await i18n.changeLanguage("zh-CN");
  }
});

test("ModelPicker shows View Usage panel for quota-enabled external harnesses", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const subscriptionQuota = vi.fn(async () => ({
    providerId: "antigravity",
    connectionId: "harness:antigravity",
    status: "ready" as const,
    readAt: Date.now(),
    windows: [
      {
        id: "gemini-weekly",
        group: "Gemini Models",
        name: "Weekly limit",
        usedPercent: 9,
        windowMinutes: 10080,
      },
      {
        id: "3p-weekly",
        group: "Claude and GPT models",
        name: "Weekly limit",
        usedPercent: 32,
        windowMinutes: 10080,
      },
    ],
  }));
  vi.stubGlobal("eta", { subscriptionQuota });
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  await i18n.changeLanguage("en");

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        createElement(ModelPicker, {
          model: models[4],
          models,
          providers,
          quotaConnections: [{ providerId: "antigravity", connectionId: "harness:antigravity" }],
          disabled: false,
          onChange: vi.fn(),
        }),
      );
    });

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          `[aria-label="${i18n.t("chat:modelPicker.chooseAModelAndThinkingLevel")}"]`,
        )!
        .click();
    });

    // Antigravity tab exposes the "View Usage" row.
    const viewUsageBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("View Usage"),
    )!;
    expect(viewUsageBtn).toBeTruthy();

    await act(async () => viewUsageBtn.click());
    expect(subscriptionQuota).toHaveBeenCalledWith("antigravity", "harness:antigravity", false);
    expect(document.body.textContent).toContain("Gemini Models");
    expect(document.body.textContent).toContain("91% remaining");
    expect(document.body.textContent).toContain("Claude and GPT models");
    expect(document.body.textContent).toContain("68% remaining");

    // Clicking Back returns to the Antigravity model list.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Back to models"]')!.click();
    });
    expect(document.body.textContent).toContain("Gemini Neon (High)");
  } finally {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
    vi.unstubAllGlobals();
    await i18n.changeLanguage("zh-CN");
  }
});
