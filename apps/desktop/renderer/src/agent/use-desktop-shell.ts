import { useSchedules } from "./use-schedules";
import { projectRootWorkspace } from "@/desktop/selectors";
import { useSubagents } from "./use-subagents";
import { inspectedConversation, inspectedWorkspace, showScheduledTasks } from "./inspector";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ConversationTab } from "./desktop-tabs";
import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { threadTitle } from "@/i18n/thread-title";
import { threadProjectId } from "@eta/core/shared/thread-project";
import {
  buildThreadMarkdownFilename,
  formatThreadAsMarkdown,
} from "@/components/threads/thread-markdown";
import type { FileEditorOption, OpenFileTargetMode } from "../../../src/shared/workspace-files.ts";
import { useFileViewer } from "./use-file-viewer";
import { useProjectGit } from "./use-project-git";
import { GitHubClient } from "./github-client";
import { isCloudId } from "../../../src/shared/bot.ts";
import { useDesktopLibrary } from "./use-desktop-library";
import { useDesktopTabs } from "./use-desktop-tabs";
import { useDesktopShortcuts } from "./use-desktop-shortcuts";
import { useTabPresentations } from "./use-tab-presentations";
import { useBrowserPages } from "@/browser/use-browser-pages";
import type { InspectorContent } from "@/components/inspector/inspector-tabs";
import { useCodeDiff } from "./use-code-diff";
import { pathBasename, useTerminal } from "./use-terminal";
import { useThreadNotifications } from "./use-thread-notifications";
import { useThreadUnread } from "./use-thread-unread";
import { ThreadPins } from "./thread-pins";
import { browserStorage } from "./browser-storage";

