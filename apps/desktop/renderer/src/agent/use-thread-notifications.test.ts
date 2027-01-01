// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { AgentEvent, DesktopLibrary } from "../../../src/bridge.ts";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import { DesktopTabs } from "./desktop-tabs";
import { ThreadActivity } from "./thread-activity";
import type { DesktopLibraryController } from "./use-desktop-library";
import type { DesktopTabController } from "./use-desktop-tabs";
import { useThreadNotifications } from "./use-thread-notifications";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function makeLibrary(overrides: Partial<DesktopLibrary> = {}): DesktopLibrary {
  return {
    projects: [],
    workspaces: [
      {
        id: "ws-1",
        projectId: "p-1",
        kind: "project-root",
        cwd: "/tmp/p1",
        createdAt: 1,
      },
    ],
    threads: [
      {
        id: "t-1",
        workspaceId: "ws-1",
        title: "Build pipeline",
        titleSource: "manual",
        sessionRef: {
          backendId: "eta",
          metadata: {
            id: "s-1",
            createdAt: 1,
            storageVersion: 1,
            cwd: "/tmp/p1",
            path: "/tmp/s1",
            modifiedAt: 1,
          },
        },
        createdAt: 1,
      },
    ],
    models: [],
    providers: [],
    credentials: [],
    settings: { defaultThinkingLevel: "off" },
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    configuration: { model: { provider: "openai", modelId: "gpt-5" }, thinkingLevel: "off" },
    transcript: [],
    operation: null,
    lastResult: null,
    faulted: false,
    ...overrides,
  };
}

test("syncs active thread, forwards background notifications when enabled, and routes notification clicks safely across async refreshes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const listeners = new Map<string, (event: AgentEvent) => void>();
  const activity = new ThreadActivity({
    subscribe(sessionId, listener) {
      listeners.set(sessionId, listener);
      return () => {
        if (listeners.get(sessionId) === listener) listeners.delete(sessionId);
      };
    },
  });

  const notifyThread = vi.fn(async () => ({ delivered: true as const }));
  const setActiveThread = vi.fn();
  let openThreadListener: ((threadId: string) => void) | undefined;
  const unsubscribeOpenThread = vi.fn(() => {
    openThreadListener = undefined;
  });

  vi.stubGlobal("eta", {
    notifyThread,
    setActiveThread,
    subscribeOpenThread: (listener: (threadId: string) => void) => {
      openThreadListener = listener;
      return unsubscribeOpenThread;
    },
  });

  const tabs = new DesktopTabs();
  let currentLibrary = makeLibrary();
  let resolveRefresh: ((lib: DesktopLibrary) => void) | undefined;
  const refresh = vi.fn(
    () =>
      new Promise<DesktopLibrary>((resolve) => {
        resolveRefresh = resolve;
      }),
  );

  const desktop = () =>
    ({
      library: currentLibrary,
      error: null,
      busy: false,
      mainModel: undefined,
      selectMainModel: vi.fn(),
      refresh,
      reload: vi.fn(),
      act: vi.fn(async () => {}),
      updateSettings: vi.fn(async () => {}),
      clearError: vi.fn(),
    }) satisfies DesktopLibraryController;

  const navigation = () =>
    ({
      tabs,
      state: tabs.getSnapshot(),
      activity,
      runningThreadIds: activity.getSnapshot(),
      threadActivities: activity.getActivities(),
      visits: [],
      recordInput: vi.fn(),
    }) satisfies DesktopTabController;

  function Harness() {
    useThreadNotifications({ desktop: desktop(), navigation: navigation() });
    return null;
  }

  document.body.append(document.createElement("div"));
  root = createRoot(document.body.firstElementChild!);

  await act(async () => {
    root!.render(createElement(Harness));
  });
  expect(setActiveThread).toHaveBeenLastCalledWith(null);

  // Activity completion emits a formatted notification when desktopNotifications is enabled.
  activity.watch("t-1");
  listeners.get("t-1")?.({
    type: "snapshot",
    value: {
      contextTokens: 0,
      snapshot: makeSnapshot({
        operation: {
          id: "op-1",
          kind: "run",
          startedAt: 1,
          status: "running",
          fromTipId: null,
          runningTools: [],
        },
      }),
    },
  });
  listeners.get("t-1")?.({
    type: "snapshot",
    value: {
      contextTokens: 0,
      snapshot: makeSnapshot({
        operation: null,
        lastResult: {
          operationId: "op-1",
          kind: "run",
          startedAt: 1,
          endedAt: 2,
          status: "completed",
          fromTipId: null,
          tipId: null,
        },
      }),
    },
  });
  expect(notifyThread).toHaveBeenCalledTimes(1);
  expect(notifyThread).toHaveBeenLastCalledWith(
    expect.objectContaining({
      eventKey: "run:t-1:op-1:completed",
      threadId: "t-1",
      kind: "completed",
      title: "Build pipeline",
    }),
  );

  // Disabling desktopNotifications suppresses renderer notification requests.
  currentLibrary = makeLibrary({
    settings: { defaultThinkingLevel: "off", desktopNotifications: false },
  });
  await act(async () => {
    root!.render(createElement(Harness));
  });
  activity.watch("t-1", { previousLastResultId: "op-1" });
  listeners.get("t-1")?.({
    type: "snapshot",
    value: {
      contextTokens: 0,
      snapshot: makeSnapshot({
        lastResult: {
          operationId: "op-2",
          kind: "run",
          startedAt: 3,
          endedAt: 4,
          status: "completed",
          fromTipId: null,
          tipId: null,
        },
      }),
    },
  });
  expect(notifyThread).toHaveBeenCalledTimes(1);

  // Clicking a notification for an already-known thread opens it and updates activeThread.
  await act(async () => {
    openThreadListener?.("t-1");
    root!.render(createElement(Harness));
  });
  expect(tabs.activeTab).toMatchObject({ kind: "conversation", threadId: "t-1" });
  expect(setActiveThread).toHaveBeenLastCalledWith("t-1");

  // Clicking a notification for an uncached thread refreshes, but a superseding click wins.
  openThreadListener?.("t-new");
  expect(refresh).toHaveBeenCalledTimes(1);
  const staleRefresh = resolveRefresh!;
  openThreadListener?.("t-1");
  await act(async () => {
    staleRefresh(
      makeLibrary({
        threads: [
          ...currentLibrary.threads,
          {
            id: "t-new",
            workspaceId: "ws-1",
            title: "Fresh thread",
            titleSource: "manual",
            sessionRef: {
              backendId: "eta",
              metadata: {
                id: "s-2",
                createdAt: 2,
                storageVersion: 1,
                cwd: "/tmp/p1",
                path: "/tmp/s2",
                modifiedAt: 2,
              },
            },
            createdAt: 2,
          },
        ],
      }),
    );
    await Promise.resolve();
  });
  // Stale refresh must not overwrite the newer click's selection.
  expect(tabs.activeTab).toMatchObject({ kind: "conversation", threadId: "t-1" });

  await act(async () => root!.unmount());
  root = undefined;
  expect(setActiveThread).toHaveBeenLastCalledWith(null);
  expect(unsubscribeOpenThread).toHaveBeenCalledTimes(1);
  activity.dispose();
});
