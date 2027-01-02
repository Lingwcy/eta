import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DesktopLibraryController } from "./use-desktop-library";
import type { DesktopTabController } from "./use-desktop-tabs";
import type { ThreadActivityEvent } from "./thread-activity";
import { browserStorage } from "./browser-storage";
import { ThreadUnread, type ThreadUnreadKind } from "./thread-unread";

/** Decides whether a terminal thread event should surface an unread badge for the user. */
export function shouldMarkEventUnread(
  event: ThreadActivityEvent,
  view: {
    readonly activeThreadId: string | null;
    readonly windowFocused: boolean;
    readonly documentVisible: boolean;
  },
): ThreadUnreadKind | null {
  if (event.kind !== "completed" && event.kind !== "failed") return null;
  const viewingThread =
    view.activeThreadId === event.threadId && view.windowFocused && view.documentVisible;
  if (viewingThread) return null;
  return event.kind;
}

/**
 * Tracks unread completed/failed runs across background chats, clears them automatically when
 * viewed or restarted, and exposes manual read/unread controls.
 */
export function useThreadUnread({
  desktop,
  navigation,
}: {
  desktop: DesktopLibraryController;
  navigation: DesktopTabController;
}) {
  const [store] = useState(() => new ThreadUnread(browserStorage("localStorage")));
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => store.connect(window), [store]);

  const activeTab = navigation.tabs.activeTab;
  const activeThreadId = activeTab.kind === "conversation" ? (activeTab.threadId ?? null) : null;
  const activeThreadIdRef = useRef(activeThreadId);
  activeThreadIdRef.current = activeThreadId;

  // Mark background terminal events unread when the user is not actively looking at that chat.
  useEffect(() => {
    return navigation.activity?.subscribeEvents?.((event) => {
      const kind = shouldMarkEventUnread(event, {
        activeThreadId: activeThreadIdRef.current,
        windowFocused: typeof document.hasFocus === "function" ? document.hasFocus() : true,
        documentVisible: document.visibilityState !== "hidden",
      });
      if (kind) store.markUnread(event.threadId, kind);
    });
  }, [navigation.activity, store]);

  // Clear unread only when navigating into a thread so manual "Mark as unread" on the active chat sticks.
  useEffect(() => {
    if (!activeThreadId) return;
    if (document.visibilityState === "hidden") return;
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
    store.markRead(activeThreadId);
  }, [activeThreadId, store]);

  // Clear unread on the active thread when the user brings an unfocused or hidden window back.
  useEffect(() => {
    const clearWhenReturned = () => {
      const id = activeThreadIdRef.current;
      if (!id) return;
      if (document.visibilityState === "hidden") return;
      if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
      store.markRead(id);
    };
    window.addEventListener("focus", clearWhenReturned);
    document.addEventListener("visibilitychange", clearWhenReturned);
    return () => {
      window.removeEventListener("focus", clearWhenReturned);
      document.removeEventListener("visibilitychange", clearWhenReturned);
    };
  }, [store]);

  // Starting a fresh run clears any prior unread badge on that thread.
  useEffect(() => {
    const running = navigation.runningThreadIds;
    if (!running) return;
    for (const id of running) {
      if (store.isUnread(id)) store.markRead(id);
    }
  }, [navigation.runningThreadIds, store]);

  // Prune deleted threads once the library catalog has loaded.
  const libraryThreads = desktop.library?.threads;
  useEffect(() => {
    if (!libraryThreads) return;
    store.prune(new Set(libraryThreads.map((thread) => thread.id)));
  }, [libraryThreads, store]);

  return {
    unreadThreads: snapshot.map,
    unreadThreadIds: snapshot.ids,
    markThreadRead: store.markRead,
    markThreadUnread: store.markUnread,
    toggleUnreadThread: store.toggle,
  };
}
