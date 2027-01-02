import type { Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useEffect, useMemo, type ReactNode } from "react";
import type { ConversationTab } from "@/agent/desktop-tabs";
import { MarkdownActionsProvider, type MarkdownActions } from "@/agent/markdown-actions";
import type { DesktopShell } from "@/agent/use-desktop-shell";
import { isCloudId } from "../../../../src/shared/bot.ts";
import { DesktopLayout } from "@/components/desktop-layout";
import { DesktopSettings } from "@/components/desktop-settings";
import { DesktopSidebar } from "@/components/desktop-sidebar";
import { BrowserPanel } from "@/components/browser/browser-panel";
import { DesktopCompute } from "@/components/compute/desktop-compute";
import { DesktopPlugins } from "@/components/plugins/desktop-plugins";
import { NavigationRail } from "@/components/sidebar/navigation-rail";
import { ConversationPanel } from "./conversation-panel";
import { FileDiffActions } from "@/agent/file-diff-actions";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { warmComputeSnapshot, warmPluginsSnapshot } from "./panel-snapshots";

/** Keep inactive pages mounted so each composer and web page retains its own state. */
export function DesktopPanels({ shell }: { shell: DesktopShell }) {
  const { navigation, browser, overlay } = shell;
  const { state, tabs } = navigation;
  useEffect(() => {
    const warm = () => {
      warmComputeSnapshot();
      warmPluginsSnapshot();
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idleWindow.requestIdleCallback === "function") {
      const id = idleWindow.requestIdleCallback(warm, { timeout: 600 });
      return () => idleWindow.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(warm, 120);
    return () => window.clearTimeout(id);
  }, []);
  return (
    <>
      <ConversationWorkspace shell={shell} />
      {state.tabs
        .filter((tab) => tab.kind !== "conversation")
        .map((tab) => {
          const active = tab.id === state.activeId;
          return (
            <section
              key={tab.id}
              id={`panel-${tab.id}`}
              role="tabpanel"
              aria-labelledby={`tab-${tab.id}`}
              className={cn(
                "min-h-0 flex-1 flex-col",
                active ? "flex" : "hidden",
                tab.kind === "browser" &&
                  "ml-1.5 mb-1.5 overflow-hidden border border-contrast/6 bg-surface transition-[margin-right,border-radius] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-reduce:transition-none",
                tab.kind === "browser" &&
                  (shell.inspectorOpen ? "rounded-l-xl" : "mr-1.5 rounded-xl"),
              )}
            >
              {tab.kind === "browser" ? (
                <BrowserPanel
                  tab={tab}
                  state={browser.pages[tab.id]}
                  client={browser.client}
                  visible={active && !overlay}
                  tabs={tabs}
                />
              ) : tab.kind === "compute" ? (
                <DesktopCompute
                  active={active}
                  inspectorOpen={shell.inspectorOpen}
                  onSchedules={shell.showSchedules}
                  onPlugins={() => tabs.openPlugins()}
                  onSettings={(category) => tabs.openSettings(category)}
                  onOpenBrowserUrl={(url) => tabs.newBrowser(url)}
                  onClose={() => tabs.close(tab.id)}
                />
              ) : tab.kind === "plugins" ? (
                <DesktopPlugins
                  active={active}
                  inspectorOpen={shell.inspectorOpen}
                  onSchedules={shell.showSchedules}
                  onCompute={() => tabs.openCompute()}
                  onSettings={(category) => tabs.openSettings(category)}
                  onClose={() => tabs.close(tab.id)}
                />
              ) : shell.desktop.library ? (
                <DesktopSettings
                  initialCategory={tab.category}
                  categoryRevision={tab.categoryRevision}
                  active={active}
                  inspectorOpen={shell.inspectorOpen}
                  library={shell.desktop.library}
                  onSchedules={shell.showSchedules}
                  onCompute={() => tabs.openCompute()}
                  onPlugins={() => tabs.openPlugins()}
                  busy={shell.desktop.busy}
                  act={shell.desktop.act}
                  error={shell.desktop.error}
                  reconnect={shell.reconnect}
                  refreshAuthentication={shell.refreshAuthentication}
                  updateSettings={shell.desktop.updateSettings}
                  mainModel={shell.desktop.mainModel}
                  onClose={() => {
                    shell.setScheduleView(false);
                    tabs.close(tab.id);
                  }}
                />
              ) : (
                <SettingsLoading
                  error={shell.desktop.error}
                  inspectorOpen={shell.inspectorOpen}
                  onSchedules={shell.showSchedules}
                  onCompute={() => tabs.openCompute()}
                  onPlugins={() => tabs.openPlugins()}
                  onClose={() => {
                    shell.setScheduleView(false);
                    tabs.close(tab.id);
                  }}
                />
              )}
            </section>
          );
        })}
    </>
  );
}

function ConversationWorkspace({ shell }: { shell: DesktopShell }) {
  const { desktop, navigation, collapsed, version, savePreview } = shell;
  const { tabs, state, runningThreadIds, threadActivities } = navigation;
  const active = tabs.activeTab;
  const conversation = active.kind === "conversation" ? active : undefined;
  return (
    <div className={cn("min-h-0 flex-1", conversation ? "flex" : "hidden")}>
      <DesktopLayout
        inspectorOpen={shell.inspectorOpen}
        sidebar={
          <DesktopSidebar
            model={desktop.mainModel}
            conversation={conversation}
            scheduleView={shell.scheduleView}
            onScheduleView={shell.setScheduleView}
            schedules={shell.schedules}
            onScheduleSaved={(id) => void shell.scheduleSaved(id)}
            library={desktop.library}
            runningThreadIds={runningThreadIds}
            threadActivities={threadActivities}
            pinnedThreadIds={shell.pinnedThreadIds}
            pinnedThreadOrder={shell.pinnedThreadOrder}
            unreadThreads={shell.unreadThreads}
            onTogglePinChat={
              conversation?.threadId
                ? () => shell.togglePinThread(conversation.threadId!)
                : undefined
            }
            visits={navigation.visits}
            previews={shell.threadPreviews}
            workspaceId={conversation?.workspaceId ?? null}
            threadId={conversation?.threadId ?? null}
            busy={desktop.busy}
            collapsed={collapsed}
            onExpand={shell.expandSidebar}
            searchOpen={shell.searchOpen}
            onSearch={shell.setSearchOpen}
            onNew={(workspaceId) => tabs.newConversation(workspaceId)}
            onChoose={shell.chooseProject}
            onCompute={() => tabs.openCompute()}
            onPlugins={() => tabs.openPlugins()}
            onSettings={(category) => tabs.openSettings(category)}
            onSkills={() => tabs.openSettings("skills")}
            onToggleSidebar={shell.toggleSidebar}
            onToggleTerminal={shell.toggleTerminal}
            onOpenDiff={shell.diff.available ? shell.diff.showWorkspace : undefined}
            onThemeChange={(theme) => void desktop.updateSettings({ theme }).catch(() => {})}
            onFindInChat={conversation ? shell.openFindInChat : undefined}
            onCopyChatMarkdown={
              conversation?.threadId
                ? () => shell.exportThread(conversation.threadId!, "copy")
                : undefined
            }
            onSaveChatMarkdown={
              conversation?.threadId
                ? () => shell.exportThread(conversation.threadId!, "save")
                : undefined
            }
            editors={shell.editors}
            onOpenWorkspaceTerminal={shell.openWorkspaceTerminal}
            onOpenWorkspaceTarget={shell.openWorkspaceTarget}
            onOverlay={shell.setProjectOverlay}
            onSelect={shell.selectThread}
          />
        }
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {state.tabs
            .filter((tab) => tab.kind === "conversation")
            .map((tab) => (
              <section
                key={tab.id}
                id={`panel-${tab.id}`}
                role="tabpanel"
                aria-labelledby={`tab-${tab.id}`}
                className={cn(
                  "relative isolate min-h-0 flex-1 flex-col",
                  active.id === tab.id ? "flex" : "hidden",
                )}
              >
                <FileDiffActions
                  threadId={tab.threadId ?? undefined}
                  workspaceId={
                    desktop.library?.threads.find((thread) => thread.id === tab.threadId)
                      ?.workspaceId ??
                    tab.workspaceId ??
                    undefined
                  }
                  onOpen={
                    active.id === tab.id && shell.diff.canOpenHistory ? shell.diff.open : undefined
                  }
                >
                  <ConversationMarkdownScope tab={tab} active={active.id === tab.id} shell={shell}>
                    <ConversationPanel
                      tab={tab}
                      desktop={desktop}
                      schedules={shell.schedules}
                      navigation={navigation}
                      active={active.id === tab.id}
                      selectedSubagent={
                        tab.threadId ? shell.selectedSubagents[tab.threadId] : undefined
                      }
                      onRoot={() => {
                        if (tab.threadId) shell.selectSubagent(tab.threadId);
                      }}
                      version={version}
                      onPreview={savePreview}
                      openFiles={active.id === tab.id ? shell.fileViewer.tabs : undefined}
                      diffAvailable={active.id === tab.id && shell.diff.available}
                      onOpenDiff={
                        active.id === tab.id && shell.diff.available
                          ? () => {
                              shell.diff.showWorkspace();
                              shell.selectInspectorContent("diff");
                              if (!shell.inspectorOpen) shell.toggleInspector();
                            }
                          : undefined
                      }
                      onToggleTerminal={shell.toggleTerminal}
                      findRequestId={active.id === tab.id ? shell.findRequestId : 0}
                      readActiveTerminalOutput={() => {
                        const terminalId =
                          shell.terminal.activeSessionByTab.get(tab.id) ??
                          shell.terminal.sessionsByTab.get(tab.id)?.[0]?.id;
                        return terminalId
                          ? shell.terminal.streamHub.readBuffer(terminalId, 120)
                          : "";
                      }}
                      onOpenFile={(request) => {
                        const workspaceId =
                          desktop.library?.threads.find((thread) => thread.id === tab.threadId)
                            ?.workspaceId ??
                          tab.workspaceId ??
                          undefined;
                        shell.fileViewer.open({ workspaceId, ...request });
                      }}
                    />
                  </ConversationMarkdownScope>
                </FileDiffActions>
              </section>
            ))}
        </div>
      </DesktopLayout>
    </div>
  );
}

function ConversationMarkdownScope({
  tab,
  active,
  shell,
  children,
}: {
  tab: ConversationTab;
  active: boolean;
  shell: DesktopShell;
  children: ReactNode;
}) {
  const workspaceId =
    shell.desktop.library?.threads.find((thread) => thread.id === tab.threadId)?.workspaceId ??
    tab.workspaceId ??
    undefined;
  const cloud =
    tab.threadId || workspaceId
      ? isCloudId(tab.threadId ?? workspaceId)
      : tab.environment === "cloud";
  const openFile = shell.fileViewer.open;
  const openGitHubPanel = active && shell.github.available ? shell.openGitHubPanel : undefined;
  const tabs = shell.navigation.tabs;
  const value = useMemo<MarkdownActions>(
    () => ({
      workspaceId,
      cloud,
      editors: shell.editors,
      openFile,
      openFileExternal: (input) => window.eta.openFileTarget({ workspaceId, ...input }),
      openWebInBrowser: (url) => tabs.newBrowser(url),
      openWebExternal: (url) => window.eta.openExternalUrl(url),
      ...(openGitHubPanel ? { openGitHubPanel } : {}),
      onError: shell.reportError,
    }),
    [workspaceId, cloud, shell.editors, openFile, tabs, openGitHubPanel, shell.reportError],
  );
  return <MarkdownActionsProvider value={value}>{children}</MarkdownActionsProvider>;
}

function SettingsLoading({
  error,
  inspectorOpen,
  onSchedules,
  onCompute,
  onPlugins,
  onClose,
}: {
  error?: Message | null;
  inspectorOpen?: boolean;
  onSchedules?: () => void;
  onCompute?: () => void;
  onPlugins?: () => void;
  onClose: () => void;
}) {
  useTranslation();
  return (
    <DesktopLayout
      inspectorOpen={inspectorOpen}
      sidebar={
        <NavigationRail
          settingsActive
          onSchedules={onSchedules}
          onCompute={onCompute}
          onPlugins={onPlugins}
          onHome={onClose}
          onSettings={() => {}}
        />
      }
    >
      <div
        role={!error ? "status" : "alert"}
        className={cn(
          "flex flex-1 items-center justify-center gap-2 text-sm text-muted",
          error
            ? "transition-opacity duration-(--eta-duration-panel) starting:opacity-0 motion-reduce:duration-(--eta-duration-fast)"
            : "motion-safe:animate-[eta-delayed-fade-in_380ms_ease-out_both]",
        )}
      >
        {!error && <Spinner size="sm" />}
        <span>
          {error
            ? t("navigation:desktopPanels.settingsAreNotLoadedYet")
            : t("navigation:desktopPanels.openingSettings")}
        </span>
      </div>
    </DesktopLayout>
  );
}
