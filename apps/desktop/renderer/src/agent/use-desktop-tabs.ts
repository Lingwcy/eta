import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DesktopLibrary } from "../../../src/bridge.ts";
import { DesktopTabs } from "./desktop-tabs";
import { ThreadRecents } from "./thread-recents";
import { ThreadActivity } from "./thread-activity";
import { readTabs, persistTabs } from "./tab-storage";
import { browserStorage } from "./browser-storage";

export function useDesktopTabs(library: DesktopLibrary | null) {
  const [windowThread] = useState(() => new URLSearchParams(location.search).get("thread"));
  const [initial] = useState(() =>
    windowThread ? undefined : readTabs(browserStorage("localStorage")),
  );
  const [tabs] = useState(() => new DesktopTabs(undefined, initial));
  const state = useSyncExternalStore(tabs.subscribe, tabs.getSnapshot);
  const [recents] = useState(() => new ThreadRecents(browserStorage("localStorage")));
  const visits = useSyncExternalStore(recents.subscribe, recents.getSnapshot);
  useEffect(() => recents.connect(window), [recents]);
  const [activity] = useState(() => new ThreadActivity(window.eta));
  const runningThreadIds = useSyncExternalStore(activity.subscribe, activity.getSnapshot);
  const threadActivities = useSyncExternalStore(
    activity.subscribeActivities,
    activity.getActivities,
  );
  useEffect(() => {
    for (const id of library?.runningThreadIds ?? []) activity.watch(id);
  }, [library?.runningThreadIds, activity]);
  const initialized = useRef(false);
  useEffect(() => {
    if (!library || initialized.current) return;
    initialized.current = true;
    if (initial) return;
    const thread = library.threads.find(
      (thread) =>
        thread.id === (windowThread ?? library.settings.activeThreadId) &&
        (windowThread !== null || thread.archivedAt === undefined),
    );
    if (thread) tabs.openThread(thread.id, thread.workspaceId);
  }, [library, initial, tabs, windowThread]);
  useEffect(() => {
    return persistTabs(
      tabs,
      browserStorage(windowThread ? "sessionStorage" : "localStorage"),
      window,
    );
  }, [tabs, windowThread]);
  useEffect(() => {
    if (library) tabs.reconcileThreads(library.threads, library.workspaces);
  }, [library, tabs]);
  useEffect(() => {
    const dispose = () => activity.dispose();
    window.addEventListener("pagehide", dispose);
    return () => {
      window.removeEventListener("pagehide", dispose);
      dispose();
    };
  }, [activity]);
  return {
    tabs,
    state,
    activity,
    runningThreadIds,
    threadActivities,
    visits,
    recordInput: recents.recordInput,
  };
}

type DesktopTabHookResult = ReturnType<typeof useDesktopTabs>;
export type DesktopTabController = Omit<DesktopTabHookResult, "threadActivities"> & {
  threadActivities?: DesktopTabHookResult["threadActivities"];
};
