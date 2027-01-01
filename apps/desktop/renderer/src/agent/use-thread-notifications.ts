import { useEffect, useRef } from "react";
import { threadTitle } from "@/i18n/thread-title";
import type { DesktopLibraryController } from "./use-desktop-library";
import type { DesktopTabController } from "./use-desktop-tabs";
import { formatThreadNotification } from "./thread-notifications";

/**
 * Syncs the window's active thread to main, emits native desktop notifications for
 * background thread events, and routes notification clicks back to the matching thread.
 */
export function useThreadNotifications({
  desktop,
  navigation,
}: {
  desktop: DesktopLibraryController;
  navigation: DesktopTabController;
}) {
  const libraryRef = useRef(desktop.library);
  libraryRef.current = desktop.library;
  const refreshRef = useRef(desktop.refresh);
  refreshRef.current = desktop.refresh;
  const tabsRef = useRef(navigation.tabs);
  tabsRef.current = navigation.tabs;

  const activeTab = navigation.tabs.activeTab;
  const activeThreadId = activeTab.kind === "conversation" ? (activeTab.threadId ?? null) : null;

  useEffect(() => {
    window.eta.setActiveThread?.(activeThreadId);
  }, [activeThreadId]);

  useEffect(
    () => () => {
      window.eta.setActiveThread?.(null);
    },
    [],
  );

  useEffect(() => {
    return navigation.activity.subscribeEvents((event) => {
      const library = libraryRef.current;
      if (library?.settings.desktopNotifications === false) return;
      const thread = library?.threads.find((entry) => entry.id === event.threadId);
      const title = thread ? threadTitle(thread) : undefined;
      const request = formatThreadNotification(event, title);
      void window.eta.notifyThread?.(request).catch(() => {});
    });
  }, [navigation.activity]);

  useEffect(() => {
    let disposed = false;
    let requestToken = 0;
    const unsubscribe = window.eta.subscribeOpenThread?.((threadId) => {
      const token = ++requestToken;
      const existing = libraryRef.current?.threads.find((entry) => entry.id === threadId);
      if (existing) {
        tabsRef.current.openThread(existing.id, existing.workspaceId);
        return;
      }
      void refreshRef.current().then(
        (refreshed) => {
          if (disposed || token !== requestToken) return;
          const found = refreshed.threads.find((entry) => entry.id === threadId);
          if (found) tabsRef.current.openThread(found.id, found.workspaceId);
        },
        () => {},
      );
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);
}
