import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it } from "vite-plus/test";
import { isMonochromeProviderLogo, providerLogoUrl } from "./provider-logo-assets";

describe("provider logo assets", () => {
  it("bundles a local logo for every account and API key provider in pi-ai", () => {
    const providers = builtinModels()
      .getProviders()
      .filter(
        (provider) =>
          provider.auth.oauth !== undefined || provider.auth.apiKey?.login !== undefined,
      );
    expect(providers.length).toBeGreaterThan(0);
    for (const provider of providers) {
      expect(providerLogoUrl(provider.id), `${provider.name} has no bundled logo`).toMatch(
        /^(?:data:image\/(?:svg\+xml|png)[;,]|\/.*\/assets\/providers\/.+\.(svg|png)$)/,
      );
    }
  });

  it("bundles the Magpie gateway mark for the shared model picker", () => {
    expect(providerLogoUrl("magpie")).toMatch(
      /^(?:data:image\/svg\+xml[;,]|\/.*\/assets\/providers\/magpie\.svg$)/,
    );
  });

  it("bundles a local logo for every compute provider", () => {
    for (const id of ["colab", "autodl", "runpod", "vast"]) {
      expect(providerLogoUrl(id), `${id} has no bundled logo`).toMatch(
        /^(?:data:image\/(?:svg\+xml|png)[;,]|\/.*\/assets\/providers\/.+\.(svg|png)$)/,
      );
    }
  });

  it("bundles a local logo for every web search provider", () => {
    for (const id of [
      "exa",
      "tavily",
      "brave",
      "searxng",
      "codex",
      "deepseek",
      "google",
      "openai",
    ]) {
      expect(providerLogoUrl(id), `${id} has no bundled logo`).toMatch(
        /^(?:data:image\/(?:svg\+xml|png)[;,]|\/.*\/assets\/providers\/.+\.(svg|png)$)/,
      );
    }
  });

  it("lets an unknown provider use the avatar fallback", () => {
    expect(providerLogoUrl("custom-provider")).toBeUndefined();
  });

  it("treats Object.prototype keys like constructor, toString, and __proto__ as missing own keys", () => {
    for (const id of ["constructor", "toString", "__proto__"]) {
      expect(providerLogoUrl(id)).toBeUndefined();
      expect(isMonochromeProviderLogo(id)).toBe(false);
    }
  });
});
