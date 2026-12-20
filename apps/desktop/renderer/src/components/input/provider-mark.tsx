import { Bot } from "lucide-react";
import { isExternalHarnessProvider } from "@eta/harness/types";
import { ETA_GLYPH_PATH } from "../chat/eta-welcome-logo";
import { providerLogoUrl } from "../settings/authentication/provider-logo-assets";

const MODEL_FAMILY_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/claude/, "claude"],
  [/gemini/, "gemini"],
  [/(?:^|[-_/])(gpt|o[134](?:$|[-_.])|chatgpt|codex)/, "openai"],
  [/deepseek/, "deepseek"],
  [/grok/, "xai"],
  [/qwen/, "qwen"],
  [/minimax/, "minimax"],
  [/kimi|moonshot/, "kimi"],
  [/(?:^|[-_/])(glm|chatglm)/, "zai"],
  [/mistral|ministral|codestral|devstral|pixtral|magistral/, "mistral"],
  [/llama/, "meta"],
  [/mimo/, "xiaomi"],
  [/(?:^|[-_/])(hy\d|hunyuan)/, "hunyuan"],
  [/longcat/, "longcat"],
  [/(?:^|[-_/])(step-\d|stepfun)/, "stepfun"],
];

/**
 * Resolve the brand logo ID for a model row or trigger button.
 * Multi-model external harnesses (Antigravity, Codex, Pi) display each model's
 * own brand mark (Claude, Gemini, OpenAI, DeepSeek, etc.) when recognized.
 */
export function resolveModelMarkId(providerId: string, modelId?: string): string {
  if (!modelId || !isExternalHarnessProvider(providerId)) return providerId;

  const normalized = modelId.trim().toLowerCase();
  const slashIndex = normalized.indexOf("/");
  const upstreamProvider = slashIndex > 0 ? normalized.slice(0, slashIndex) : undefined;
  const modelName = slashIndex > 0 ? normalized.slice(slashIndex + 1) : normalized;

  for (const [pattern, markId] of MODEL_FAMILY_PATTERNS) {
    if (pattern.test(modelName)) return markId;
  }

  if (upstreamProvider) {
    if (providerLogoUrl(upstreamProvider)) return upstreamProvider;
    if (upstreamProvider.startsWith("google")) return "google";
    if (upstreamProvider.startsWith("anthropic")) return "anthropic";
    if (upstreamProvider.startsWith("openai")) return "openai";
  }

  return providerId;
}

/** The picker is already monochrome; only these marks invert, not account artwork. */
export function ProviderMark({ id, modelId }: { id: string; modelId?: string }) {
  const resolvedId = resolveModelMarkId(id, modelId);
  if (resolvedId === "eta") {
    return (
      <svg
        viewBox="312 218 400 592"
        fill="currentColor"
        aria-hidden="true"
        focusable="false"
        className="size-full"
      >
        <path d={ETA_GLYPH_PATH} />
      </svg>
    );
  }
  const src = providerLogoUrl(resolvedId);
  return src ? (
    <img
      src={src}
      alt=""
      className="size-full object-contain grayscale dark:invert"
      draggable={false}
    />
  ) : (
    <Bot className="size-full" aria-hidden="true" />
  );
}