export function useDesktopShell() {
  const desktop = useDesktopLibrary();
  const schedules = useSchedules();
  const [scheduleView, setScheduleView] = useState(false);
  // Reopening the same thread creates a different form owner for save callbacks.
  const [scheduleCreation, setScheduleCreation] = useState<{ threadId: string }>();
  const currentScheduleCreation = useRef(scheduleCreation);
  const navigation = useDesktopTabs(desktop.library);
  useThreadNotifications({ desktop, navigation });
  const threadUnread = useThreadUnread({ desktop, navigation });
  const [threadPins] = useState(() => new ThreadPins(browserStorage("localStorage")));
  const pinnedSnapshot = useSyncExternalStore(threadPins.subscribe, threadPins.getSnapshot);
  useEffect(() => threadPins.connect(window), [threadPins]);
  const [selectedSubagents, setSelectedSubagents] = useState<Record<string, string | undefined>>(
    {},
  );
  const selectSubagent = (threadId: string, path?: string) =>
    setSelectedSubagents((current) => ({ ...current, [threadId]: path }));
  const [version, setVersion] = useState(0);
  const inspectorConversation = inspectedConversation(navigation.state);
  const inspectorActivity = useSubagents(inspectorConversation?.threadId, version);
  const subagents = inspectorActivity.agents;
  const contextWorkspace = inspectedWorkspace(inspectorConversation, desktop.library);
  const project = desktop.library?.projects.find(
    (value) => value.id === contextWorkspace?.projectId,
  );
  const root = project && projectRootWorkspace(desktop.library?.workspaces ?? [], project.id);
  const remote = isCloudId(project?.id);
  const connected = !remote || desktop.library?.bot?.status === "connected";
  const [githubClient] = useState(() => new GitHubClient(window.eta));
  const [remoteRequests] = useState(() => new Map<string, string>());
  const projectGit = useProjectGit(
    root?.id,
    connected && (!remote || Boolean(desktop.library?.bot?.capabilities?.includes("git"))),
    version,
  );
  const githubSupported =
    !remote || Boolean(desktop.library?.bot?.capabilities?.includes("github"));
  const githubAvailable =
    githubSupported && projectGit.info?.status === "ready" && Boolean(projectGit.info.github);
  const diffRemote = isCloudId(contextWorkspace?.id ?? inspectorConversation?.threadId);
  const diffSupported =
    !diffRemote || Boolean(desktop.library?.bot?.capabilities?.includes("code-diff"));
  const diffConnectionKey = JSON.stringify([
    diffRemote ? desktop.library?.bot?.url : "local",
    diffRemote ? desktop.library?.bot?.status : "connected",
    inspectorConversation?.id,
    inspectorConversation?.threadId,
    version,
  ]);
  const [inspectorContent, setInspectorContent] = useState<InspectorContent>("subagents");
  const [inspectorExpanded, setInspectorExpanded] = useState(false);
  const [editors, setEditors] = useState<readonly FileEditorOption[]>([]);
  const [actionError, setActionError] = useState<Message | null>(null);
  const reportError = useCallback((error: unknown) => {
    setActionError(describeError(error, String(error)));
  }, []);
  useEffect(() => {
    let cancelled = false;
    void window.eta.availableEditors?.().then(
      (list) => {
        if (!cancelled) setEditors(list);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, []);
  const fileConnectionKey = JSON.stringify([
    diffRemote ? desktop.library?.bot?.url : "local",
    diffRemote ? desktop.library?.bot?.status : "connected",
    inspectorConversation?.id,
    version,
  ]);
  const openFileInspector = useCallback(() => {
    setInspectorContent("files");
    setInspectorExpanded(true);
  }, []);
  const fileViewer = useFileViewer({
    workspaceId: contextWorkspace?.id,
    connectionKey: fileConnectionKey,
    onOpen: openFileInspector,
  });
  const diff = useCodeDiff({
    workspaceId: contextWorkspace?.id,
    threadId: inspectorConversation?.threadId ?? undefined,
    connectionKey: diffConnectionKey,
    revision: version + inspectorActivity.revision,
    supported: diffSupported && (!diffRemote || desktop.library?.bot?.status === "connected"),
    onOpen: () => {
      setInspectorContent("diff");
      setInspectorExpanded(true);
    },
  });
  const diffAvailable = diff.available;
  const fileViewerAvailable = fileViewer.available;
  const terminalAvailable = Boolean(inspectorConversation);
  const activeInspectorContent: InspectorContent =
    inspectorContent === "files" && fileViewerAvailable
      ? "files"
      : inspectorContent === "diff" && diffAvailable
        ? "diff"
        : inspectorContent === "github" && githubAvailable
          ? "github"
          : inspectorContent === "subagents" && subagents.length
            ? "subagents"
            : inspectorContent === "terminal" && terminalAvailable
              ? "terminal"
              : fileViewerAvailable
                ? "files"
                : subagents.length
                  ? "subagents"
                  : githubAvailable
                    ? "github"
                    : diffAvailable
                      ? "diff"
                      : "terminal";
  const inspectorAvailable =
    fileViewerAvailable ||
    subagents.length > 0 ||
    githubAvailable ||
    diffAvailable ||
    terminalAvailable;
  const inspectorOpen = inspectorAvailable && inspectorExpanded;
  useEffect(() => {
    githubClient.clear();
  }, [githubClient, desktop.library?.bot?.url, desktop.library?.bot?.status]);
  const selectInspectorContent = (next: InspectorContent) => {
    if (
      next === "files"
        ? !fileViewerAvailable
        : next === "diff"
          ? !diffAvailable
          : next === "github"
            ? !githubAvailable
            : next === "subagents"
              ? !subagents.length
              : !terminalAvailable
    )
      return;
    setInspectorContent(next);
  };
  const openGitHubPanel = useCallback(() => {
    if (!githubAvailable) return;
    setInspectorContent("github");
    setInspectorExpanded(true);
  }, [githubAvailable]);
  const toggleInspector = useCallback(() => {
    if (inspectorAvailable) setInspectorExpanded((value) => !value);
  }, [inspectorAvailable]);
  const [collapsed, setCollapsed] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [threadOverlay, setThreadOverlay] = useState(false);
  const [projectOverlayCount, setProjectOverlayCount] = useState(0);
  const setProjectOverlay = useCallback((open: boolean) => {
    setProjectOverlayCount((count) => Math.max(0, count + (open ? 1 : -1)));
  }, []);
  const toggleSidebar = useCallback(() => setCollapsed((value) => !value), []);
  const [searchOpen, setSearchOpen] = useState(false);
  const openSearch = useCallback(() => setSearchOpen(true), []);
  const [findRequestId, setFindRequestId] = useState(0);
  const openFindInChat = useCallback(() => {
    const activeTab = navigation.tabs.activeTab;
    if (activeTab.kind === "conversation") {
      setFindRequestId((value) => value + 1);
    }
  }, [navigation.tabs]);
  const conversationTabs = useMemo(
    () =>
      navigation.state.tabs.filter((tab): tab is ConversationTab => tab.kind === "conversation"),
    [navigation.state.tabs],
  );
  const terminalVisible = inspectorOpen && activeInspectorContent === "terminal";
  const terminal = useTerminal({
    activeTab: inspectorConversation,
    tabs: conversationTabs,
    library: desktop.library,
    visible: terminalVisible,
  });
  const toggleTerminal = useCallback(() => {
    if (inspectorOpen && activeInspectorContent === "terminal") {
      setInspectorExpanded(false);
      return;
    }
    const snapshot = navigation.tabs.getSnapshot?.() ?? navigation.state;
    if (!inspectedConversation(snapshot)) {
      navigation.tabs.newConversation();
    }
    setInspectorContent("terminal");
    setInspectorExpanded(true);
  }, [inspectorOpen, activeInspectorContent, navigation.tabs, navigation.state]);
  const openWorkspaceTerminal = useCallback(
    (workspace: { id: string; kind: string; cwd: string }, label?: string) => {
      if (isCloudId(workspace.id)) return;
      const snapshot = navigation.tabs.getSnapshot?.() ?? navigation.state;
      const targetTab = inspectedConversation(snapshot);
      const tabId = targetTab?.id ?? navigation.tabs.newConversation(workspace.id);
      terminal.createSession(tabId, {
        target: { kind: "workspace", workspaceId: workspace.id },
        targetLabel: label?.trim() || pathBasename(workspace.cwd),
        isWorktree: workspace.kind === "worktree",
      });
      setInspectorContent("terminal");
      setInspectorExpanded(true);
    },
    [navigation.tabs, navigation.state, terminal],
  );
  const openWorkspaceTarget = useCallback(
    (workspaceId: string, mode: OpenFileTargetMode) => {
      if (isCloudId(workspaceId) || typeof window.eta?.openFileTarget !== "function") return;
      setActionError(null);
      void window.eta.openFileTarget({ workspaceId, path: ".", mode }).catch(reportError);
    },
    [reportError],
  );
  const [exportNotice, setExportNotice] = useState<{
    title: Message;
    message: Message;
    type: "success";
  } | null>(null);
  const exportingThreadsRef = useRef(new Set<string>());
  const exportNoticeTimerRef = useRef<number | undefined>(undefined);
  const shellMountedRef = useRef(true);
  useEffect(() => {
    shellMountedRef.current = true;
    return () => {
      shellMountedRef.current = false;
      if (exportNoticeTimerRef.current !== undefined) {
        window.clearTimeout(exportNoticeTimerRef.current);
        exportNoticeTimerRef.current = undefined;
      }
    };
  }, []);
  const showExportSuccess = useCallback((title: Message, message: Message) => {
    if (!shellMountedRef.current) return;
    if (exportNoticeTimerRef.current !== undefined) {
      window.clearTimeout(exportNoticeTimerRef.current);
    }
    setExportNotice({ title, message, type: "success" });
    exportNoticeTimerRef.current = window.setTimeout(() => {
      exportNoticeTimerRef.current = undefined;
      if (shellMountedRef.current) setExportNotice(null);
    }, 4500);
  }, []);
  const libraryRef = useRef(desktop.library);
  libraryRef.current = desktop.library;
  const exportThread = useCallback(
    (threadId: string, mode: "copy" | "save") => {
      if (
        !threadId ||
        exportingThreadsRef.current.has(threadId) ||
        typeof window.eta?.openThread !== "function"
      ) {
        return;
      }
      exportingThreadsRef.current.add(threadId);
      setActionError(null);
      setExportNotice(null);
      void (async () => {
        try {
          const session = await window.eta.openThread(threadId);
          const library = libraryRef.current;
          const storedThread = library?.threads.find((entry) => entry.id === threadId);
          const workspaceId = storedThread?.workspaceId ?? session.workspaceId;
          const thread = storedThread ?? {
            id: threadId,
            title: "",
            createdAt: 0,
            workspaceId: workspaceId ?? "",
            projectId: null,
          };
          const displayTitle = threadTitle(thread);
          const projectId =
            storedThread && library ? threadProjectId(storedThread, library) : thread.projectId;
          const projectName = projectId
            ? library?.projects.find((entry) => entry.id === projectId)?.name
            : undefined;
          const workspacePath = workspaceId
            ? library?.workspaces.find((entry) => entry.id === workspaceId)?.cwd
            : undefined;
          const markdown = formatThreadAsMarkdown({
            thread,
            snapshot: session.snapshot,
            title: displayTitle,
            projectName,
            workspacePath,
          });
          if (mode === "copy") {
            if (typeof navigator.clipboard?.writeText !== "function") {
              throw new Error("Clipboard unavailable");
            }
            await navigator.clipboard.writeText(markdown);
            showExportSuccess(
              localizedMessage("chat:threadActions.copiedMarkdownTitle"),
              displayTitle,
            );
            return;
          }
          const defaultName = buildThreadMarkdownFilename(displayTitle, thread.id);
          if (typeof window.eta.saveMarkdownFile === "function") {
            const result = await window.eta.saveMarkdownFile({ defaultName, content: markdown });
            if (result.saved) {
              showExportSuccess(
                localizedMessage("chat:threadActions.savedMarkdownTitle"),
                result.filePath ? pathBasename(result.filePath) : defaultName,
              );
            }
            return;
          }
          const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
          const objectUrl = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = objectUrl;
          link.download = defaultName;
          link.rel = "noopener";
          document.body.append(link);
          try {
            link.click();
          } finally {
            link.remove();
            URL.revokeObjectURL(objectUrl);
          }
          showExportSuccess(localizedMessage("chat:threadActions.savedMarkdownTitle"), defaultName);
        } catch (error) {
          if (shellMountedRef.current) reportError(error);
        } finally {
          exportingThreadsRef.current.delete(threadId);
        }
      })();
    },
    [reportError, showExportSuccess],
  );
  const appendTerminalContextToDraft = useCallback(
    (tabId: string, snippet: string) => {
      const snapshot = navigation.tabs.getSnapshot?.() ?? navigation.state;
      const tab = snapshot.tabs.find(
        (entry): entry is ConversationTab => entry.id === tabId && entry.kind === "conversation",
      );
      if (!tab) return;
      const existing = tab.draft.trimEnd();
      const nextDraft = existing ? `${existing}\n\n${snippet}\n` : `${snippet}\n`;
      navigation.tabs.updateConversation(tabId, { draft: nextDraft });
      if (snapshot.activeId !== tabId) navigation.tabs.select(tabId);
    },
    [navigation.tabs, navigation.state],
  );
  const runShortcut = useDesktopShortcuts(
    navigation.tabs,
    toggleSidebar,
    toggleInspector,
    openSearch,
    toggleTerminal,
  );
  const browser = useBrowserPages(navigation.tabs, navigation.state, runShortcut);
  const { items, savePreview, threadPreviews } = useTabPresentations(
    navigation,
    desktop.library,
    browser.pages,
    threadUnread.unreadThreads,
  );
  const chooseProject = () =>
    void desktop.act(async () => {
      const project = await window.eta.chooseProject();
      if (!project) return;
      const library = await desktop.refresh();
      navigation.tabs.newConversation(
        projectRootWorkspace(library.workspaces, project.id)?.id ?? null,
      );
    });
  const selectThread = (id: string) => {
    const thread = desktop.library?.threads.find((thread) => thread.id === id);
    if (thread) navigation.tabs.openThread(thread.id, thread.workspaceId);
  };
  const reconnect = () => {
    githubClient.clear();
    setVersion((value) => value + 1);
  };
  const refreshAuthentication = async () => {
    await desktop.refresh();
    reconnect();
  };
  return {
    desktop,
    schedules,
    scheduleView,
    setScheduleView,
    showSchedules: () => {
      setScheduleView(true);
      setCollapsed(false);
      showScheduledTasks(navigation.tabs);
    },
    creatingSchedule: scheduleCreation?.threadId,
    finishSchedule: () => {
      currentScheduleCreation.current = undefined;
      setScheduleCreation(undefined);
    },
    addSchedule: (id: string) => {
      const creation = { threadId: id };
      currentScheduleCreation.current = creation;
      selectThread(id);
      setScheduleCreation(creation);
      setScheduleView(true);
      setCollapsed(false);
    },
    scheduleSaved: async (id: string) => {
      if (currentScheduleCreation.current !== scheduleCreation) return;
      const library = await desktop.refresh();
      if (currentScheduleCreation.current !== scheduleCreation) return;
      const thread = library.threads.find((thread) => thread.id === id);
      if (thread) navigation.tabs.openThread(id, thread.workspaceId);
      currentScheduleCreation.current = undefined;
      setScheduleCreation(undefined);
      setScheduleView(true);
      setCollapsed(false);
    },
    navigation,
    browser,
    items,
    savePreview,
    threadPreviews,
    selectedSubagents,
    selectSubagent,
    inspectorConversation,
    contextWorkspace,
    subagents,
    inspectorAvailable,
    inspectorOpen,
    toggleInspector,
    terminal,
    toggleTerminal,
    openWorkspaceTerminal,
    openWorkspaceTarget,
    exportThread,
    exportNotice,
    appendTerminalContextToDraft,
    inspectorContent: activeInspectorContent,
    selectInspectorContent,
    editors,
    fileViewer,
    openGitHubPanel,
    actionError,
    reportError,
    diff: {
      ...diff,
      connectionKey: diffConnectionKey,
      revision: version + inspectorActivity.revision,
    },
    github: {
      client: githubClient,
      project,
      info: projectGit.info,
      available: githubAvailable,
      connected,
      refresh: () => {
        void projectGit.refresh();
      },
      selectRemote: async (name: string) => {
        if (!project) return;
        const key = JSON.stringify([project.id, name]);
        const requestId = remoteRequests.get(key) ?? crypto.randomUUID();
        remoteRequests.set(key, requestId);
        await desktop.act(async () => {
          await window.eta.selectGitHubRemote(project.id, name, requestId);
          remoteRequests.delete(key);
          githubClient.clear();
          await projectGit.refresh();
        });
      },
    },
    collapsed,
    // Native web pages paint above the DOM, so search hides them like any other overlay.
    overlay: overlay || threadOverlay || projectOverlayCount > 0 || searchOpen,
    searchOpen,
    setSearchOpen,
    findRequestId,
    openFindInChat,
    version,
    toggleSidebar,
    setOverlay,
    setThreadOverlay,
    setProjectOverlay,
    chooseProject,
    selectThread,
    pinnedThreadIds: pinnedSnapshot.ids,
    pinnedThreadOrder: pinnedSnapshot.order,
    togglePinThread: threadPins.toggle,
    unpinThread: threadPins.unpin,
    unreadThreads: threadUnread.unreadThreads,
    unreadThreadIds: threadUnread.unreadThreadIds,
    markThreadRead: threadUnread.markThreadRead,
    toggleUnreadThread: threadUnread.toggleUnreadThread,
    reconnect,
    refreshAuthentication,
    expandSidebar: () => setCollapsed(false),
  };
}

export type DesktopShell = ReturnType<typeof useDesktopShell>;
