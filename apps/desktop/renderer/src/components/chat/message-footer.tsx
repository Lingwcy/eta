import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Clock, Copy, Folder, GitBranch, GitFork } from "lucide-react";
import type { Usage } from "@earendil-works/pi-ai";
import type { GitRepositoryInfo } from "@eta/core/shared/git";
import { currentFormatLocale, t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import type { ForkConversationMode } from "@/agent/fork-thread";
import { MessageUsage } from "./message-usage";

const MIN_WALL_CLOCK_MS = 946_684_800_000; // 2000-01-01T00:00:00Z

export interface MessageForkAction {
  readonly workspaceId?: string;
  readonly projectId?: string;
  readonly isSsh?: boolean;
  readonly disabled?: boolean;
  readonly onFork: (mode: ForkConversationMode, atEntryId?: number) => Promise<void> | void;
}

/** Formats elapsed task duration into a compact, calm label (`<1s`, `2.4s`, `14s`, `1m 23s`, `1h 5m`). */
export function formatTaskDuration(durationMs: number): string | undefined {
  if (!Number.isFinite(durationMs) || durationMs < 0) return undefined;
  if (durationMs < 100) return "<1s";
  if (durationMs < 10_000) return `${(durationMs / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(durationMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

function formatCompletionTime(completedAt?: number): string | undefined {
  if (completedAt === undefined || !Number.isFinite(completedAt) || completedAt < MIN_WALL_CLOCK_MS)
    return undefined;
  try {
    return new Intl.DateTimeFormat(currentFormatLocale(), {
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(completedAt));
  } catch {
    return undefined;
  }
}

export function MessageFooter({
  text,
  usage,
  durationMs,
  completedAt,
  entryId,
  fork,
}: {
  text: string;
  usage: Usage;
  durationMs?: number;
  completedAt?: number;
  entryId?: number;
  fork?: MessageForkAction;
}) {
  useTranslation();
  const [copied, setCopied] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [forking, setForking] = useState(false);
  const [repoInfo, setRepoInfo] = useState<GitRepositoryInfo>();
  const [repoCheckedWorkspace, setRepoCheckedWorkspace] = useState<string>();
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const canCheckWorktree = Boolean(
    fork &&
    !fork.isSsh &&
    fork.projectId &&
    fork.workspaceId &&
    typeof window.eta?.gitRepository === "function",
  );

  useEffect(() => {
    if (!forkOpen || !canCheckWorktree || !fork?.workspaceId) return;
    let cancelled = false;
    const workspaceId = fork.workspaceId;
    void window.eta
      .gitRepository(workspaceId)
      .then((info) => {
        if (!cancelled) {
          setRepoInfo(info);
          setRepoCheckedWorkspace(workspaceId);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRepoInfo(undefined);
          setRepoCheckedWorkspace(workspaceId);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [forkOpen, canCheckWorktree, fork?.workspaceId]);

  const handleCopy = () => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };

  const worktreeUnavailableReason = (() => {
    if (!fork) return undefined;
    if (fork.isSsh) return t("chat:messageFooter.worktreeUnavailableSsh");
    if (!fork.projectId || !fork.workspaceId)
      return t("chat:messageFooter.worktreeUnavailableNoProject");
    if (repoCheckedWorkspace === fork.workspaceId) {
      if (!repoInfo || repoInfo.status === "not-repository")
        return t("chat:messageFooter.worktreeUnavailableNotGit");
      if (repoInfo.status === "unavailable") return repoInfo.message;
      if (repoInfo.head.kind === "unborn")
        return t("chat:messageFooter.worktreeUnavailableNoCommits");
    }
    return undefined;
  })();

  const checkingWorktree = Boolean(canCheckWorktree && repoCheckedWorkspace !== fork?.workspaceId);
  const worktreeDisabled =
    forking || Boolean(fork?.disabled) || Boolean(worktreeUnavailableReason) || checkingWorktree;

  const runFork = (mode: ForkConversationMode) => {
    if (!fork || forking || fork.disabled) return;
    setForkOpen(false);
    setForking(true);
    void Promise.resolve(fork.onFork(mode, entryId)).finally(() => setForking(false));
  };

  const durationLabel =
    durationMs !== undefined && durationMs > 0 ? formatTaskDuration(durationMs) : undefined;
  const completedTime = formatCompletionTime(completedAt);
  const durationTooltip = durationLabel
    ? completedTime
      ? t("chat:messageFooter.taskDurationWithTime", {
          duration: durationLabel,
          time: completedTime,
        })
      : t("chat:messageFooter.taskDurationDetail", { duration: durationLabel })
    : undefined;

  return (
    <div
      data-chat-find-ignore
      aria-label={t("chat:messageFooter.responseActions")}
      className="flex select-none flex-wrap items-center gap-x-3 gap-y-1 text-[11px]/4 text-muted tabular-nums"
    >
      <div className="-ml-1 flex items-center gap-0.5">
        {text && (
          <Tooltip content={copied ? t("chat:messageFooter.copied") : t("chat:messageFooter.copy")}>
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              onClick={handleCopy}
              aria-label={copied ? t("chat:messageFooter.copied") : t("chat:messageFooter.copy")}
            >
              {copied ? (
                <Check size={13} className="text-success-text-600" aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
            </Button>
          </Tooltip>
        )}
        {fork && (
          <Popover open={forkOpen} onOpenChange={setForkOpen}>
            <Tooltip content={t("chat:messageFooter.forkConversation")}>
              <PopoverTrigger
                disabled={forking || fork.disabled}
                aria-label={t("chat:messageFooter.forkConversation")}
                render={<Button variant="ghost-muted" size="icon-tiny" selected={forkOpen} />}
              >
                {forking ? <Spinner size="xs" /> : <GitFork size={13} aria-hidden="true" />}
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent
              variant="menu"
              side="top"
              aria-label={t("chat:messageFooter.forkOptions")}
            >
              <Button
                variant="menu"
                size="menu-item"
                disabled={forking || fork.disabled}
                onClick={() => runFork("current")}
              >
                <Folder size={14} aria-hidden="true" />
                {t("chat:messageFooter.forkInCurrentFolder")}
              </Button>
              <Button
                variant="menu"
                size="menu-item"
                disabled={worktreeDisabled}
                title={worktreeUnavailableReason}
                onClick={() => runFork("worktree")}
              >
                <GitBranch size={14} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">
                  {t("chat:messageFooter.forkInNewWorktree")}
                </span>
                {checkingWorktree && <Spinner size="xs" />}
              </Button>
            </PopoverContent>
          </Popover>
        )}
      </div>
      {durationLabel && durationTooltip && (
        <Tooltip
          content={<span className="block max-w-xs select-none leading-5">{durationTooltip}</span>}
        >
          <span
            tabIndex={0}
            aria-label={`${t("chat:messageFooter.taskDuration")}: ${durationLabel}`}
            className="inline-flex cursor-default items-center gap-1 rounded-sm outline-none transition-colors duration-(--eta-duration-fast) hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400"
          >
            <Clock size={12} aria-hidden="true" />
            <span>{durationLabel}</span>
          </span>
        </Tooltip>
      )}
      <MessageUsage usage={usage} />
    </div>
  );
}
