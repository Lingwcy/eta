import { Globe } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  isMonochromeProviderLogo,
  providerLogoUrl,
} from "@/components/settings/authentication/provider-logo-assets";

function logoLookupId(providerId: string): string {
  // Show the dedicated Codex brand mark for Codex search while keeping OpenAI for API-key OpenAI.
  return providerId === "openai-codex" ? "codex" : providerId;
}

export function WebSearchProviderIcon({
  provider,
  size = 13,
}: {
  provider: string;
  size?: number;
}) {
  const lookupId = logoLookupId(provider);
  const src = providerLogoUrl(lookupId);
  if (!src) {
    return <Globe size={size} className="shrink-0 text-subtle" aria-hidden="true" />;
  }
  const monochrome = isMonochromeProviderLogo(lookupId);
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      aria-hidden="true"
      draggable={false}
      style={{ width: size, height: size }}
      className={cn("shrink-0 rounded-[2px] object-contain", monochrome && "dark:invert")}
    />
  );
}
