import { threadTitle } from "@/i18n/thread-title";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import type { ThreadVisit } from "@/agent/thread-recents";
import { sortThreadsWithPins } from "@/agent/thread-pins";
import type { ThreadActivityDetail } from "@/agent/thread-activity";
import type { ThreadUnreadKind } from "@/agent/thread-unread";
import { RecentThreads } from "./sidebar/recent-threads";
import type { SchedulesController } from "@/agent/use-schedules";
import { ScheduleSidebar } from "./schedules/schedule-sidebar";
import { isCloudId } from "../../../src/shared/bot.ts";
import { ThreadContextMenu } from "./threads/thread-actions";
import { Button } from "./ui/button";
import { SlidingLabel } from "./sidebar/sliding-label";
import { ThreadItemStatus } from "./sidebar/thread-item-status";
import { browserStorage } from "@/agent/browser-storage";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { DesktopLibrary } from "../../../src/bridge.ts";
import type { ThemePreference } from "../../../src/appearance.ts";
import type { FileEditorOption, OpenFileTargetMode } from "../../../src/shared/workspace-files.ts";
import type { SidebarWorkspace } from "./sidebar/project-actions";
import { NavigationRail } from "./sidebar/navigation-rail";
import { ProjectSidebar } from "./sidebar/project-sidebar";
import { ProjectGroup } from "./sidebar/project-group";
import { readOpenProjects, setProjectOpen, writeOpenProjects } from "./sidebar/project-expansion";
import { ThreadSearchDialog } from "./sidebar/thread-search-dialog";
import { RunningAnimation } from "./ui/running-indicator";
import { cn } from "@/lib/utils";

interface Props {
  model?: Parameters<typeof NavigationRail>[0]["model"];
  conversation?: Parameters<typeof NavigationRail>[0]["conversation"];
  scheduleView: boolean;
  onScheduleView(this: void, value: boolean): void;
  schedules: SchedulesController;
  onScheduleSaved(this: void, id: string): void;
  library: DesktopLibrary | null;
  runningThreadIds: ReadonlySet<string>;
  threadActivities?: ReadonlyMap<string, ThreadActivityDetail>;
  pinnedThreadIds?: ReadonlySet<string>;
  pinnedThreadOrder?: ReadonlyMap<string, number>;
  unreadThreads?: ReadonlyMap<string, ThreadUnreadKind>;
  onTogglePinChat?: () => void;
  visits?: readonly ThreadVisit[];
  previews?: ReadonlyMap<string, string>;
  workspaceId: string | null;
  threadId: string | null;
  busy: boolean;
  collapsed: boolean;
  onExpand: () => void;
  onSelect: (id: string) => void;
  searchOpen?: boolean;
  onSearch?: (open: boolean) => void;
  onNew: (workspaceId?: string) => void;
  onChoose: () => void;
  onCompute?: () => void;
  onPlugins?: () => void;
  onSettings: (category?: string) => void;
  onSkills: () => void;
  onToggleSidebar?: () => void;
  onToggleTerminal?: () => void;
  onOpenDiff?: () => void;
  onThemeChange?: (theme: ThemePreference) => void;
  onFindInChat?: () => void;
  onCopyChatMarkdown?: () => void;
  onSaveChatMarkdown?: () => void;
  editors?: readonly FileEditorOption[];
  onOpenWorkspaceTerminal?: (workspace: SidebarWorkspace, name: string) => void;
  onOpenWorkspaceTarget?: (workspaceId: string, mode: OpenFileTargetMode) => void;
  onOverlay?: (open: boolean) => void;
}

