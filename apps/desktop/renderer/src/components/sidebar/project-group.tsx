import { threadTitle } from "@/i18n/thread-title";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { ThreadContextMenu } from "../threads/thread-actions";
import { useState } from "react";
import { FolderClosed, FolderOpen, GitBranch, Plus } from "lucide-react";
import { RunningIndicator } from "@/components/ui/running-indicator";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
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
  scheduledThreadIds: ReadonlySet<string>;
  worktreeThreadIds: ReadonlySet<string>;
  archived: boolean;
  onSelect: (id: string) => void;
  onNew?: (workspaceId: string) => void;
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
  scheduledThreadIds,
  worktreeThreadIds,
  archived,
  onSelect,
  onNew,
}: Props) {
  useTranslation();
  const checkouts = worktrees.filter((group) => group.threads.length);
  const selected =
    workspaceId === workspace.id || worktrees.some((group) => group.workspace.id === workspaceId);
  const containsThread = [{ threads }, ...checkouts].some((group) =>
    group.threads.some((thread) => thread.id === threadId),
  );
  const location = containsThread ? threadId : undefined;
  const [open, setOpen] = useState(containsThread);
  const [expanded, setExpanded] = useState(false);
  // Moving to a chat reveals it once; collapsing the project afterwards is respected.
  const [revealed, setRevealed] = useState(location);
  if (location !== revealed) {
    setRevealed(location);
    if (location) setOpen(true);
  }
  const projectSelected = selected && !threadId;
  const visible = visibleThreads(threads, { expanded, threadId });
  const activity = running || worktrees.some((group) => group.running);
  const showProjectActivity =
    activity && (!open || !visible.some((thread) => runningThreadIds.has(thread.id)));
  const worktree = workspace.kind === "worktree";
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-px pb-px">
      <div className="group/project relative">
        <CollapsibleTrigger
          variant="ghost"
          size="row-compact"
          selected={projectSelected}
          aria-current={projectSelected ? "page" : undefined}
          title={workspace.cwd}
        >
          {worktree ? (
            <GitBranch size={15} className="text-subtle" aria-hidden="true" />
          ) : open ? (
            <FolderOpen size={16} className="text-subtle" aria-hidden="true" />
          ) : (
            <FolderClosed size={16} className="text-subtle" aria-hidden="true" />
          )}
          <SlidingLabel text={name} />
          {showProjectActivity && (
            <span className="ml-auto group-focus-within/project:hidden group-hover/project:hidden">
              <RunningIndicator />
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
          <span className="absolute inset-y-0 right-0.5 flex items-center opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100">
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
      <CollapsibleContent className="flex flex-col gap-px">
        {visible.map((thread) => (
          <ThreadContextMenu key={thread.id} id={thread.id}>
            <Button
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
                scheduled={scheduledThreadIds.has(thread.id)}
                worktree={worktreeThreadIds.has(thread.id)}
              />
            </Button>
          </ThreadContextMenu>
        ))}
        {threads.length > 5 && (
          <Button
            variant="ghost-muted"
            size="row-compact"
            indent
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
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
                workspaceId={workspaceId}
                threadId={threadId}
                runningThreadIds={runningThreadIds}
                scheduledThreadIds={scheduledThreadIds}
                worktreeThreadIds={worktreeThreadIds}
                archived={archived}
                onSelect={onSelect}
                onNew={onNew}
              />
            ))}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
