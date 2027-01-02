import { ScheduleForm } from "@/components/schedules/schedule-form";
import { DesktopInspector } from "@/components/inspector/desktop-inspector";
import { SubagentControls } from "@/components/subagents/subagent-controls";
import { ThreadActionsProvider } from "@/components/threads/thread-actions";
import { useDesktopShell } from "@/agent/use-desktop-shell";
import { DesktopTabBar } from "@/components/tabs/desktop-tab-bar";
import { DesktopPanels } from "@/components/tabs/desktop-panels";
import { GitHubPanel } from "@/components/projects/github-panel";
import { InspectorTabs } from "@/components/inspector/inspector-tabs";
import { ToastNotice } from "@/components/ui/toast";
import { useTranslation } from "react-i18next";
import { lazy, Suspense, useMemo } from "react";
import { FileViewerPanel } from "@/components/files/file-viewer-panel";
import { TerminalPanel } from "@/components/terminal/terminal-panel";
import { isCloudId } from "../../src/shared/bot.ts";

const DiffPanel = lazy(() =>
  import("@/components/diff/diff-panel").then((module) => ({ default: module.DiffPanel })),
);

export function App() {
  useTranslation();
  const shell = useDesktopShell();
  const conversation = shell.inspectorConversation;
  const changedPaths = useMemo(() => {
    const list = shell.diff.workspace;
    if (list.status !== "ready" || list.value.status !== "ready") return undefined;
    return new Set(list.value.files.map((entry) => entry.path));
  }, [shell.diff.workspace]);
  return (
    <ThreadActionsProvider
      desktop={shell.desktop}
      onOverlay={shell.setThreadOverlay}
      onSchedule={shell.addSchedule}
      onOpenThread={(id, workspaceId) => shell.navigation.tabs.openThread(id, workspaceId)}
      pinnedThreadIds={shell.pinnedThreadIds}
      onTogglePin={shell.togglePinThread}
      unreadThreads={shell.unreadThreads}
      runningThreadIds={shell.navigation.runningThreadIds}
      onToggleUnread={shell.toggleUnreadThread}
      onDeleteThread={(id) => {
        shell.unpinThread(id);
        shell.markThreadRead(id);
      }}
      onExportThread={shell.exportThread}
    >
      <ToastNotice message={shell.desktop.error ?? shell.actionError} />
      <ToastNotice
        message={shell.exportNotice?.message}
        title={shell.exportNotice?.title}
        type={shell.exportNotice?.type}
      />
      {shell.creatingSchedule && shell.desktop.library && (
        <ScheduleForm
          key={shell.creatingSchedule}
          library={shell.desktop.library}
          controller={shell.schedules}
          threadId={shell.creatingSchedule}
          workspaceId={
            shell.desktop.library.threads.find((thread) => thread.id === shell.creatingSchedule)
              ?.workspaceId
          }
          onCancel={shell.finishSchedule}
          onSaved={(id) => void shell.scheduleSaved(id)}
        />
      )}
      <div className="flex h-dvh flex-col overflow-hidden bg-shell font-sans text-app-foreground antialiased [--rail-width:50px] [--sidebar-width:180px] min-[701px]:[--sidebar-width:200px] min-[901px]:[--sidebar-width:232px] min-[1600px]:[--sidebar-width:260px]">
        <DesktopTabBar
          state={shell.navigation.state}
          tabs={shell.navigation.tabs}
          items={shell.items}
          collapsed={shell.collapsed}
          onToggle={shell.toggleSidebar}
          inspectorAvailable={shell.inspectorAvailable}
          inspectorOpen={shell.inspectorOpen}
          onToggleInspector={shell.toggleInspector}
          onOverlay={shell.setOverlay}
          onPreview={shell.browser.capture}
        />
        <div className="flex min-h-0 min-w-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <DesktopPanels shell={shell} />
          </div>
          {shell.inspectorAvailable && (
            <DesktopInspector open={shell.inspectorOpen} content={shell.inspectorContent}>
              <InspectorTabs
                value={shell.inspectorContent}
                onChange={shell.selectInspectorContent}
                files={
                  shell.fileViewer.available && shell.fileViewer.active ? (
                    <FileViewerPanel
                      tabs={shell.fileViewer.tabs}
                      active={shell.fileViewer.active}
                      refreshRevision={shell.fileViewer.refreshRevision}
                      onSelect={shell.fileViewer.select}
                      onClose={shell.fileViewer.close}
                      onRefresh={shell.fileViewer.refresh}
                      changedPaths={changedPaths}
                      onOpenDiff={shell.diff.openWorkspaceFile}
                      editors={shell.editors}
                      cloud={isCloudId(shell.contextWorkspace?.id ?? conversation?.threadId)}
                      visible={shell.inspectorOpen && shell.inspectorContent === "files"}
                    />
                  ) : undefined
                }
                diff={
                  shell.diff.available ? (
                    <Suspense fallback={null}>
                      <DiffPanel
                        workspaceId={shell.diff.workspaceId}
                        history={shell.diff.history}
                        workspaceTarget={shell.diff.workspaceTarget}
                        active={shell.inspectorOpen && shell.inspectorContent === "diff"}
                        revision={shell.diff.revision}
                        workspace={shell.diff.workspace}
                        onWorkspaceSelect={shell.diff.showWorkspace}
                        connectionKey={shell.diff.connectionKey}
                        onAddToChat={
                          conversation
                            ? (snippet) =>
                                shell.appendTerminalContextToDraft(conversation.id, snippet)
                            : undefined
                        }
                      />
                    </Suspense>
                  ) : undefined
                }
                github={
                  shell.github.available && shell.github.project ? (
                    <GitHubPanel
                      key={shell.github.project.id}
                      client={shell.github.client}
                      projectId={shell.github.project.id}
                      name={shell.github.project.name}
                      info={shell.github.info}
                      connected={shell.github.connected}
                      active={shell.inspectorOpen && shell.inspectorContent === "github"}
                      onRefresh={shell.github.refresh}
                      onRemote={shell.github.selectRemote}
                    />
                  ) : undefined
                }
                subagents={
                  shell.subagents.length > 0 ? (
                    <SubagentControls
                      agents={shell.subagents}
                      selected={
                        conversation?.threadId
                          ? shell.selectedSubagents[conversation.threadId]
                          : undefined
                      }
                      onSelect={(path) => {
                        if (!conversation?.threadId) return;
                        shell.selectSubagent(conversation.threadId, path);
                        shell.navigation.tabs.select(conversation.id);
                      }}
                    />
                  ) : undefined
                }
                terminal={
                  conversation ? (
                    <TerminalPanel
                      terminal={shell.terminal}
                      activeTab={conversation}
                      library={shell.desktop.library}
                      active={shell.inspectorOpen && shell.inspectorContent === "terminal"}
                      onAddToChat={shell.appendTerminalContextToDraft}
                    />
                  ) : undefined
                }
              />
            </DesktopInspector>
          )}
        </div>
      </div>
    </ThreadActionsProvider>
  );
}
