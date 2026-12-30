import type { CreateModelsOptions, MutableModels } from "@earendil-works/pi-ai";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";

/**
 * Registers statically bundled OAuth flows on the same `@earendil-works/pi-ai`
 * instance used by `createBuiltinModels`, avoiding split peer-dependency instances
 * in bundled Desktop/Bot builds.
 */
export function registerBundledOAuthFlows(): void {
  registerBunOAuthFlows();
}

/** Builds Eta's built-in model catalog directly from the installed `@earendil-works/pi-ai` package. */
export function createBuiltinModels(options?: CreateModelsOptions): MutableModels {
  registerBunOAuthFlows();
  return builtinModels(options);
}
