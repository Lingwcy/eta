import { localizedMessage } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t, currentFormatLocale } from "@/i18n";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { GitRepositoryInfo } from "@eta/core/shared/git";
import type { GitHubItem, GitHubKind, GitHubState } from "@eta/core/shared/github";
import type { GitHubClient } from "@/agent/github-client";
import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
} from "@/components/ui/menu";
import {
  CircleCheck,
  CircleDot,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  MoreHorizontal,
  RefreshCw,
} from "lucide-react";
import { InspectorToolbar } from "@/components/inspector/inspector-tabs";
import { Alert } from "@/components/ui/alert";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { ToastNotice } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

/** Row treatment matches the rest of Eta: compact type, one meta line, flat tonal hover. */
function GitHubRow({ kind, item }: { kind: GitHubKind; item: GitHubItem }) {
  useTranslation();
  const merged = item.state === "merged";
  const closed = item.state === "closed";
  const StateIcon =
    kind === "pulls"
      ? item.draft
        ? GitPullRequestDraft
        : merged
          ? GitMerge
          : closed
            ? GitPullRequestClosed
            : GitPullRequest
      : closed
        ? CircleCheck
        : CircleDot;
  const tone = item.draft
    ? "text-muted"
    : merged
      ? "text-violet-text-500"
      : closed
        ? "text-danger-text-500/80"
        : "text-success-text-600";
  const state = t(`inspector:githubPanel.state.${item.state}`);
  return (
    <article className="group flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.04]">
      <StateIcon size={14} className={cn("mt-0.5 shrink-0", tone)} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <a
          href={item.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`${item.title} · #${item.number} · ${state}`}
          className="flex min-w-0 items-baseline gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400/70"
        >
          <span className="line-clamp-2 min-w-0 flex-1 text-xs font-medium text-heading decoration-contrast/30 underline-offset-2 group-hover:underline">
            {item.title}
          </span>
          <span className="shrink-0 text-[11px] tabular-nums text-muted">#{item.number}</span>
        </a>
        <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-secondary">
          <span className="max-w-32 truncate">{item.author}</span>
          <span className="text-muted" aria-hidden="true">
            ·
          </span>
          <span className="tabular-nums">
            {new Date(item.updatedAt).toLocaleDateString(currentFormatLocale())}
          </span>
          {item.draft && (
            <span className="rounded-full bg-contrast/[0.08] px-1.5 py-px text-[10.5px] font-medium text-secondary">
              {t("inspector:githubPanel.draftBadge")}
            </span>
          )}
          {item.labels.map((label) => (
            <span
              key={label}
              className="max-w-32 truncate rounded-full bg-contrast/[0.045] px-1.5 py-px text-[10.5px] font-medium text-subtle"
            >
              {label}
            </span>
          ))}
        </p>
        {item.head && (
          <p className="mt-0.5 truncate font-mono text-[10.5px] text-subtle">
            {item.head}{" "}
            <span className="text-muted" aria-hidden="true">
              →
            </span>{" "}
            {item.base}
          </p>
        )}
      </div>
    </article>
  );
}

