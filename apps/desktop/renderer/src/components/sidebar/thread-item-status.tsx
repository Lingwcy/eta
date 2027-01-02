import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Clock3, GitBranch, Pin } from "lucide-react";
import type { ThreadActivityDetail } from "@/agent/thread-activity";
import { ThreadActivityIndicator } from "./thread-activity-indicator";

/** Static badges stay compact while running threads show their live activity inside a spinner ring. */
export function ThreadItemStatus({
  running,
  activity,
  scheduled,
  worktree,
  pinned = false,
}: {
  running: boolean;
  activity?: ThreadActivityDetail;
  scheduled: boolean;
  worktree: boolean;
  pinned?: boolean;
}) {
  useTranslation();
  if (!running && !scheduled && !worktree && !pinned) return null;
  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-subtle">
      {pinned && (
        <span
          role="img"
          aria-label={t("navigation:threadItemStatus.pinned")}
          title={t("navigation:threadItemStatus.pinned")}
        >
          <Pin size={12} aria-hidden="true" />
        </span>
      )}
      {scheduled && (
        <span
          role="img"
          aria-label={t("navigation:threadItemStatus.hasScheduledTasks")}
          title={t("navigation:threadItemStatus.hasScheduledTasks")}
        >
          <Clock3 size={13} aria-hidden="true" />
        </span>
      )}
      {worktree && (
        <span
          role="img"
          aria-label={t("navigation:threadItemStatus.usesAWorktree")}
          title={t("navigation:threadItemStatus.usesAWorktree")}
        >
          <GitBranch size={13} aria-hidden="true" />
        </span>
      )}
      {running && <ThreadActivityIndicator activity={activity} />}
    </span>
  );
}
