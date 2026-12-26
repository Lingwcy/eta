import { VisualMode } from "./visual-mode";
import type { SeasonalTheme, ThemePreference } from "../../../../src/appearance.ts";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { AgentThinking } from "@/components/agent-thinking";
import type { AgentThinkingVariant } from "../../../../src/appearance.ts";
import { Select } from "@/components/ui/select";
import { SettingsRow, SettingsSection } from "./settings-section";
import { locales, defaultLocale, type AppLocale } from "../../../../src/shared/i18n/locales.ts";

const variants = () =>
  [
    { value: "wave", label: t("settings:appearanceSettings.dotWave") },
    { value: "spin", label: t("settings:appearanceSettings.dotSpin") },
    { value: "stars", label: t("settings:appearanceSettings.twinklingStars") },
    { value: "infinity", label: t("settings:appearanceSettings.infinityLoop") },
  ] satisfies { value: AgentThinkingVariant; label: string }[];

const seasons = () =>
  [
    { value: "auto", label: t("settings:appearance.season.auto") },
    { value: "spring", label: t("settings:appearance.season.spring") },
    { value: "summer", label: t("settings:appearance.season.summer") },
    { value: "autumn", label: t("settings:appearance.season.autumn") },
    { value: "winter", label: t("settings:appearance.season.winter") },
    { value: "off", label: t("settings:appearance.season.off") },
  ] satisfies { value: SeasonalTheme; label: string }[];

export function AppearanceSettings({
  variant,
  active,
  busy,
  onVariantChange,
  locale = defaultLocale,
  onLocaleChange,
  theme = "system",
  onThemeChange,
  seasonalTheme = "auto",
  onSeasonalThemeChange,
}: {
  variant: AgentThinkingVariant;
  active: boolean;
  busy: boolean;
  onVariantChange: (variant: AgentThinkingVariant) => void;
  theme?: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  seasonalTheme?: SeasonalTheme;
  onSeasonalThemeChange: (theme: SeasonalTheme) => void;
  locale?: AppLocale;
  onLocaleChange: (locale: AppLocale) => void;
}) {
  useTranslation();
  return (
    <>
      <SettingsSection title={t("settings:appearance.languageSection")}>
        <SettingsRow title={t("settings:appearance.visualMode")}>
          <VisualMode value={theme} disabled={busy} onValueChange={onThemeChange} />
        </SettingsRow>
        <SettingsRow
          title={t("settings:appearance.seasonalTheme")}
          description={t("settings:appearance.seasonalThemeDescription")}
        >
          <Select
            value={seasonalTheme}
            options={seasons()}
            label={t("settings:appearance.seasonalTheme")}
            panelTitle={t("settings:appearance.seasonalTheme")}
            size="compact"
            variant="menu"
            disabled={busy}
            onValueChange={onSeasonalThemeChange}
          />
        </SettingsRow>
        <SettingsRow title="语言 / Language">
          <Select
            value={locale}
            options={locales}
            label="语言 / Language"
            panelTitle="语言 / Language"
            size="compact"
            variant="menu"
            disabled={busy}
            onValueChange={onLocaleChange}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("settings:appearanceSettings.thinkingAndResponses")}>
        <SettingsRow
          title={t("settings:appearanceSettings.animationStyle")}
          description={t("settings:appearanceSettings.usedWhileThinkingAndWaitingForResponses")}
        >
          <Select
            value={variant}
            options={variants()}
            label={t("settings:appearanceSettings.thinkingAnimationStyle")}
            panelTitle={t("settings:appearanceSettings.animationStyle")}
            size="compact"
            variant="menu"
            disabled={busy}
            onValueChange={onVariantChange}
          />
        </SettingsRow>
        <div
          className="flex items-center gap-5 py-3"
          aria-label={t("settings:appearanceSettings.animationPreview")}
        >
          <span className="text-xs text-muted">{t("settings:appearanceSettings.preview")}</span>
          <AgentThinking
            key={variant}
            variant={variant}
            label={t("settings:appearanceSettings.thinking")}
            active={active}
          />
        </div>
      </SettingsSection>
    </>
  );
}
