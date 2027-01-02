import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { ThreadContextMenu } from "../threads/thread-actions";
import {
  ArrowRightToLine,
  Check,
  ChevronDown,
  CircleX,
  Globe2,
  MessageCircle,
  RotateCcw,
  Settings2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import type { DesktopTabs } from "@/agent/desktop-tabs";
import type { TabPresentation } from "@/agent/tab-presentations";
import { TabIcon } from "./tab-icon";

export function TabListMenu({
  tabs,
  items,
  open,
  onOpenChange,
  onSelect,
  triggerId,
}: {
  tabs: DesktopTabs;
  items: readonly TabPresentation[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (id: string) => void;
  triggerId: string;
}) {
  useTranslation();
  const state = tabs.getSnapshot();
  const activeIndex = state.tabs.findIndex((tab) => tab.id === state.activeId);
  const canCloseOthers = state.tabs.length > 1;
  const canCloseToRight = activeIndex >= 0 && activeIndex < state.tabs.length - 1;
  return (
    <Menu open={open} onOpenChange={onOpenChange} triggerId={triggerId} modal={false}>
      <MenuTrigger
        id={triggerId}
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t("navigation:tabListMenu.tabList")}
            title={t("navigation:tabListMenu.tabList")}
          />
        }
      >
        <ChevronDown size={15} />
      </MenuTrigger>
      <MenuContent size="wide" noDrag aria-label={t("navigation:tabListMenu.tabActions")}>
        <MenuItem onClick={() => tabs.newConversation()}>
          <MessageCircle size={14} />
          {t("navigation:tabListMenu.newChat")}
          <span className="ml-auto text-[11px] tabular-nums text-muted group-data-highlighted:text-white/75">
            ⌘N
          </span>
        </MenuItem>
        <MenuItem onClick={() => tabs.newBrowser()}>
          <Globe2 size={14} />
          {t("navigation:tabListMenu.newBrowserTab")}
          <span className="ml-auto text-[11px] tabular-nums text-muted group-data-highlighted:text-white/75">
            ⌘T
          </span>
        </MenuItem>
        <MenuItem onClick={() => tabs.openSettings()}>
          <Settings2 size={14} />
          {t("navigation:tabListMenu.settings")}
          <span className="ml-auto text-[11px] tabular-nums text-muted group-data-highlighted:text-white/75">
            ⌘,
          </span>
        </MenuItem>
        <MenuSeparator />
        <MenuItem disabled={!state.closed.length} onClick={() => tabs.reopen()}>
          <RotateCcw size={14} />
          {t("navigation:tabListMenu.reopenClosedTab")}
          <span className="ml-auto text-[11px] tabular-nums text-muted group-data-highlighted:text-white/75">
            ⇧⌘T
          </span>
        </MenuItem>
        <MenuItem disabled={!canCloseOthers} onClick={() => tabs.closeOthers(state.activeId)}>
          <CircleX size={14} />
          {t("navigation:tabContextMenu.closeOtherTabs")}
        </MenuItem>
        <MenuItem disabled={!canCloseToRight} onClick={() => tabs.closeToRight(state.activeId)}>
          <ArrowRightToLine size={14} />
          {t("navigation:tabContextMenu.closeTabsToRight")}
        </MenuItem>
        <MenuSeparator />
        <ScrollAreaRoot>
          <ScrollAreaViewport className="h-auto max-h-[45vh]">
            <ScrollAreaContent gutter="overlay">
              {items.map((item) => {
                const tab = state.tabs.find((tab) => tab.id === item.id);
                return (
                  <ThreadContextMenu
                    key={item.id}
                    id={tab?.kind === "conversation" ? tab.threadId : undefined}
                  >
                    <MenuItem label={item.title} onClick={() => onSelect(item.id)}>
                      <TabIcon item={item} />
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                      {item.id === state.activeId && (
                        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-subtle group-data-highlighted:text-white/85">
                          <Check
                            size={11}
                            strokeWidth={2.4}
                            className="size-3!"
                            aria-hidden="true"
                          />
                          {t("navigation:tabListMenu.current")}
                        </span>
                      )}
                    </MenuItem>
                  </ThreadContextMenu>
                );
              })}
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollAreaScrollbar />
        </ScrollAreaRoot>
      </MenuContent>
    </Menu>
  );
}
