import type { Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { lazy, Suspense, useMemo, type ReactNode } from "react";
import type { ConversationTab } from "@/agent/desktop-tabs";
import { MarkdownActionsProvider, type MarkdownActions } from "@/agent/markdown-actions";
import type { DesktopShell } from "@/agent/use-desktop-shell";
import { isCloudId } from "../../../../src/shared/bot.ts";
import { DesktopLayout } from "@/components/desktop-layout";
import { DesktopSidebar } from "@/components/desktop-sidebar";
import { BrowserPanel } from "@/components/browser/browser-panel";
import { ConversationPanel } from "./conversation-panel";
import { FileDiffActions } from "@/agent/file-diff-actions";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const DesktopSettings = lazy(() =>
  import("@/components/desktop-settings").then((module) => ({ default: module.DesktopSettings })),
);
const DesktopCompute = lazy(() =>
  import("@/components/compute/desktop-compute").then((module) => ({
    default: module.DesktopCompute,
  })),
);
const DesktopPlugins = lazy(() =>
  import("@/components/plugins/desktop-plugins").then((module) => ({
    default: module.DesktopPlugins,
  })),
);

/** Keep inactive pages mounted so each composer and web page retains its own state. */
export function DesktopPanels({ shell }: { shell: DesktopShell }) {
  const { navigation, browser, overlay } = shell;
  const { state, tabs } = navigation;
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
                  "ml-1.5 mb-1.5 overflow-hidden border border-contrast/6 bg-surface transition-[margin-right,border-radius] duration-180 ease-out motion-reduce:transition-none",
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
                <Suspense fallback={<ComputeLoading />}>
                  <DesktopCompute
                    active={active}
                    inspectorOpen={shell.inspectorOpen}
                    onSchedules={shell.showSchedules}
                    onPlugins={() => tabs.openPlugins()}
                    onSettings={(category) => tabs.openSettings(category)}
                    onOpenBrowserUrl={(url) => tabs.newBrowser(url)}
                    onClose={() => tabs.close(tab.id)}
                  />
                </Suspense>
              ) : tab.kind === "plugins" ? (
                <Suspense fallback={<PluginsLoading />}>
                  <DesktopPlugins
                    active={active}
                    inspectorOpen={shell.inspectorOpen}
                    onSchedules={shell.showSchedules}
                    onCompute={() => tabs.openCompute()}
                    onSettings={(category) => tabs.openSettings(category)}
                    onClose={() => tabs.close(tab.id)}
                  />
                </Suspense>
              ) : (
                <Suspense fallback={<SettingsLoading />}>
                  {shell.desktop.library ? (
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
                    <SettingsLoading error={shell.desktop.error} />
                  )}
                </Suspense>
              )}
            </section>
          );
        })}
    </>
  );
}

function ConversationWorkspace({ shell }: { shell: DesktopShell }) {
  const { desktop, navigation, collapsed, version, savePreview } = shell;
  const { tabs, state, runningThreadIds } = navigation;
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
            onSettings={() => tabs.openSettings()}
            onSkills={() => tabs.openSettings("skills")}
            onSelect={shell.selectThread}
          />
        }
      >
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
                  />
                </ConversationMarkdownScope>
              </FileDiffActions>
            </section>
          ))}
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

function ComputeLoading() {
  useTranslation();
  return (
    <div
      role="status"
      className="flex flex-1 items-center justify-center gap-2 text-sm text-muted transition-opacity duration-(--eta-duration-panel) starting:opacity-0 motion-reduce:duration-(--eta-duration-fast)"
    >
      <Spinner size="sm" />
      <span>{t("navigation:desktopPanels.openingCompute")}</span>
    </div>
  );
}

function PluginsLoading() {
  useTranslation();
  return (
    <div
      role="status"
      className="flex flex-1 items-center justify-center gap-2 text-sm text-muted transition-opacity duration-(--eta-duration-panel) starting:opacity-0 motion-reduce:duration-(--eta-duration-fast)"
    >
      <Spinner size="sm" />
      <span>{t("navigation:desktopPanels.openingPlugins")}</span>
    </div>
  );
}

function SettingsLoading({ error }: { error?: Message | null }) {
  useTranslation();
  return (
    <div
      role={!error ? "status" : "alert"}
      className="flex flex-1 items-center justify-center gap-2 text-sm text-muted transition-opacity duration-(--eta-duration-panel) starting:opacity-0 motion-reduce:duration-(--eta-duration-fast)"
    >
      {!error && <Spinner size="sm" />}
      <span>
        {error
          ? t("navigation:desktopPanels.settingsAreNotLoadedYet")
          : t("navigation:desktopPanels.openingSettings")}
      </span>
    </div>
  );
}
