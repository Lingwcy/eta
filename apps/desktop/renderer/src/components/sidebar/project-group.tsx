import { threadTitle } from "@/i18n/thread-title";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { ThreadContextMenu } from "../threads/thread-actions";
import { useEffect, useRef } from "react";
import { FolderClosed, FolderOpen } from "lucide-react";
import { RunningIndicator } from "@/components/ui/running-indicator";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import { SIDEBAR_INITIAL_VISIBLE_THREADS } from "./project-expansion";
import { ThreadItemStatus } from "./thread-item-status";
import { SlidingLabel } from "./sliding-label";

interface Props {
  name: string;
  workspace: DesktopLibrary["workspaces"][number];
  threads: DesktopLibrary["threads"];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  selected: boolean;
  threadId: string | null;
  running: boolean;
  runningThreadIds: ReadonlySet<string>;
  scheduledThreadIds: ReadonlySet<string>;
  worktreeThreadIds: ReadonlySet<string>;
  archived: boolean;
  sidebarCollapsed?: boolean;
  onSelect: (id: string) => void;
}
export function ProjectGroup({
  name,
  workspace,
  threads,
  open,
  onOpenChange,
  expanded,
  onExpandedChange,
  selected,
  threadId,
  running,
  runningThreadIds,
  scheduledThreadIds,
  worktreeThreadIds,
  archived,
  sidebarCollapsed = false,
  onSelect,
}: Props) {
  useTranslation();
  const activeThreadRef = useRef<HTMLButtonElement>(null);
  const lastScrolledThreadRef = useRef<string | null>(null);
  const showAll = expanded;
  const projectSelected = selected && !threadId;
  const visibleThreads = showAll ? threads : threads.slice(0, SIDEBAR_INITIAL_VISIBLE_THREADS);
  const hasActiveThread = Boolean(threadId && threads.some((thread) => thread.id === threadId));
  const activeThreadVisible = open && visibleThreads.some((thread) => thread.id === threadId);
  const folderSelected = projectSelected || (hasActiveThread && !activeThreadVisible);
  const showProjectActivity =
    running && (!open || !visibleThreads.some((thread) => runningThreadIds.has(thread.id)));

  useEffect(() => {
    if (!hasActiveThread) {
      lastScrolledThreadRef.current = null;
      return;
    }
    if (sidebarCollapsed || !activeThreadVisible || !threadId) return;
    if (lastScrolledThreadRef.current === threadId) return;
    lastScrolledThreadRef.current = threadId;
    activeThreadRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [hasActiveThread, sidebarCollapsed, activeThreadVisible, threadId]);

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="mb-2 flex flex-col gap-0.5">
      <CollapsibleTrigger
        variant="ghost"
        size="row-compact"
        selected={folderSelected}
        aria-current={projectSelected ? "page" : undefined}
        title={workspace.cwd}
      >
        {open ? (
          <FolderOpen size={18} aria-hidden="true" />
        ) : (
          <FolderClosed size={18} aria-hidden="true" />
        )}
        <SlidingLabel text={name} />
        {showProjectActivity && (
          <span className="ml-auto">
            <RunningIndicator />
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-0.5">
        {visibleThreads.map((thread) => (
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
                scheduled={scheduledThreadIds.has(thread.id)}
                worktree={worktreeThreadIds.has(thread.id)}
              />
            </Button>
          </ThreadContextMenu>
        ))}
        {threads.length > SIDEBAR_INITIAL_VISIBLE_THREADS && (
          <Button
            variant="ghost"
            size="row-compact"
            indent
            aria-expanded={showAll}
            onClick={() => onExpandedChange(!showAll)}
          >
            {showAll
              ? t("navigation:projectGroup.showLess")
              : t("navigation:projectGroup.showMore")}
          </Button>
        )}
        {selected && !threads.length && (
          <p className="py-2 pr-2 pl-8 text-xs/6 text-secondary">
            {archived
              ? t("navigation:projectGroup.noArchivedChats")
              : t("navigation:projectGroup.startYourFirstChat")}
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
