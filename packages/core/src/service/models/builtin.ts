import type { CreateModelsOptions, MutableModels } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";

/** Builds Eta's built-in model catalog directly from the installed `@earendil-works/pi-ai` package. */
export function createBuiltinModels(options?: CreateModelsOptions): MutableModels {
  return builtinModels(options);
}
