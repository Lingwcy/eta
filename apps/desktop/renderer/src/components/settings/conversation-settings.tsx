import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { DesktopSettings } from "../../../../src/shared/settings.ts";
import { Switch } from "@/components/ui/switch";
import { ModelPicker } from "../input/model-picker";
import { SettingsSection, SettingsRow } from "./settings-section";

export function ConversationSettings({
  library,
  busy,
  onTitleModelChange,
  onDesktopNotificationsChange,
  onDesktopNotificationSoundChange,
  onConfirmQuitWhileRunningChange,
}: {
  library: DesktopLibrary;
  busy: boolean;
  onTitleModelChange: (model: DesktopSettings["titleModel"]) => void;
  onDesktopNotificationsChange: (enabled: boolean) => void;
  onDesktopNotificationSoundChange: (enabled: boolean) => void;
  onConfirmQuitWhileRunningChange: (enabled: boolean) => void;
}) {
  useTranslation();
  const selected = library.settings.titleModel;
  const model = library.models.find(
    (model) => model.provider === selected?.provider && model.id === selected.modelId,
  );
  const notificationsEnabled = library.settings.desktopNotifications !== false;
  const notificationSoundEnabled = library.settings.desktopNotificationSound !== false;
  const confirmQuitWhileRunning = library.settings.confirmQuitWhileRunning !== false;
  return (
    <>
      <SettingsSection title={t("settings:conversationSettings.chatTitles")}>
        <SettingsRow
          title={t("settings:conversationSettings.titleGenerationModel")}
          description={t("settings:conversationSettings.generateATitleAfterTheFirstMessage")}
        >
          <div className="max-w-64">
            <ModelPicker
              model={model}
              models={library.models}
              providers={library.providers}
              showThinking={false}
              side="bottom"
              placeholder={
                selected
                  ? t("settings:conversationSettings.unavailable", {
                      provider: selected.provider,
                      modelId: selected.modelId,
                    })
                  : undefined
              }
              defaultOption={{
                label: t("settings:conversationSettings.useTheChatModel"),
                selected: !selected,
                onSelect: () => onTitleModelChange(null),
              }}
              disabled={busy}
              onChange={(model) =>
                onTitleModelChange({ provider: model.provider, modelId: model.id })
              }
            />
          </div>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("settings:conversationSettings.notifications")}>
        <SettingsRow
          title={t("settings:conversationSettings.desktopNotifications")}
          description={t("settings:conversationSettings.desktopNotificationsDescription")}
        >
          <Switch
            checked={notificationsEnabled}
            disabled={busy}
            aria-label={t("settings:conversationSettings.desktopNotifications")}
            onCheckedChange={onDesktopNotificationsChange}
          />
        </SettingsRow>
        {notificationsEnabled && (
          <SettingsRow
            title={t("settings:conversationSettings.notificationSound")}
            description={t("settings:conversationSettings.notificationSoundDescription")}
          >
            <Switch
              checked={notificationSoundEnabled}
              disabled={busy}
              aria-label={t("settings:conversationSettings.notificationSound")}
              onCheckedChange={onDesktopNotificationSoundChange}
            />
          </SettingsRow>
        )}
      </SettingsSection>
      <SettingsSection title={t("settings:conversationSettings.quitSafeguard")}>
        <SettingsRow
          title={t("settings:conversationSettings.confirmQuitWhileRunning")}
          description={t("settings:conversationSettings.confirmQuitWhileRunningDescription")}
        >
          <Switch
            checked={confirmQuitWhileRunning}
            disabled={busy}
            aria-label={t("settings:conversationSettings.confirmQuitWhileRunning")}
            onCheckedChange={onConfirmQuitWhileRunningChange}
          />
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
