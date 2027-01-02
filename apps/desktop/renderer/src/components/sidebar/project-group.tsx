import { threadTitle } from "@/i18n/thread-title";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { ThreadContextMenu } from "../threads/thread-actions";
import { useEffect, useRef, useState } from "react";
import { AlertCircle, FolderClosed, FolderOpen, GitBranch, Plus } from "lucide-react";
import { RunningIndicator } from "@/components/ui/running-indicator";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type {
  FileEditorOption,
  OpenFileTargetMode,
} from "../../../../src/shared/workspace-files.ts";
import type { ThreadActivityDetail } from "@/agent/thread-activity";
import { pickPriorityUnreadKind, type ThreadUnreadKind } from "@/agent/thread-unread";
import { ProjectContextMenu, type SidebarWorkspace } from "./project-actions";
import { SIDEBAR_INITIAL_VISIBLE_THREADS } from "./project-expansion";
import { ThreadItemStatus } from "./thread-item-status";
import { SlidingLabel } from "./sliding-label";
import { visibleThreads } from "./visible-threads";

interface Group {
  name: string;
  workspace: DesktopLibrary["workspaces"][number];
  threads: DesktopLibrary["threads"];
  running: boolean;
}
interface Props extends Group {
  /** Checkouts of this project; only those holding their own chats take up a row. */
  worktrees?: readonly Group[];
  /** Workspace of the conversation on screen. */
  workspaceId: string | null;
  threadId: string | null;
  runningThreadIds: ReadonlySet<string>;
  threadActivities?: ReadonlyMap<string, ThreadActivityDetail>;
  scheduledThreadIds: ReadonlySet<string>;
  worktreeThreadIds: ReadonlySet<string>;
  pinnedThreadIds?: ReadonlySet<string>;
  unreadThreads?: ReadonlyMap<string, ThreadUnreadKind>;
  archived: boolean;
  openWorkspaces?: ReadonlySet<string>;
  onWorkspaceOpenChange?: (workspaceId: string, open: boolean) => void;
  expandedWorkspaces?: ReadonlySet<string>;
  onWorkspaceExpandedChange?: (workspaceId: string, expanded: boolean) => void;
  sidebarCollapsed?: boolean;
  editors?: readonly FileEditorOption[];
  onSelect: (id: string) => void;
  onNew?: (workspaceId: string) => void;
  onOpenTerminal?: (workspace: SidebarWorkspace, name: string) => void;
  onOpenTarget?: (workspaceId: string, mode: OpenFileTargetMode) => void;
  onOverlay?: (open: boolean) => void;
}
export function ProjectGroup({
  name,
  workspace,
  threads,
  running,
  worktrees = [],
  workspaceId,
  threadId,
  runningThreadIds,
  threadActivities,
  scheduledThreadIds,
  worktreeThreadIds,
  pinnedThreadIds,
  unreadThreads,
  archived,
  openWorkspaces,
  onWorkspaceOpenChange,
  expandedWorkspaces,
  onWorkspaceExpandedChange,
  sidebarCollapsed = false,
  editors,
  onSelect,
  onNew,
  onOpenTerminal,
  onOpenTarget,
  onOverlay,
}: Props) {
  useTranslation();
  const activeThreadRef = useRef<HTMLButtonElement>(null);
  const lastScrolledThreadRef = useRef<string | null>(null);
  const checkouts = worktrees.filter((group) => group.threads.length);
  const selected =
    workspaceId === workspace.id || worktrees.some((group) => group.workspace.id === workspaceId);
  const hasDirectActiveThread = Boolean(
    threadId && threads.some((thread) => thread.id === threadId),
  );
  const hasNestedActiveThread = Boolean(
    threadId && checkouts.some((group) => group.threads.some((thread) => thread.id === threadId)),
  );
  const containsThread = hasDirectActiveThread || hasNestedActiveThread;
  const location = containsThread ? threadId : undefined;
  const controlledOpen = openWorkspaces !== undefined && onWorkspaceOpenChange !== undefined;
  const [localOpen, setLocalOpen] = useState(containsThread);
  // Moving to a chat reveals it once; collapsing the project afterwards is respected.
  const [revealed, setRevealed] = useState(location);
  if (!controlledOpen && location !== revealed) {
    setRevealed(location);
    if (location) setLocalOpen(true);
  }
  const open = controlledOpen ? openWorkspaces.has(workspace.id) : localOpen;
  const handleOpenChange = controlledOpen
    ? (next: boolean) => onWorkspaceOpenChange(workspace.id, next)
    : setLocalOpen;
  const controlledExpanded =
    expandedWorkspaces !== undefined && onWorkspaceExpandedChange !== undefined;
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = controlledExpanded ? expandedWorkspaces.has(workspace.id) : localExpanded;
  const handleExpandedChange = controlledExpanded
    ? (next: boolean) => onWorkspaceExpandedChange(workspace.id, next)
    : setLocalExpanded;
  const projectSelected = selected && !threadId;
  const visible = visibleThreads(threads, { expanded, threadId, pinnedThreadIds });
  const directActiveVisible =
    open && hasDirectActiveThread && visible.some((thread) => thread.id === threadId);
  const activeThreadVisible = open && (directActiveVisible || hasNestedActiveThread);
  const folderSelected = projectSelected || (containsThread && !activeThreadVisible);
  const activity = running || worktrees.some((group) => group.running);
  const showProjectActivity =
    activity && (!open || !visible.some((thread) => runningThreadIds.has(thread.id)));
  const visibleIds = new Set(visible.map((thread) => thread.id));
  const hiddenUnreadIds = open
    ? threads.filter((thread) => !visibleIds.has(thread.id)).map((thread) => thread.id)
    : [
        ...threads.map((thread) => thread.id),
        ...checkouts.flatMap((group) => group.threads.map((thread) => thread.id)),
      ];
  const projectUnreadKind = showProjectActivity
    ? undefined
    : pickPriorityUnreadKind(hiddenUnreadIds, unreadThreads, runningThreadIds);
  const worktree = workspace.kind === "worktree";

  useEffect(() => {
    if (!hasDirectActiveThread) {
      lastScrolledThreadRef.current = null;
      return;
    }
    if (sidebarCollapsed || !directActiveVisible || !threadId) return;
    if (lastScrolledThreadRef.current === threadId) return;
    lastScrolledThreadRef.current = threadId;
    activeThreadRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [hasDirectActiveThread, sidebarCollapsed, directActiveVisible, threadId]);

  return (
    <Collapsible open={open} onOpenChange={handleOpenChange} className="flex flex-col gap-px pb-px">
      <ProjectContextMenu
        workspace={workspace}
        name={name}
        archived={archived}
        editors={editors}
        onNew={onNew}
        onOpenTerminal={onOpenTerminal}
        onOpenTarget={onOpenTarget}
        onOverlay={onOverlay}
      >
        <div className="group/project relative">
          <CollapsibleTrigger
            variant="ghost"
            size="row-compact"
            selected={folderSelected}
            aria-current={projectSelected ? "page" : undefined}
            title={workspace.cwd}
          >
            {worktree ? (
              <GitBranch size={15} className="text-subtle" aria-hidden="true" />
            ) : open ? (
              <FolderOpen size={15} className="text-subtle" aria-hidden="true" />
            ) : (
              <FolderClosed size={15} className="text-subtle" aria-hidden="true" />
            )}
            <SlidingLabel text={name} />
            {showProjectActivity && (
              <span className="ml-auto group-focus-within/project:hidden group-hover/project:hidden">
                <RunningIndicator />
              </span>
            )}
            {projectUnreadKind && (
              <span className="ml-auto inline-flex shrink-0 items-center group-focus-within/project:hidden group-hover/project:hidden">
                {projectUnreadKind === "failed" ? (
                  <span
                    role="img"
                    data-project-unread="failed"
                    className="inline-flex items-center text-danger-text-600"
                    aria-label={t("navigation:threadItemStatus.unreadFailed")}
                    title={t("navigation:threadItemStatus.unreadFailed")}
                  >
                    <AlertCircle size={12} aria-hidden="true" />
                  </span>
                ) : (
                  <span
                    role="img"
                    data-project-unread="completed"
                    className="inline-block size-1.5 rounded-full bg-info-text-500 forced-colors:bg-[Highlight]"
                    aria-label={t("navigation:threadItemStatus.unread")}
                    title={t("navigation:threadItemStatus.unread")}
                  />
                )}
              </span>
            )}
            {onNew && (
              <span
                aria-hidden="true"
                className="hidden w-5 shrink-0 group-focus-within/project:block group-hover/project:block"
              />
            )}
          </CollapsibleTrigger>
          {onNew && (
            <span className="absolute inset-y-0 right-0.5 flex items-center opacity-0 transition-opacity duration-(--eta-duration-fast) group-focus-within/project:opacity-100 group-hover/project:opacity-100 motion-reduce:transition-none">
              <Button
                variant="ghost-muted"
                size="icon-tiny"
                aria-label={`${t("navigation:projectGroup.newChat")} · ${name}`}
                title={t("navigation:projectGroup.newChat")}
                onClick={() => onNew(workspace.id)}
              >
                <Plus size={15} aria-hidden="true" />
              </Button>
            </span>
          )}
        </div>
      </ProjectContextMenu>
      <CollapsibleContent className="flex flex-col gap-px">
        {visible.map((thread) => (
          <ThreadContextMenu key={thread.id} id={thread.id}>
            <Button
              ref={threadId === thread.id ? activeThreadRef : undefined}
              variant="ghost"
              size="row-compact"
              indent
              selected={threadId === thread.id}
              aria-current={threadId === thread.id ? "page" : undefined}
              title={thread.title}
              onClick={() => onSelect(thread.id)}
            >
              <SlidingLabel text={threadTitle(thread)} />
              <ThreadItemStatus
                running={runningThreadIds.has(thread.id)}
                activity={threadActivities?.get(thread.id)}
                scheduled={scheduledThreadIds.has(thread.id)}
                worktree={worktreeThreadIds.has(thread.id)}
                pinned={pinnedThreadIds?.has(thread.id) ?? false}
                unread={unreadThreads?.get(thread.id)}
              />
            </Button>
          </ThreadContextMenu>
        ))}
        {(expanded || visible.length < threads.length) &&
          threads.length > SIDEBAR_INITIAL_VISIBLE_THREADS && (
            <Button
              variant="ghost-muted"
              size="row-compact"
              indent
              aria-expanded={expanded}
              onClick={() => handleExpandedChange(!expanded)}
            >
              {expanded
                ? t("navigation:projectGroup.showLess")
                : t("navigation:projectGroup.showMore")}
            </Button>
          )}
        {!threads.length &&
          !checkouts.length &&
          (onNew && !archived ? (
            <Button
              variant="ghost-muted"
              size="row-compact"
              indent
              onClick={() => onNew(workspace.id)}
            >
              {t("navigation:projectGroup.startYourFirstChat")}
            </Button>
          ) : (
            <p className="py-2 pr-2 pl-8 text-xs/6 text-secondary">
              {t("navigation:projectGroup.noArchivedChats")}
            </p>
          ))}
        {checkouts.length > 0 && (
          <div className="pl-4">
            {checkouts.map((group) => (
              <ProjectGroup
                key={group.workspace.id}
                {...group}
                openWorkspaces={openWorkspaces}
                onWorkspaceOpenChange={onWorkspaceOpenChange}
                expandedWorkspaces={expandedWorkspaces}
                onWorkspaceExpandedChange={onWorkspaceExpandedChange}
                workspaceId={workspaceId}
                threadId={threadId}
                runningThreadIds={runningThreadIds}
                threadActivities={threadActivities}
                scheduledThreadIds={scheduledThreadIds}
                worktreeThreadIds={worktreeThreadIds}
                pinnedThreadIds={pinnedThreadIds}
                unreadThreads={unreadThreads}
                archived={archived}
                sidebarCollapsed={sidebarCollapsed}
                editors={editors}
                onSelect={onSelect}
                onNew={onNew}
                onOpenTerminal={onOpenTerminal}
                onOpenTarget={onOpenTarget}
                onOverlay={onOverlay}
              />
            ))}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
