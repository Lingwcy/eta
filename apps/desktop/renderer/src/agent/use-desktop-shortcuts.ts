import { useCallback, useEffect } from "react";
import type { DesktopTabs } from "./desktop-tabs";
import { desktopShortcut } from "../../../src/browser/protocol.ts";
import type { DesktopShortcut } from "../../../src/browser/protocol.ts";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function useDesktopShortcuts(
  tabs: DesktopTabs,
  toggleSidebar: () => void,
  toggleInspector: () => void,
  openSearch: () => void,
  toggleTerminal?: () => void,
) {
  const run = useCallback(
    (action: DesktopShortcut) => {
      if (typeof action === "object") {
        const open = tabs.getSnapshot().tabs;
        const target = open[action.select === 8 ? open.length - 1 : action.select];
        if (target) tabs.select(target.id);
        return;
      }
      switch (action) {
        case "new-chat":
          tabs.newConversation();
          break;
        case "new-browser":
          tabs.newBrowser();
          break;
        case "close-tab":
          tabs.close(tabs.activeTab.id);
          break;
        case "reopen-tab":
          tabs.reopen();
          break;
        case "settings":
          tabs.openSettings();
          break;
        case "search":
          openSearch();
          break;
        case "toggle-sidebar":
          toggleSidebar();
          break;
        case "toggle-inspector":
          toggleInspector();
          break;
        case "toggle-terminal":
          toggleTerminal?.();
          break;
        case "next-tab":
          tabs.cycle(1);
          break;
        case "previous-tab":
          tabs.cycle(-1);
          break;
        case "focus-address": {
          const active = tabs.activeTab;
          if (active.kind !== "browser") tabs.newBrowser();
          else {
            const input = document.getElementById(`browser-address-${active.id}`);
            if (input instanceof HTMLInputElement) {
              input.focus();
              input.select();
            }
          }
          break;
        }
      }
    },
    [tabs, toggleSidebar, toggleInspector, openSearch, toggleTerminal],
  );
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const action = desktopShortcut({
        key: event.key,
        code: event.code,
        meta: event.metaKey,
        control: event.ctrlKey,
        shift: event.shiftKey,
        alt: event.altKey,
        mac: navigator.userAgent.includes("Mac"),
      });
      if (action) {
        if (action === "toggle-inspector" && isEditableTarget(event.target)) return;
        event.preventDefault();
        run(action);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [run]);
  return run;
}
