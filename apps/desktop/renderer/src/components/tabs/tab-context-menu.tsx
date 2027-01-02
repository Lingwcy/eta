import { useEffect, useRef, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRightToLine, CircleX, Copy, RotateCcw, X } from "lucide-react";
import { t } from "@/i18n";
import type { DesktopTab, DesktopTabState, DesktopTabs } from "@/agent/desktop-tabs";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { ThreadContextMenuItems, useThreadContextTarget } from "../threads/thread-actions";

/** Right-click menu for any desktop tab, composing tab management with saved thread actions. */
export function TabContextMenu({
  tab,
  state,
  tabs,
  onOpenChange,
  children,
}: {
  tab: DesktopTab;
  state: DesktopTabState;
  tabs: DesktopTabs;
  onOpenChange?: (open: boolean) => void;
  children: ReactElement;
}) {
  useTranslation();
  const threadId = tab.kind === "conversation" ? tab.threadId : undefined;
  const hasThreadActions = Boolean(useThreadContextTarget(threadId));
  const openRef = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(
    () => () => {
      if (openRef.current) {
        openRef.current = false;
        onOpenChangeRef.current?.(false);
      }
    },
    [],
  );

  const tabIndex = state.tabs.findIndex((entry) => entry.id === tab.id);
  const canCloseOthers = state.tabs.length > 1;
  const canCloseToRight = tabIndex >= 0 && tabIndex < state.tabs.length - 1;
  const canReopen = state.closed.length > 0;
  const browserUrl = tab.kind === "browser" ? tab.url.trim() : "";

  const handleOpenChange = (open: boolean) => {
    if (openRef.current === open) return;
    openRef.current = open;
    onOpenChangeRef.current?.(open);
  };

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent size="auto">
        {browserUrl && (
          <>
            <ContextMenuItem
              onClick={() => {
                void navigator.clipboard?.writeText(browserUrl).catch(() => {});
              }}
            >
              <Copy size={14} aria-hidden="true" />
              {t("navigation:tabContextMenu.copyUrl")}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem onClick={() => tabs.close(tab.id)}>
          <X size={14} aria-hidden="true" />
          {t("navigation:tabContextMenu.closeTab")}
        </ContextMenuItem>
        <ContextMenuItem disabled={!canCloseOthers} onClick={() => tabs.closeOthers(tab.id)}>
          <CircleX size={14} aria-hidden="true" />
          {t("navigation:tabContextMenu.closeOtherTabs")}
        </ContextMenuItem>
        <ContextMenuItem disabled={!canCloseToRight} onClick={() => tabs.closeToRight(tab.id)}>
          <ArrowRightToLine size={14} aria-hidden="true" />
          {t("navigation:tabContextMenu.closeTabsToRight")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={!canReopen} onClick={() => tabs.reopen()}>
          <RotateCcw size={14} aria-hidden="true" />
          {t("navigation:tabContextMenu.reopenClosedTab")}
        </ContextMenuItem>
        {hasThreadActions && (
          <>
            <ContextMenuSeparator />
            <ThreadContextMenuItems id={threadId} />
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
