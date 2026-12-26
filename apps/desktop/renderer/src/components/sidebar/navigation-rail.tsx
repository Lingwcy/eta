import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Blocks, Clock, Cpu, MessagesSquare, Settings, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { NavigationQuota } from "./navigation-quota";
import { warmComputeSnapshot, warmPluginsSnapshot } from "../tabs/panel-snapshots";
import type { ConversationTab } from "@/agent/desktop-tabs";
import type { DesktopLibraryController } from "@/agent/use-desktop-library";
import { useUpdateState } from "@/agent/use-update-state";

interface Props {
  conversation?: ConversationTab;
  model?: DesktopLibraryController["mainModel"];
  library?: DesktopLibraryController["library"];
  schedulesActive?: boolean;
  onSchedules?: () => void;
  computeActive?: boolean;
  onCompute?: () => void;
  pluginsActive?: boolean;
  onPlugins?: () => void;
  onHome: () => void;
  settingsActive?: boolean;
  /** Receives "about" when a downloaded update is waiting, so the badge leads to it. */
  onSettings: (category?: string) => void;
}
export function NavigationRail({
  conversation,
  model,
  library,
  schedulesActive = false,
  onSchedules,
  computeActive = false,
  onCompute,
  pluginsActive = false,
  onPlugins,
  onHome,
  onSettings,
  settingsActive = false,
}: Props) {
  useTranslation();
  const [update] = useUpdateState();
  const updateReady = update?.status === "downloaded";
  const homeActive = !settingsActive && !schedulesActive && !computeActive && !pluginsActive;
  return (
    <nav
      className="flex w-[var(--rail-width)] shrink-0 flex-col items-center gap-1 pt-1 pb-2"
      aria-label={t("navigation:navigationRail.mainNavigation")}
    >
      <RailButton
        label={t("navigation:navigationRail.projectsAndChats")}
        icon={MessagesSquare}
        active={homeActive}
        onClick={onHome}
      />
      <RailButton
        label={t("navigation:navigationRail.scheduledTasks")}
        icon={Clock}
        active={schedulesActive}
        onClick={onSchedules}
      />
      <RailButton
        label={t("navigation:navigationRail.compute")}
        icon={Cpu}
        active={computeActive}
        onIntent={warmComputeSnapshot}
        onClick={onCompute}
      />
      <RailButton
        label={t("navigation:navigationRail.plugins")}
        icon={Blocks}
        active={pluginsActive}
        onIntent={warmPluginsSnapshot}
        onClick={onPlugins}
      />
      <div className="flex-1" />
      <NavigationQuota model={model} library={library} conversation={conversation} />
      <div className="relative">
        <RailButton
          label={
            updateReady
              ? t("navigation:navigationRail.settingsUpdateReadyToInstall")
              : t("navigation:navigationRail.settingsModelsAndAuthentication")
          }
          icon={Settings}
          active={settingsActive}
          onClick={() => onSettings(updateReady ? "about" : undefined)}
        />
        {updateReady && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 right-1.5 size-2 rounded-full bg-brand transition-[scale,opacity] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:starting:scale-0 starting:opacity-0 motion-reduce:duration-(--eta-duration-fast)"
          />
        )}
      </div>
    </nav>
  );
}

/** Icon-only destinations name themselves immediately instead of waiting for a native title. */
function RailButton({
  label,
  icon: Icon,
  active,
  onIntent,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  active: boolean;
  onIntent?: () => void;
  onClick?: () => void;
}) {
  return (
    <Tooltip content={label} side="right">
      <Button
        variant="ghost-muted"
        size="icon"
        aria-label={label}
        selected={active}
        aria-pressed={active}
        disabled={!onClick && !active}
        onPointerEnter={onIntent}
        onFocus={onIntent}
        onClick={onClick}
      >
        <Icon size={19} aria-hidden="true" />
      </Button>
    </Tooltip>
  );
}
