import { Blocks } from "lucide-react";

interface Props {
  icon?: string;
  size: "sm" | "lg";
}

/** Restrained monochrome plugin emblem matching Eta's native desktop aesthetic. */
export function PluginIcon({ icon, size }: Props) {
  const box =
    size === "lg"
      ? "size-16 rounded-xl border border-border-soft bg-surface-subtle text-heading shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
      : "size-7 rounded-md border border-border-soft bg-surface-subtle text-strong";

  if (icon === "molecule") {
    const svgSize = size === "lg" ? 30 : 15;
    return (
      <div aria-hidden="true" className={`${box} flex shrink-0 items-center justify-center`}>
        <svg
          width={svgSize}
          height={svgSize}
          viewBox="0 0 32 32"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          {/* Minimalist skeletal aromatic ring + substituent bonds */}
          <polygon
            points="16,6.5 24.2,11.25 24.2,20.75 16,25.5 7.8,20.75 7.8,11.25"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <circle
            cx="16"
            cy="16"
            r="4.2"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeOpacity="0.45"
          />
          <line
            x1="16"
            y1="6.5"
            x2="16"
            y2="2.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <line
            x1="24.2"
            y1="20.75"
            x2="28"
            y2="23"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <line
            x1="7.8"
            y1="20.75"
            x2="4"
            y2="23"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </div>
    );
  }

  return (
    <div aria-hidden="true" className={`${box} flex shrink-0 items-center justify-center`}>
      <Blocks size={size === "lg" ? 26 : 14} strokeWidth={1.6} />
    </div>
  );
}
