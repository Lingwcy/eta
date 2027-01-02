import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { AlertCircle, Clock3, GitBranch, Pin } from "lucide-react";
import type { ThreadActivityDetail } from "@/agent/thread-activity";
import type { ThreadUnreadKind } from "@/agent/thread-unread";
import { ThreadActivityIndicator } from "./thread-activity-indicator";

/** Static badges stay compact while running threads show their live activity inside a spinner ring. */
export function ThreadItemStatus({
  running,
  activity,
  scheduled,
  worktree,
  pinned = false,
  unread,
}: {
  running: boolean;
  activity?: ThreadActivityDetail;
  scheduled: boolean;
  worktree: boolean;
  pinned?: boolean;
  unread?: ThreadUnreadKind;
}) {
  useTranslation();
  const showUnread = !running && unread !== undefined;
  if (!running && !scheduled && !worktree && !pinned && !showUnread) return null;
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
      {showUnread &&
        (unread === "failed" ? (
          <span
            role="img"
            data-thread-unread="failed"
            className="inline-flex items-center text-danger-text-600"
            aria-label={t("navigation:threadItemStatus.unreadFailed")}
            title={t("navigation:threadItemStatus.unreadFailed")}
          >
            <AlertCircle size={12} aria-hidden="true" />
          </span>
        ) : (
          <span
            role="img"
            data-thread-unread="completed"
            className="inline-block size-1.5 rounded-full bg-info-text-500 forced-colors:bg-[Highlight]"
            aria-label={t("navigation:threadItemStatus.unread")}
            title={t("navigation:threadItemStatus.unread")}
          />
        ))}
      {running && <ThreadActivityIndicator activity={activity} />}
    </span>
  );
}