export function GitHubPanel({
  client,
  projectId,
  name,
  info,
  connected,
  active,
  onRefresh,
  onRemote,
}: {
  client: GitHubClient;
  projectId: string;
  name: string;
  info?: GitRepositoryInfo;
  connected: boolean;
  active: boolean;
  onRefresh: () => void;
  onRemote: (remote: string) => Promise<void>;
}) {
  useTranslation();
  const saved = client.filters.get(projectId);
  const [kind, setKind] = useState<GitHubKind>(saved?.kind ?? "pulls");
  const [filters, setFilters] = useState<Record<GitHubKind, GitHubState>>({
    pulls: "open",
    issues: "open",
  });
  const state = filters[kind];
  const selection = info?.status === "ready" ? info.github?.selection : undefined;
  const remotes = info?.status === "ready" ? info.remotes.filter((remote) => remote.github) : [];
  const key = JSON.stringify([
    projectId,
    info?.status === "ready" ? info.commonDir : "",
    selection,
    kind,
    state,
  ]);
  const view = useSyncExternalStore(client.subscribe, () => client.get(key));
  const [, setClock] = useState(0);
  useEffect(() => {
    const delay = (view.error?.retryAt ?? 0) - Date.now();
    if (delay <= 0) return;
    const timer = setTimeout(
      () => setClock((value) => value + 1),
      Math.min(delay + 1, 2_147_483_647),
    );
    return () => clearTimeout(timer);
  }, [view.error?.retryAt]);
  const query = { projectId, kind, state };
  const matches =
    !view.page ||
    (info?.status === "ready" &&
      selection &&
      view.page.repository.commonDir === info.commonDir &&
      view.page.repository.remote === selection.remote &&
      view.page.repository.owner === selection.owner &&
      view.page.repository.repo === selection.repo);
  const page = matches ? view.page : undefined;
  const checked = useRef<string | undefined>(undefined);
  const check =
    !matches || view.error?.code === "selection-required"
      ? JSON.stringify([key, view.page?.repository, view.error?.code, view.page?.fetchedAt])
      : undefined;
  useEffect(() => {
    if (active && check && checked.current !== check) {
      checked.current = check;
      onRefresh();
    }
  }, [active, check, onRefresh]);
  useEffect(() => {
    client.filters.set(projectId, { kind, state });
    client.filters.set(`${projectId}:${kind}`, { kind, state });
    if (active && selection && connected) void client.load(key, { projectId, kind, state });
  }, [client, projectId, key, kind, state, Boolean(selection), connected, active]);
  const limited = Boolean(view.error?.retryAt && view.error.retryAt > Date.now());
  return (
    <ScrollArea gutter="overlay" className="min-h-0 flex-1">
      <div className="flex flex-col gap-2 p-2">
        <InspectorToolbar>
          <Button
            variant="ghost"
            size="compact"
            selected={kind === "pulls"}
            aria-pressed={kind === "pulls"}
            onClick={() => setKind("pulls")}
          >
            <span className={kind === "pulls" ? "font-medium text-heading" : "text-muted"}>PR</span>
          </Button>
          <Button
            variant="ghost"
            size="compact"
            selected={kind === "issues"}
            aria-pressed={kind === "issues"}
            onClick={() => setKind("issues")}
          >
            <span className={kind === "issues" ? "font-medium text-heading" : "text-muted"}>
              Issues
            </span>
          </Button>
          <Menu>
            <MenuTrigger
              aria-label={t("inspector:githubPanel.githubListOptions")}
              render={<Button variant="ghost-muted" size="icon-tiny" />}
            >
              <MoreHorizontal size={14} aria-hidden="true" />
            </MenuTrigger>
            <MenuContent
              align="end"
              size="auto"
              aria-label={t("inspector:githubPanel.githubListOptions")}
            >
              <MenuGroup>
                <MenuGroupLabel>{t("inspector:githubPanel.githubStateFilter")}</MenuGroupLabel>
                <MenuRadioGroup
                  aria-label={t("inspector:githubPanel.githubStateFilter")}
                  value={state}
                  onValueChange={(next) =>
                    setFilters((current) => ({ ...current, [kind]: next as GitHubState }))
                  }
                >
                  <MenuRadioItem value="open">{t("inspector:githubPanel.open")}</MenuRadioItem>
                  <MenuRadioItem value="closed">
                    {t("inspector:githubPanel.closedFilter")}
                  </MenuRadioItem>
                  <MenuRadioItem value="all">{t("inspector:githubPanel.all")}</MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
              {remotes.length > 0 ? (
                <>
                  <MenuSeparator />
                  <MenuSubmenu>
                    <MenuSubmenuTrigger
                      aria-label={t("inspector:githubPanel.remote")}
                      disabled={!connected || view.loading}
                    >
                      <GitBranch aria-hidden="true" />
                      <span className="truncate">
                        {t("inspector:githubPanel.browseRepository")}
                      </span>
                      {selection && (
                        <span className="ml-auto max-w-20 truncate pl-2 text-[11px] text-muted group-data-highlighted:text-white/80">
                          {selection.remote}
                        </span>
                      )}
                    </MenuSubmenuTrigger>
                    <MenuContent submenu size="auto">
                      <MenuGroup>
                        <MenuGroupLabel>GitHub · {name}</MenuGroupLabel>
                        <MenuRadioGroup
                          value={selection?.remote ?? ""}
                          onValueChange={(remote) => void onRemote(remote)}
                        >
                          {remotes.map((remote) => (
                            <MenuRadioItem
                              key={remote.name}
                              value={remote.name}
                              disabled={!connected || view.loading}
                            >
                              {remote.name} · {remote.github!.owner}/{remote.github!.repo}
                            </MenuRadioItem>
                          ))}
                        </MenuRadioGroup>
                      </MenuGroup>
                    </MenuContent>
                  </MenuSubmenu>
                </>
              ) : (
                !selection && (
                  <>
                    <MenuSeparator />
                    <p className="px-2 py-1 text-[11px] text-subtle">
                      {t("inspector:githubPanel.chooseAGithubRepositoryToBrowse")}
                    </p>
                  </>
                )
              )}
              <MenuSeparator />
              <MenuItem
                disabled={!connected || view.loading || limited}
                onClick={() => {
                  onRefresh();
                  if (selection) void client.load(key, { ...query, refresh: true });
                }}
              >
                <RefreshCw aria-hidden="true" />
                {t("inspector:githubPanel.refresh")}
              </MenuItem>
              {page && (
                <>
                  <MenuSeparator />
                  <p className="truncate px-2 py-1 text-[11px] tabular-nums text-muted">
                    {page.identity.login
                      ? t("inspector:githubPanel.identity", { login: page.identity.login })
                      : t("inspector:githubPanel.anonymousAccessSignInWithGithubCli")}{" "}
                    · {new Date(page.fetchedAt).toLocaleTimeString(currentFormatLocale())}
                    {page.stale || !connected ? t("inspector:githubPanel.stale") : ""}
                  </p>
                </>
              )}
            </MenuContent>
          </Menu>
        </InspectorToolbar>
        {!connected && (
          <Alert tone="warning" size="compact">
            {t("inspector:githubPanel.botIsDisconnectedTheCacheMayBe")}
          </Alert>
        )}
        {view.loading && !page && (
          <p
            role="status"
            className="flex items-center justify-center gap-2 py-8 text-xs text-subtle"
          >
            <Spinner size="xs" />
            <span>{t("inspector:githubPanel.readingGithub")}</span>
          </p>
        )}
        {view.loading && page && (
          <p role="status" className="flex items-center gap-1.5 px-2 pt-0.5 text-[11px] text-muted">
            <Spinner size="xs" />
            <span>{t("inspector:githubPanel.readingGithub")}</span>
          </p>
        )}
        <ToastNotice
          title={localizedMessage("inspector:githubPanel.theGithubRequestCouldNotBeCompleted")}
          message={
            view.error &&
            `${view.error.message}${view.error.retryAt ? t("inspector:githubPanel.retryAfter", { value1: new Date(view.error.retryAt).toLocaleString(currentFormatLocale()) }) : ""}`
          }
        />
        {page && (
          <>
            {!page.items.length && (
              <p className="py-8 text-center text-xs text-subtle">
                {t("inspector:githubPanel.empty", {
                  state: t(`inspector:githubPanel.state.${state}`),
                  kind: kind === "pulls" ? "PR" : "Issues",
                  more: page.nextCursor
                    ? t("inspector:githubPanel.morePagesMayStillBeAvailable")
                    : "",
                })}
              </p>
            )}
            <div className="flex flex-col gap-0.5">
              {page.items.map((item) => (
                <GitHubRow key={item.number} kind={kind} item={item} />
              ))}
            </div>
            {page.nextCursor && (
              <div className="flex justify-center pt-1">
                <Button
                  variant="ghost-muted"
                  size="compact"
                  disabled={!connected || view.loading || limited}
                  onClick={() =>
                    void client.load(key, { ...query, cursor: page!.nextCursor }, true)
                  }
                >
                  {view.loading && <Spinner size="xs" />}
                  {t("inspector:githubPanel.loadMore")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </ScrollArea>
  );
}
