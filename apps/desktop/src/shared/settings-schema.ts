import { Schema } from "effect";
import { RuntimeSettingsSchema } from "@eta/core/shared/runtime-settings";
import { agentThinkingVariants, seasonalThemes, themePreferences } from "../appearance.ts";
import { localeValues } from "./i18n/locales.ts";

export const LocaleSchema = Schema.Literals(localeValues);

export const SettingsSchema = Schema.Struct({
  ...RuntimeSettingsSchema.fields,
  locale: Schema.optionalKey(LocaleSchema),
  theme: Schema.optionalKey(Schema.Literals(themePreferences)),
  agentThinkingVariant: Schema.optionalKey(Schema.Literals(agentThinkingVariants)),
  seasonalTheme: Schema.optionalKey(Schema.Literals(seasonalThemes)),
  activeThreadId: Schema.optionalKey(Schema.NonEmptyString),
  backgroundOnClose: Schema.optionalKey(Schema.Boolean),
  autoCheckUpdates: Schema.optionalKey(Schema.Boolean),
  desktopNotifications: Schema.optionalKey(Schema.Boolean),
  desktopNotificationSound: Schema.optionalKey(Schema.Boolean),
  confirmQuitWhileRunning: Schema.optionalKey(Schema.Boolean),
  sshConfigPath: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
});
