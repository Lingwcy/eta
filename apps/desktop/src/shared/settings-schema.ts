import { Schema } from "effect";
import { RuntimeSettingsSchema } from "@eta/core/shared/runtime-settings";
import { SshBindingSchema } from "@eta/core/shared/ssh";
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
  sshMultiplex: Schema.optionalKey(Schema.Boolean),
  sshIncludeKnownHosts: Schema.optionalKey(Schema.Boolean),
  sshExtraConfigPaths: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  sshSavedHosts: Schema.optionalKey(Schema.Array(SshBindingSchema)),
});
