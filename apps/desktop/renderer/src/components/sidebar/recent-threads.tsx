import { threadTitle } from "@/i18n/thread-title";
import { useTranslation } from "react-i18next";
import { Pin } from "lucide-react";
import { t } from "@/i18n";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { ThreadVisit } from "@/agent/thread-recents";
import { sortThreadsWithPins } from "@/agent/thread-pins";
import type { ThreadActivityDetail } from "@/agent/thread-activity";
import type { ThreadUnreadKind } from "@/agent/thread-unread";
import { threadProjectId } from "@eta/core/shared/thread-project";
import { Button } from "@/components/ui/button";
import { ThreadContextMenu } from "../threads/thread-actions";
import { ThreadItemStatus } from "./thread-item-status";
import { scheduleTime } from "../schedules/format";

export function recentDay(time: number, now: number) {
  const date = new Date(time);
  const today = new Date(now);
  const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  const distance = (day(today) - day(date)) / 86400_000;
  return distance === 0
    ? t("navigation:recentThreads.today")
    : distance === 1
      ? t("navigation:recentThreads.yesterday")
      : t("navigation:recentThreads.earlier");
}

export function RecentThreads({
  library,
  visits,
  previews,
  archived,
  selected,
  running,
  threadActivities,
  scheduled,
  worktrees,
  pinned,
  pinnedOrder,
  unreadThreads,
  onSelect,
}: {
  library: DesktopLibrary | null;
  visits: readonly ThreadVisit[];
  previews?: ReadonlyMap<string, string>;
  archived: boolean;
  selected: string | null;
  running: ReadonlySet<string>;
  threadActivities?: ReadonlyMap<string, ThreadActivityDetail>;
  scheduled: ReadonlySet<string>;
  worktrees: ReadonlySet<string>;
  pinned?: ReadonlySet<string>;
  pinnedOrder?: ReadonlyMap<string, number>;
  unreadThreads?: ReadonlyMap<string, ThreadUnreadKind>;
  onSelect: (id: string) => void;
}) {
  useTranslation();
  const threads = new Map(library?.threads.map((thread) => [thread.id, thread]));
  const projects = new Map(library?.projects.map((project) => [project.id, project.name]));
  const visitsByThreadId = new Map(visits.map((visit) => [visit.threadId, visit]));
  const pinnedRows =
    pinned && pinned.size > 0
      ? sortThreadsWithPins(
          (library?.threads ?? []).filter(
            (thread) => pinned.has(thread.id) && (thread.archivedAt !== undefined) === archived,
          ),
          pinnedOrder,
        ).map((thread) => ({ thread, visit: visitsByThreadId.get(thread.id) }))
      : [];
  const pinnedRowIds = new Set(pinnedRows.map(({ thread }) => thread.id));
  const rows = visits.flatMap((visit) => {
    if (pinnedRowIds.has(visit.threadId)) return [];
    const thread = threads.get(visit.threadId);
    return thread && (thread.archivedAt !== undefined) === archived ? [{ visit, thread }] : [];
  });
  const now = Date.now();
  const renderRow = (thread: DesktopLibrary["threads"][number], visit?: ThreadVisit) => (
    <ThreadContextMenu key={thread.id} id={thread.id}>
      <Button
        variant="ghost"
        size="row-sm"
        selected={selected === thread.id}
        aria-current={selected === thread.id ? "page" : undefined}
        title={thread.title}
        onClick={() => onSelect(thread.id)}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={`min-w-0 flex-1 truncate ${selected === thread.id ? "font-medium text-heading" : ""}`}
            >
              {threadTitle(thread)}
            </span>
            <span className="max-w-20 truncate text-[11px] text-muted">
              {thread.ssh
                ? `SSH · ${thread.ssh.label ?? thread.ssh.target}`
                : (projects.get(threadProjectId(thread, library!) ?? "") ??
                  t("navigation:recentThreads.ungrouped"))}
            </span>
            <ThreadItemStatus
              running={running.has(thread.id)}
              activity={threadActivities?.get(thread.id)}
              scheduled={scheduled.has(thread.id)}
              worktree={worktrees.has(thread.id)}
              pinned={pinned?.has(thread.id) ?? false}
              unread={unreadThreads?.get(thread.id)}
            />
          </span>
          {(previews?.get(thread.id) || visit) && (
            <span className="line-clamp-2 text-[11.5px]/4 text-subtle tabular-nums">
              {previews?.get(thread.id) || scheduleTime(visit!.visitedAt)}
            </span>
          )}
        </span>
      </Button>
    </ThreadContextMenu>
  );
  return (
    <div>
      {pinnedRows.length > 0 && (
        <section>
          <p className="flex items-center gap-1 px-2 pt-2.5 pb-1 text-[11px] font-medium text-muted">
            <Pin size={11} className="shrink-0" aria-hidden="true" />
            <span>{t("navigation:recentThreads.pinned")}</span>
          </p>
          <div className="flex flex-col gap-0.5">
            {pinnedRows.map(({ thread, visit }) => renderRow(thread, visit))}
          </div>
        </section>
      )}
      {[
        t("navigation:recentThreads.today"),
        t("navigation:recentThreads.yesterday"),
        t("navigation:recentThreads.earlier"),
      ].map((day, index) => {
        const group = rows.filter(({ visit }) => recentDay(visit.visitedAt, now) === day);
        if (!group.length) return null;
        return (
          <section key={index}>
            <p className="px-2 pt-2.5 pb-1 text-[11px] font-medium text-muted">{day}</p>
            <div className="flex flex-col gap-0.5">
              {group.map(({ visit, thread }) => renderRow(thread, visit))}
            </div>
          </section>
        );
      })}
      {!pinnedRows.length && !rows.length && (
        <p className="px-2 py-3 text-xs text-secondary">
          {t("navigation:recentThreads.sentMessagesWillAppearHere")}
        </p>
      )}
    </div>
  );
}
