/** Shared by persisted preferences and the renderer's thinking indicators. */
export const agentThinkingVariants = ["wave", "spin", "stars", "infinity"] as const;
export type AgentThinkingVariant = (typeof agentThinkingVariants)[number];

/** `auto` follows the calendar; a fixed season stays all year. */
export const seasonalThemes = ["auto", "spring", "summer", "autumn", "winter", "off"] as const;
export type SeasonalTheme = (typeof seasonalThemes)[number];
export type Season = Exclude<SeasonalTheme, "auto" | "off">;

/** Persist the preference, never the system's currently resolved appearance. */
export const themePreferences = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof themePreferences)[number];
export type ResolvedTheme = Exclude<ThemePreference, "system">;
export type AppearanceSnapshot = {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  revision: number;
};

export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  return preference === "system" ? (systemDark ? "dark" : "light") : preference;
}

export const windowThemeColors = {
  light: { background: "#eeeef0", foreground: "#26282c" },
  dark: { background: "#131416", foreground: "#eceef1" },
} as const;
