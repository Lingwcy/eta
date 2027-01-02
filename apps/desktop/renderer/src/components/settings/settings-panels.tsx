import { MobileSettings } from "./mobile-settings";
import { BotSettings } from "./bot-settings";
import type { ReactNode } from "react";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import {
  defaultDesktopSandboxMode,
  type DesktopSettings,
} from "../../../../src/shared/settings.ts";
import type { ModelSelection } from "@/desktop/selectors";
import type { SettingsCategory } from "./settings-categories";
import { AppearanceSettings } from "./appearance-settings";
import { SubagentSettings } from "./subagent-settings";
import { ConversationSettings } from "./conversation-settings";
import { PermissionSettings } from "./permission-settings";
import { ToolSettings } from "./tool-settings";
import { SkillSettings } from "./skill-settings";
import { StorageSettings } from "./storage-settings";
import { AboutSettings } from "./about-settings";
import { AuthenticationSettings } from "./authentication/authentication-settings";
import { defaultAgentMode } from "@eta/core/shared/runtime-settings";

export interface SettingsPanelProps {
  library: DesktopLibrary;
  mainModel?: ModelSelection;
  active: boolean;
  busy: boolean;
  updateSettings: (patch: Partial<DesktopSettings>) => Promise<void>;
  act: (action: () => Promise<void>) => Promise<void>;
  reconnect: () => void;
  refreshAuthentication: () => Promise<void>;
}

function update(props: SettingsPanelProps, patch: Partial<DesktopSettings>) {
  // Settings failures use the shared notification viewport.
  void props.updateSettings(patch).catch(() => {});
}

const authentication = (props: SettingsPanelProps, method: "oauth" | "api_key") => (
  <AuthenticationSettings
    library={props.library}
    method={method}
    busy={props.busy}
    act={props.act}
    reconnect={props.reconnect}
    refresh={props.refreshAuthentication}
  />
);

export const settingsPanels = {
  mobile: (props) => <MobileSettings active={props.active} />,
  bot: (props) => <BotSettings bot={props.library.bot} refresh={props.refreshAuthentication} />,
  accounts: (props) => authentication(props, "oauth"),
  "api-keys": (props) => authentication(props, "api_key"),
  appearance: (props) => (
    <AppearanceSettings
      variant={props.library.settings.agentThinkingVariant ?? "wave"}
      active={props.active}
      busy={props.busy}
      onVariantChange={(agentThinkingVariant) => update(props, { agentThinkingVariant })}
      seasonalTheme={props.library.settings.seasonalTheme}
      onSeasonalThemeChange={(seasonalTheme) => update(props, { seasonalTheme })}
      theme={props.library.settings.theme}
      onThemeChange={(theme) => update(props, { theme })}
      locale={props.library.settings.locale}
      onLocaleChange={(locale) => update(props, { locale })}
    />
  ),
  subagents: (props) => (
    <SubagentSettings
      library={props.library}
      mainModel={props.mainModel}
      busy={props.busy}
      onChange={(subagents) => props.updateSettings({ subagents })}
    />
  ),
  conversations: (props) => (
    <ConversationSettings
      library={props.library}
      busy={props.busy}
      onTitleModelChange={(titleModel) => update(props, { titleModel })}
      onDesktopNotificationsChange={(desktopNotifications) =>
        update(props, { desktopNotifications })
      }
      onDesktopNotificationSoundChange={(desktopNotificationSound) =>
        update(props, { desktopNotificationSound })
      }
      onConfirmQuitWhileRunningChange={(confirmQuitWhileRunning) =>
        update(props, { confirmQuitWhileRunning })
      }
    />
  ),
  permissions: (props) => (
    <PermissionSettings
      agentMode={props.library.settings.agentMode ?? defaultAgentMode}
      onAgentModeChange={(agentMode) => update(props, { agentMode })}
      onComputerUseChange={(computerUse) =>
        update(props, computerUse ? { computerUse, blockImages: false } : { computerUse })
      }
      library={props.library}
      active={props.active}
      reviewer={props.library.settings.approvalReviewer}
      onReviewerChange={(approvalReviewer) => update(props, { approvalReviewer })}
      blockImages={Boolean(props.library.settings.blockImages)}
      sandboxMode={props.library.settings.defaultSandboxMode ?? defaultDesktopSandboxMode}
      onSandboxChange={(defaultSandboxMode) => update(props, { defaultSandboxMode })}
      busy={props.busy}
      onAllowImagesChange={(allowed) => update(props, { blockImages: !allowed })}
    />
  ),
  tools: (props) => (
    <ToolSettings
      disabledTools={props.library.settings.disabledTools ?? []}
      webSearch={props.library.settings.webSearch}
      models={props.library.models}
      active={props.active}
      busy={props.busy}
      onChange={(disabledTools) => update(props, { disabledTools })}
      onWebSearchChange={(webSearch) => update(props, { webSearch })}
    />
  ),
  skills: (props) => (
    <SkillSettings
      library={props.library}
      busy={props.busy}
      active={props.active}
      onChange={(patch) => props.updateSettings(patch).catch(() => {})}
    />
  ),
  storage: (props) => <StorageSettings active={props.active} />,
  about: (props) => (
    <AboutSettings
      autoCheck={props.library.settings.autoCheckUpdates !== false}
      backgroundOnClose={props.library.settings.backgroundOnClose === true}
      onBackgroundChange={(backgroundOnClose) => update(props, { backgroundOnClose })}
      busy={props.busy}
      onAutoCheckChange={(autoCheckUpdates) => update(props, { autoCheckUpdates })}
    />
  ),
} satisfies Record<SettingsCategory, (props: SettingsPanelProps) => ReactNode>;
