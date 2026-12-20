import { Bot } from "lucide-react";
import { ETA_GLYPH_PATH } from "../chat/eta-welcome-logo";
import {
  isMonochromeProviderLogo,
  providerLogoUrl,
} from "../settings/authentication/provider-logo-assets";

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
 * Resolve the original brand logo ID for a model row or trigger button.
 * Recognizes the underlying model family (Claude, Gemini, OpenAI, DeepSeek, GLM, etc.)
 * across both Eta's multi-model providers and external local harnesses.
 */
export function resolveModelMarkId(providerId: string, modelId?: string): string {
  if (!modelId) return providerId;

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

/** Preserve full-color brand icons verbatim; only single-color black SVGs invert in dark mode. */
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
  const monochrome = isMonochromeProviderLogo(resolvedId);
  return src ? (
    <img
      src={src}
      alt=""
      className={monochrome ? "size-full object-contain dark:invert" : "size-full object-contain"}
      draggable={false}
    />
  ) : (
    <Bot className="size-full" aria-hidden="true" />
  );
}
