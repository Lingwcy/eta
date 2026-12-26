import type { WebSearchProviderId } from "../../../shared/web-search.ts";
import { braveAdapter } from "./brave.ts";
import { exaAdapter } from "./exa.ts";
import {
  codexNativeAdapter,
  deepseekNativeAdapter,
  geminiNativeAdapter,
  openaiNativeAdapter,
} from "./native.ts";
import { searxngAdapter } from "./searxng.ts";
import { tavilyAdapter } from "./tavily.ts";
import type { WebSearchAdapter } from "./types.ts";

export const builtinWebSearchAdapters: readonly WebSearchAdapter[] = [
  tavilyAdapter,
  exaAdapter,
  braveAdapter,
  searxngAdapter,
  codexNativeAdapter,
  deepseekNativeAdapter,
  geminiNativeAdapter,
  openaiNativeAdapter,
];

export function webSearchAdapterMap(
  adapters: readonly WebSearchAdapter[] = builtinWebSearchAdapters,
): ReadonlyMap<WebSearchProviderId, WebSearchAdapter> {
  return new Map(adapters.map((adapter) => [adapter.id, adapter]));
}