export function DesktopSidebar(props: Props) {
  const { i18n } = useTranslation();
  const scheduleView = props.scheduleView;
  const setScheduleView = props.onScheduleView;
  const [recent, setRecent] = useState(false);
  const scheduledThreadIds = useMemo(
    () =>
      new Set(
        props.schedules.snapshot.snapshots.flatMap(({ data }) =>
          data.schedules
            .filter((plan) => plan.deletedAt === undefined)
            .map((plan) => plan.threadId),
        ),
      ),
    [props.schedules.snapshot],
  );
  const worktreeThreadIds = useMemo(() => {
    const worktrees = new Set(
      props.library?.workspaces
        .filter((workspace) => workspace.kind === "worktree")
        .map((workspace) => workspace.id),
    );
    return new Set(
      props.library?.threads
        .filter((thread) => worktrees.has(thread.workspaceId))
        .map((thread) => thread.id),
    );
  }, [props.library]);
  const { ungrouped, groups, projectGroups, cloudProjects } = useMemo(() => {
    const library = props.library;
    if (!library) {
      return {
        ungrouped: [] as DesktopLibrary["threads"],
        groups: [] as {
          workspace: DesktopLibrary["workspaces"][number];
          name: string;
          threads: DesktopLibrary["threads"];
          running: boolean;
        }[],
        projectGroups: [] as {
          workspace: DesktopLibrary["workspaces"][number];
          name: string;
          threads: DesktopLibrary["threads"];
          running: boolean;
          worktrees: {
            workspace: DesktopLibrary["workspaces"][number];
            name: string;
            threads: DesktopLibrary["threads"];
            running: boolean;
          }[];
        }[],
        cloudProjects: false,
      };
    }
    const projectsById = new Map<string, DesktopLibrary["projects"][number]>();
    for (const project of library.projects) {
      if (!projectsById.has(project.id)) projectsById.set(project.id, project);
    }
    const workspaceProjectId = new Map<string, string | null>();
    const rootWorkspaceByProjectId = new Map<string | null, string>();
    for (const workspace of library.workspaces) {
      if (!workspaceProjectId.has(workspace.id)) {
        workspaceProjectId.set(workspace.id, workspace.projectId);
      }
      if (workspace.kind === "project-root" && !rootWorkspaceByProjectId.has(workspace.projectId)) {
        rootWorkspaceByProjectId.set(workspace.projectId, workspace.id);
      }
    }
    const ungroupedThreads: DesktopLibrary["threads"][number][] = [];
    const threadsByWorkspace = new Map<string, DesktopLibrary["threads"][number][]>();
    const runningWorkspaces = new Set<string>();
    for (const thread of library.threads) {
      const effectiveProjectId =
        thread.projectId !== undefined
          ? thread.projectId
          : (workspaceProjectId.get(thread.workspaceId) ?? null);
      if (effectiveProjectId === null && thread.archivedAt === undefined) {
        ungroupedThreads.push(thread);
      }
      const targetWorkspaceId =
        thread.projectId === undefined
          ? thread.workspaceId
          : rootWorkspaceByProjectId.get(thread.projectId);
      if (targetWorkspaceId !== undefined) {
        if (props.runningThreadIds.has(thread.id)) runningWorkspaces.add(targetWorkspaceId);
        if (thread.archivedAt === undefined) {
          let bucket = threadsByWorkspace.get(targetWorkspaceId);
          if (!bucket) {
            bucket = [];
            threadsByWorkspace.set(targetWorkspaceId, bucket);
          }
          bucket.push(thread);
        }
      }
    }
    const fallbackProjectName = t("navigation:desktopSidebar.projects");
    const builtGroups = library.workspaces
      .filter((workspace) => workspace.kind !== "temporary")
      .map((workspace) => {
        const project =
          workspace.projectId !== null ? projectsById.get(workspace.projectId) : undefined;
        const name =
          (workspace.kind === "worktree" ? workspace.cwd.split("/").at(-1) : project?.name) ??
          fallbackProjectName;
        const bucket = threadsByWorkspace.get(workspace.id);
        const sorted = bucket
          ? bucket.toSorted(
              (a, b) => b.sessionRef.metadata.modifiedAt - a.sessionRef.metadata.modifiedAt,
            )
          : [];
        const threads = sortThreadsWithPins(sorted, props.pinnedThreadOrder);
        return {
          workspace,
          name,
          threads,
          running: runningWorkspaces.has(workspace.id),
        };
      });
    type SidebarGroup = (typeof builtGroups)[number];
    const rootGroupByProjectId = new Map<string | null, SidebarGroup>();
    for (const group of builtGroups) {
      if (
        group.workspace.kind !== "worktree" &&
        !rootGroupByProjectId.has(group.workspace.projectId)
      ) {
        rootGroupByProjectId.set(group.workspace.projectId, group);
      }
    }
    const worktreesByRoot = new Map<SidebarGroup, SidebarGroup[]>();
    const topLevel: SidebarGroup[] = [];
    for (const group of builtGroups) {
      const parent =
        group.workspace.kind === "worktree"
          ? rootGroupByProjectId.get(group.workspace.projectId)
          : undefined;
      if (parent) {
        let list = worktreesByRoot.get(parent);
        if (!list) {
          list = [];
          worktreesByRoot.set(parent, list);
        }
        list.push(group);
      } else {
        topLevel.push(group);
      }
    }
    const builtProjectGroups = topLevel.map((group) => ({
      ...group,
      worktrees: worktreesByRoot.get(group) ?? [],
    }));
    return {
      ungrouped: sortThreadsWithPins(ungroupedThreads, props.pinnedThreadOrder),
      groups: builtGroups,
      projectGroups: builtProjectGroups,
      cloudProjects: builtProjectGroups.some((group) => isCloudId(group.workspace.id)),
    };
  }, [props.library, props.runningThreadIds, props.pinnedThreadOrder, i18n.language]);
  const storage = useMemo(() => browserStorage("localStorage"), []);
  const activeProjectGroup = props.threadId
    ? projectGroups.find(
        (group) =>
          group.threads.some((thread) => thread.id === props.threadId) ||
          group.worktrees.some((worktree) =>
            worktree.threads.some((thread) => thread.id === props.threadId),
          ),
      )
    : undefined;
  const activeWorktreeGroup =
    props.threadId && activeProjectGroup
      ? activeProjectGroup.worktrees.find((worktree) =>
          worktree.threads.some((thread) => thread.id === props.threadId),
        )
      : undefined;
  const activeProjectId = activeProjectGroup?.workspace.id;
  const activeWorktreeId = activeWorktreeGroup?.workspace.id;
  const activeKey =
    activeProjectId && props.threadId
      ? `${activeProjectId}\0${activeWorktreeId ?? ""}\0${props.threadId}`
      : undefined;
  const [initialExpansion] = useState(() => {
    const saved = readOpenProjects(storage);
    let open = saved;
    if (activeProjectId) open = setProjectOpen(open, activeProjectId, true);
    if (activeWorktreeId) open = setProjectOpen(open, activeWorktreeId, true);
    return { open, dirty: open !== saved };
  });
  const [openProjects, setOpenProjects] = useState<ReadonlySet<string>>(initialExpansion.open);
  const openProjectsRef = useRef(openProjects);
  openProjectsRef.current = openProjects;
  const dirtyInitialRef = useRef(initialExpansion.dirty);
  const [expandedProjects, setExpandedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const revealedRef = useRef<string | undefined>(activeKey);
  const commitOpenProject = useCallback(
    (workspaceId: string, open: boolean) => {
      const next = setProjectOpen(openProjectsRef.current, workspaceId, open);
      if (next === openProjectsRef.current) return;
      openProjectsRef.current = next;
      setOpenProjects(next);
      writeOpenProjects(storage, next);
    },
    [storage],
  );
  const commitExpandedProject = useCallback((workspaceId: string, expanded: boolean) => {
    setExpandedProjects((current) => {
      if (expanded ? current.has(workspaceId) : !current.has(workspaceId)) return current;
      const next = new Set(current);
      if (expanded) next.add(workspaceId);
      else next.delete(workspaceId);
      return next;
    });
  }, []);
  useEffect(() => {
    if (!dirtyInitialRef.current) return;
    dirtyInitialRef.current = false;
    writeOpenProjects(storage, openProjectsRef.current);
  }, [storage]);
  useEffect(() => {
    if (!activeKey || !activeProjectId || revealedRef.current === activeKey) return;
    revealedRef.current = activeKey;
    commitOpenProject(activeProjectId, true);
    if (activeWorktreeId) commitOpenProject(activeWorktreeId, true);
  }, [activeKey, activeProjectId, activeWorktreeId, commitOpenProject]);
  return (
    <>
      <NavigationRail
        library={props.library}
        model={props.model}
        conversation={props.conversation}
        schedulesActive={scheduleView}
        onSchedules={() => {
          setScheduleView(true);
          props.onExpand();
        }}
        onHome={() => {
          setScheduleView(false);
          setRecent(false);
          props.onExpand();
        }}
        onCompute={props.onCompute}
        onPlugins={props.onPlugins}
        onSettings={props.onSettings}
      />
      <div
        inert={props.collapsed}
        aria-hidden={props.collapsed}
        className={cn(
          "flex shrink-0 overflow-hidden transition-[width] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-reduce:transition-none",
          props.collapsed ? "w-0" : "w-[var(--sidebar-width)]",
        )}
      >
        <RunningAnimation.Provider value={!props.collapsed}>
          <div
            className={cn(
              "flex w-[var(--sidebar-width)] shrink-0 transition-[translate,opacity] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-reduce:duration-(--eta-duration-fast)",
              props.collapsed
                ? "motion-safe:-translate-x-3 opacity-0"
                : "translate-x-0 opacity-100",
            )}
          >
            {scheduleView ? (
              <ScheduleSidebar
                selectedThreadId={props.threadId}
                library={props.library}
                controller={props.schedules}
                onSelect={props.onSelect}
                onSaved={props.onScheduleSaved}
              />
            ) : (
              <ProjectSidebar
                recent={recent}
                onRecent={() => setRecent((value) => !value)}
                archived={false}
                canCreate={!!props.library}
                search={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    title={`${t("navigation:threadSearchDialog.searchChats")} (⌘K)`}
                    aria-label={t("navigation:threadSearchDialog.searchChats")}
                    aria-haspopup="dialog"
                    onClick={() => props.onSearch?.(true)}
                  >
                    <Search size={14.5} aria-hidden="true" />
                  </Button>
                }
                onNew={() => props.onNew()}
              >
                {recent ? (
                  <RecentThreads
                    library={props.library}
                    visits={props.visits ?? []}
                    previews={props.previews}
                    archived={false}
                    selected={props.threadId}
                    running={props.runningThreadIds}
                    threadActivities={props.threadActivities}
                    scheduled={scheduledThreadIds}
                    worktrees={worktreeThreadIds}
                    pinned={props.pinnedThreadIds}
                    pinnedOrder={props.pinnedThreadOrder}
                    unreadThreads={props.unreadThreads}
                    onSelect={props.onSelect}
                  />
                ) : (
                  <>
                    {[false, true].map((cloud) => (
                      <div key={String(cloud)}>
                        {projectGroups.some((group) => isCloudId(group.workspace.id) === cloud) && (
                          <p className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted">
                            {cloud
                              ? t("navigation:desktopSidebar.cloudProjects", {
                                  value1:
                                    props.library?.bot?.status === "error"
                                      ? t("navigation:desktopSidebar.offline")
                                      : "",
                                })
                              : cloudProjects
                                ? t("navigation:desktopSidebar.localProjects")
                                : t("navigation:desktopSidebar.projects")}
                          </p>
                        )}
                        {projectGroups
                          .filter((group) => isCloudId(group.workspace.id) === cloud)
                          .map((group) => (
                            <ProjectGroup
                              key={group.workspace.id}
                              {...group}
                              openWorkspaces={openProjects}
                              onWorkspaceOpenChange={commitOpenProject}
                              expandedWorkspaces={expandedProjects}
                              onWorkspaceExpandedChange={commitExpandedProject}
                              workspaceId={props.workspaceId}
                              threadId={props.threadId}
                              runningThreadIds={props.runningThreadIds}
                              threadActivities={props.threadActivities}
                              scheduledThreadIds={scheduledThreadIds}
                              worktreeThreadIds={worktreeThreadIds}
                              pinnedThreadIds={props.pinnedThreadIds}
                              unreadThreads={props.unreadThreads}
                              archived={false}
                              sidebarCollapsed={props.collapsed}
                              editors={props.editors}
                              onSelect={props.onSelect}
                              onNew={props.onNew}
                              onOpenTerminal={props.onOpenWorkspaceTerminal}
                              onOpenTarget={props.onOpenWorkspaceTarget}
                              onOverlay={props.onOverlay}
                            />
                          ))}
                      </div>
                    ))}
                    {ungrouped.length > 0 && (
                      <>
                        <p className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted">
                          {t("navigation:desktopSidebar.ungrouped")}
                        </p>
                        {ungrouped.map((thread) => (
                          <ThreadContextMenu key={thread.id} id={thread.id}>
                            <Button
                              variant="ghost"
                              size="row-compact"
                              selected={props.threadId === thread.id}
                              onClick={() => props.onSelect(thread.id)}
                            >
                              <SlidingLabel text={threadTitle(thread)} />
                              <ThreadItemStatus
                                running={props.runningThreadIds.has(thread.id)}
                                activity={props.threadActivities?.get(thread.id)}
                                scheduled={scheduledThreadIds.has(thread.id)}
                                worktree={worktreeThreadIds.has(thread.id)}
                                pinned={props.pinnedThreadIds?.has(thread.id) ?? false}
                                unread={props.unreadThreads?.get(thread.id)}
                              />
                            </Button>
                          </ThreadContextMenu>
                        ))}
                      </>
                    )}
                    {!groups.length && (
                      <p className="px-3 py-2 text-xs text-muted">
                        {t("navigation:desktopSidebar.openAProjectToStartWorkingTogether")}
                      </p>
                    )}
                  </>
                )}
              </ProjectSidebar>
            )}
          </div>
        </RunningAnimation.Provider>
      </div>
      {/* Outside the collapsible column: the shortcut works from every tab and sidebar state. */}
      <ThreadSearchDialog
        open={props.searchOpen ?? false}
        onOpenChange={props.onSearch}
        library={props.library}
        archived={false}
        busy={props.busy}
        canCreate={!!props.library}
        runningThreadIds={props.runningThreadIds}
        threadActivities={props.threadActivities}
        scheduledThreadIds={scheduledThreadIds}
        pinnedThreadIds={props.pinnedThreadIds}
        pinnedThreadOrder={props.pinnedThreadOrder}
        unreadThreads={props.unreadThreads}
        activeThreadPinned={Boolean(props.threadId && props.pinnedThreadIds?.has(props.threadId))}
        theme={props.library?.settings.theme ?? "system"}
        onThemeChange={props.onThemeChange}
        onTogglePinChat={props.onTogglePinChat}
        onSelect={props.onSelect}
        onNew={() => props.onNew()}
        onChoose={props.onChoose}
        onOpenSettings={props.onSettings}
        onSkills={props.onSkills}
        onToggleSidebar={props.onToggleSidebar}
        onToggleTerminal={props.onToggleTerminal}
        onOpenDiff={props.onOpenDiff}
        onFindInChat={props.onFindInChat}
        onCopyChatMarkdown={props.onCopyChatMarkdown}
        onSaveChatMarkdown={props.onSaveChatMarkdown}
        onSchedules={() => {
          setScheduleView(true);
          props.onExpand();
        }}
      />
    </>
  );
}
