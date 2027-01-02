import { renderMessage } from "@/i18n/messages";
import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useState } from "react";
import type { BotState } from "../../../../src/shared/bot.ts";
import { SettingsRow, SettingsSection } from "./settings-section";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToastNotice } from "@/components/ui/toast";

type BotAction = "connect" | "reconnect" | "disconnect" | "import" | "remove";

export function BotSettings({ bot, refresh }: { bot?: BotState; refresh: () => Promise<void> }) {
  useTranslation();
  const [url, setUrl] = useState(bot?.url ?? "");
  const [token, setToken] = useState("");
  const [pending, setPending] = useState<BotAction | null>(null);
  const [result, setResult] = useState<Message>();
  const [error, setError] = useState<Message>();
  const busy = pending !== null;
  const act = async (kind: BotAction, action: () => Promise<unknown>) => {
    setPending(kind);
    setError(undefined);
    setResult(undefined);
    try {
      await action();
      setToken("");
      await refresh();
    } catch (error) {
      setError(describeError(error, localizedMessage("settings:botSettings.botConnectionFailed")));
    } finally {
      setPending(null);
    }
  };
  return (
    <>
      <ToastNotice
        message={error}
        title={localizedMessage("settings:botSettings.theBotActionCouldNotBeCompleted")}
      />
      <ToastNotice
        message={result}
        type="success"
        title={localizedMessage("settings:botSettings.botConfigurationUpdated")}
      />
      <SettingsSection title={t("settings:botSettings.botConnection")}>
        <form
          className="divide-y divide-contrast/[0.06]"
          onSubmit={(event) => {
            event.preventDefault();
            void act("connect", () =>
              window.eta.connectBot({ url: url.trim(), token: token.trim() }),
            );
          }}
        >
          <SettingsRow
            title={t("settings:botSettings.serverAddress")}
            description={t("settings:botSettings.enterYourDeployedEtaBotAddressOnce")}
          >
            <div className="w-60">
              <Input
                variant="compact"
                aria-label={t("settings:botSettings.botServerAddress")}
                placeholder="https://bot.example.com"
                value={url}
                onValueChange={setUrl}
                disabled={busy}
              />
            </div>
          </SettingsRow>
          <SettingsRow
            title={t("settings:botSettings.accessToken")}
            description={t("settings:botSettings.useTheAdministratorTokenConfiguredWhenDeploying")}
          >
            <div className="w-60">
              <Input
                variant="compact"
                type="password"
                autoComplete="off"
                aria-label={t("settings:botSettings.botAccessToken")}
                placeholder={
                  bot?.url
                    ? t("settings:botSettings.enterATokenToChangeTheConnection")
                    : t("settings:botSettings.administratorToken")
                }
                value={token}
                onValueChange={setToken}
                disabled={busy}
              />
            </div>
          </SettingsRow>
          <SettingsRow
            title={t("settings:botSettings.connectionStatus")}
            description={
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={
                    bot?.status === "connected"
                      ? "size-1.5 shrink-0 rounded-full bg-success-text-500"
                      : "size-1.5 shrink-0 rounded-full bg-contrast/25"
                  }
                />
                <span>
                  {bot?.status === "connected"
                    ? t("settings:botSettings.connectedCloudProjects", {
                        count: bot.library?.projects.length ?? 0,
                      })
                    : (renderMessage(bot?.localization ?? bot?.message) ??
                      t("settings:botSettings.disconnected"))}
                </span>
              </span>
            }
          >
            {bot?.url && (
              <>
                <Button
                  variant="ghost-muted"
                  size="compact"
                  disabled={busy}
                  onClick={() => void act("reconnect", () => window.eta.reconnectBot())}
                >
                  {pending === "reconnect" && <Spinner size="xs" />}
                  {t("settings:botSettings.reconnect")}
                </Button>
                <Button
                  variant="ghost-destructive"
                  size="compact"
                  disabled={busy}
                  onClick={() => void act("disconnect", () => window.eta.disconnectBot())}
                >
                  {pending === "disconnect" && <Spinner size="xs" />}
                  {t("settings:botSettings.disconnect")}
                </Button>
              </>
            )}
            <Button size="compact" type="submit" disabled={busy || !url.trim() || !token.trim()}>
              {pending === "connect" && <Spinner size="xs" />}
              {pending === "connect"
                ? t("settings:botSettings.processing")
                : t("settings:botSettings.saveAndConnect")}
            </Button>
          </SettingsRow>
        </form>
      </SettingsSection>
      <SettingsSection title={t("settings:botSettings.botConfiguration")}>
        <SettingsRow
          title={t("settings:botSettings.modelCredentials")}
          description={t("settings:botSettings.copyApiKeysAndOauthCredentialsSaved")}
        >
          <Button
            size="compact"
            disabled={busy || bot?.status !== "connected"}
            onClick={() =>
              void act("import", async () => {
                const value = await window.eta.importBotCredentials();
                setResult(
                  localizedMessage("settings:botSettings.importedCredentialsForProviders", {
                    count: value.imported,
                  }),
                );
              })
            }
          >
            {pending === "import" && <Spinner size="xs" />}
            {pending === "import"
              ? t("settings:botSettings.processing")
              : t("settings:botSettings.importClientCredentials")}
          </Button>
        </SettingsRow>
        {bot?.library?.credentials?.map((credential) => (
          <SettingsRow
            key={credential.providerId}
            title={credential.providerId}
            description={credential.type === "oauth" ? "OAuth" : "API Key"}
          >
            <Button
              variant="ghost-muted"
              size="compact"
              disabled={busy || bot?.status !== "connected"}
              onClick={() =>
                void act("remove", () => window.eta.removeBotCredential(credential.providerId))
              }
            >
              {t("settings:botSettings.remove")}
            </Button>
          </SettingsRow>
        ))}
      </SettingsSection>
    </>
  );
}
