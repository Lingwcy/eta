import { Bot } from "lucide-react";
import { ETA_GLYPH_PATH } from "../chat/eta-welcome-logo";
import { providerLogoUrl } from "../settings/authentication/provider-logo-assets";

/** The picker is already monochrome; only these marks invert, not account artwork. */
export function ProviderMark({ id }: { id: string }) {
  if (id === "eta") {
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
  if (id === "antigravity") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className="size-full"
      >
        <path d="M5 19L12 5L19 19" />
        <path d="M8.5 14.5Q12 11.5 15.5 14.5" />
      </svg>
    );
  }
  if (id === "pi") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className="size-full"
      >
        <path d="M4 7H20" />
        <path d="M9 7V18" />
        <path d="M15 7V16C15 17.5 16 18.5 17.5 18.5" />
      </svg>
    );
  }
  const src = providerLogoUrl(id === "codex" ? "openai" : id);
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
