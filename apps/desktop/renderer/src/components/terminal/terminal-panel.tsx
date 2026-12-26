import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ChevronDown,
  Folder,
  GitBranch,
  Home,
  MessageSquarePlus,
  Plus,
  RotateCw,
  Search,
  Server,
  SquareTerminal,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import type { SshBinding, SshDiscoverySnapshot } from "@eta/core/shared/ssh";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import { isCloudId } from "../../../../src/shared/bot.ts";
import type { ConversationTab } from "@/agent/desktop-tabs";
import {
  formatSshLabel,
  pathBasename,
  type CreateTerminalOverride,
  type TerminalController,
  type TerminalSessionRecord,
} from "@/agent/use-terminal";
import { InspectorToolbar } from "@/components/inspector/inspector-tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { withRippleHandlers } from "@/components/ui/ripple";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { renderMessage } from "@/i18n/messages";
import { cn } from "@/lib/utils";
import { TerminalView } from "./terminal-view";

interface LaunchOption {
  readonly key: string;
  readonly group: "local" | "workspace" | "ssh";
  readonly label: string;
  readonly detail?: string;
  readonly isWorktree?: boolean;
  readonly override: CreateTerminalOverride;
}

export function formatTerminalContextSnippet(label: string, selection: string): string {
  const normalized = selection.replace(/\r\n/g, "\n").trimEnd();
  const fence = normalized.includes("```") ? "````" : "```";
  return `${t("terminal:context.fromTerminal", { label })}\n${fence}terminal\n${normalized}\n${fence}`;
}

function exitStatusLabel(session: TerminalSessionRecord): string {
  if (session.exitCode !== undefined && session.exitCode !== null) {
    return t("terminal:drawer.exitedWithCode", { code: session.exitCode });
  }
  return t("terminal:drawer.exited");
}

function SessionPill({
  session,
  selected,
  active,
  onSelect,
  onClose,
}: {
  readonly session: TerminalSessionRecord;
  readonly selected: boolean;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
}) {
  const ripple = withRippleHandlers("subtle", {});
  const isSsh = session.target.kind === "ssh" || session.info?.targetKind === "ssh";
  return (
    <div
      className={cn(
        "group flex h-6 max-w-40 shrink-0 items-center rounded-md text-xs transition-colors duration-(--eta-duration-fast)",
        selected
          ? "bg-contrast/[0.07] text-heading"
          : "text-subtle hover:bg-contrast/[0.045] hover:text-heading",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        title={session.info?.cwd ?? session.info?.sshTarget ?? session.targetLabel}
        onClick={onSelect}
        className="eta-press-motion relative flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-l-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400"
        {...ripple}
      >
        {session.status === "starting" ? (
          <Spinner size="xs" active={active} />
        ) : session.status === "exited" ? (
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning-text-500" />
        ) : session.status === "error" ? (
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-danger-fill-500" />
        ) : isSsh ? (
          <Server size={12} className="shrink-0 text-muted" aria-hidden="true" />
        ) : session.isWorktree ? (
          <GitBranch size={12} className="shrink-0 text-muted" aria-hidden="true" />
        ) : (
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full transition-colors",
              selected ? "bg-success-text-500" : "bg-muted/50",
            )}
          />
        )}
        <span className={cn("truncate", selected && "font-medium")}>{session.title}</span>
      </button>
      <button
        type="button"
        aria-label={t("terminal:drawer.closeSession", { title: session.title })}
        onClick={onClose}
        className={cn(
          "mr-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted outline-none transition-opacity duration-(--eta-duration-fast) hover:bg-contrast/[0.08] hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400",
          selected
            ? "opacity-70 hover:opacity-100"
            : "opacity-0 group-hover:opacity-75 focus:opacity-100",
        )}
      >
        <X size={11} aria-hidden="true" />
      </button>
    </div>
  );
}

export interface TerminalPanelProps {
  readonly terminal: TerminalController;
  readonly activeTab: ConversationTab;
  readonly library: DesktopLibrary | null;
  readonly active: boolean;
  readonly onAddToChat: (tabId: string, snippet: string) => void;
}

export function TerminalPanel({
  terminal,
  activeTab,
  library,
  active,
  onAddToChat,
}: TerminalPanelProps) {
  useTranslation();
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [sshSnapshot, setSshSnapshot] = useState<SshDiscoverySnapshot | null>(null);
  const [sshLoading, setSshLoading] = useState(false);
  const [selections, setSelections] = useState<ReadonlyMap<string, string>>(() => new Map());

  const activeTabId = activeTab.id;
  const tabSessions = useMemo(
    () => terminal.sessionsByTab.get(activeTabId) ?? [],
    [activeTabId, terminal.sessionsByTab],
  );
  const activeSessionId = terminal.activeSessionByTab.get(activeTabId) ?? tabSessions[0]?.id;
  const activeSession = tabSessions.find((session) => session.id === activeSessionId);

  const allSessions = useMemo(() => {
    const list: TerminalSessionRecord[] = [];
    for (const entries of terminal.sessionsByTab.values()) {
      for (const entry of entries) list.push(entry);
    }
    return list;
  }, [terminal.sessionsByTab]);

  // Close inline search and launcher popover when switching sessions or hiding panel.
  useEffect(() => {
    setSearchOpen(false);
    setMenuOpen(false);
  }, [activeSessionId, active]);

  // Lazily scan discovered SSH hosts when the target launcher menu opens.
  useEffect(() => {
    if (!menuOpen) {
      setQuery("");
      return;
    }
    if (typeof window.eta?.sshSnapshot !== "function") return;
    let cancelled = false;
    setSshLoading(true);
    void window.eta
      .sshSnapshot(library?.settings?.sshConfigPath ?? undefined)
      .then((snapshot) => {
        if (!cancelled) setSshSnapshot(snapshot);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSshLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [menuOpen, library?.settings?.sshConfigPath]);

  const launchOptions = useMemo<LaunchOption[]>(() => {
    const items: LaunchOption[] = [
      {
        key: "local-home",
        group: "local",
        label: t("terminal:sidebar.localHome"),
        detail: "~",
        override: {
          target: { kind: "local-home" },
          targetLabel: t("terminal:drawer.localHome"),
        },
      },
    ];

    for (const workspace of library?.workspaces ?? []) {
      if (workspace.kind === "temporary" || isCloudId(workspace.id)) continue;
      const project = library?.projects.find((entry) => entry.id === workspace.projectId);
      const isWorktree = workspace.kind === "worktree";
      const base = pathBasename(workspace.cwd);
      const label = isWorktree ? base : project?.name || base || workspace.cwd;
      items.push({
        key: `ws:${workspace.id}`,
        group: "workspace",
        label,
        detail: isWorktree && project?.name ? project.name : undefined,
        isWorktree,
        override: {
          target: { kind: "workspace", workspaceId: workspace.id },
          targetLabel: label,
          ...(isWorktree ? { isWorktree: true } : {}),
        },
      });
    }

    const seenSsh = new Set<string>();
    const addSsh = (binding: SshBinding) => {
      const dedupeKey = `${binding.user ?? ""}@${binding.target}:${binding.port ?? ""}`;
      if (seenSsh.has(dedupeKey)) return;
      seenSsh.add(dedupeKey);
      const label = formatSshLabel(binding);
      items.push({
        key: `ssh:${dedupeKey}`,
        group: "ssh",
        label,
        detail: binding.host && binding.host !== label ? binding.host : undefined,
        override: {
          target: { kind: "ssh", binding },
          targetLabel: label,
        },
      });
    };

    for (const thread of library?.threads ?? []) {
      if (thread.ssh) addSsh(thread.ssh);
    }
    for (const host of sshSnapshot?.targets ?? []) {
      addSsh({
        target: host.target,
        label: host.label || host.alias,
        ...(host.host ? { host: host.host } : {}),
        ...(host.user ? { user: host.user } : {}),
        ...(host.port ? { port: host.port } : {}),
        ...(host.identityFiles[0] ? { identityFile: host.identityFiles[0] } : {}),
        ...(host.proxyJump ? { proxyJump: host.proxyJump } : {}),
        ...(host.configFile ? { configFile: host.configFile } : {}),
        source: "ssh-config",
      });
    }

    return items;
  }, [library, sshSnapshot]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return launchOptions;
    return launchOptions.filter(
      (item) =>
        item.label.toLowerCase().includes(q) || (item.detail?.toLowerCase().includes(q) ?? false),
    );
  }, [launchOptions, query]);

  const localItems = filteredOptions.filter((item) => item.group === "local");
  const workspaceItems = filteredOptions.filter((item) => item.group === "workspace");
  const sshItems = filteredOptions.filter((item) => item.group === "ssh");
  const showMenuSearch = launchOptions.length > 6;

  const handleSelectionChange = useCallback((terminalId: string, text: string) => {
    setSelections((previous) => {
      const current = previous.get(terminalId) ?? "";
      if (current === text) return previous;
      const next = new Map(previous);
      if (text) next.set(terminalId, text);
      else next.delete(terminalId);
      return next;
    });
  }, []);

  const activeSelection = activeSession ? (selections.get(activeSession.id) ?? "") : "";
  const hasSelection = activeSelection.trim().length > 0;

  const handleAddToChat = () => {
    if (!activeSession || !hasSelection) return;
    const label = activeSession.title || activeSession.targetLabel;
    onAddToChat(activeTabId, formatTerminalContextSnippet(label, activeSelection));
  };

  const handleCreateSession = () => {
    const resolved = terminal.resolvedActiveTarget;
    if (resolved && resolved.kind !== "ready") {
      terminal.createSession(activeTabId, {
        target: { kind: "local-home" },
        targetLabel: t("terminal:drawer.localHome"),
      });
      return;
    }
    terminal.createSession(activeTabId);
  };

  const handleLaunchOverride = (override: CreateTerminalOverride) => {
    setMenuOpen(false);
    terminal.createSession(activeTabId, override);
  };

  const resolvedTarget = terminal.resolvedActiveTarget;
  const contextIsSsh =
    activeSession?.target.kind === "ssh" || activeSession?.info?.targetKind === "ssh";
  const contextLabel = activeSession
    ? contextIsSsh
      ? t("terminal:drawer.sshPrefix", {
          target: activeSession.info?.sshTarget ?? activeSession.targetLabel,
        })
      : activeSession.targetLabel
    : resolvedTarget?.targetLabel;
  const contextTooltip = activeSession?.info?.cwd ?? activeSession?.info?.sshTarget ?? contextLabel;
  const showFallbackWarning = Boolean(activeSession?.info?.fallbackHome);
  const showRestart = activeSession?.status === "exited" || activeSession?.status === "error";
  const errorText = activeSession?.error
    ? (renderMessage(activeSession.error) ?? t("terminal:drawer.startFailed"))
    : t("terminal:drawer.startFailed");

  const noticeKind =
    tabSessions.length === 0 && resolvedTarget && resolvedTarget.kind !== "ready"
      ? resolvedTarget.kind
      : undefined;

  return (
    <div
      id="terminal-panel"
      aria-label={t("terminal:drawer.regionLabel")}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Shared Inspector 32px top toolbar: borderless session tabs + adjacent launcher */}
      <InspectorToolbar>
        <div className="flex min-w-0 items-center gap-0.5">
          <div
            role="tablist"
            aria-label={t("terminal:drawer.sessions")}
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
          >
            {tabSessions.map((session) => (
              <SessionPill
                key={session.id}
                session={session}
                selected={session.id === activeSession?.id}
                active={active}
                onSelect={() => terminal.selectSession(activeTabId, session.id)}
                onClose={() => {
                  handleSelectionChange(session.id, "");
                  terminal.killSession(activeTabId, session.id);
                }}
              />
            ))}
          </div>

          <Button
            variant="ghost-muted"
            size="icon-tiny"
            aria-label={t("terminal:drawer.newTerminal")}
            title={t("terminal:drawer.newTerminal")}
            onClick={handleCreateSession}
          >
            <Plus size={13} aria-hidden="true" />
          </Button>

          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <Tooltip content={t("terminal:sidebar.newInLocation")} side="bottom">
              <PopoverTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-tiny"
                    selected={menuOpen}
                    aria-label={t("terminal:sidebar.newInLocation")}
                  />
                }
              >
                <ChevronDown size={13} aria-hidden="true" />
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent variant="menu" side="bottom">
              {showMenuSearch && (
                <div className="mb-1 flex items-center gap-1.5 border-b border-contrast/8 px-2 pb-1">
                  <Search size={12} className="shrink-0 text-subtle" aria-hidden="true" />
                  <Input
                    variant="embedded-compact"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("terminal:sidebar.filterTargets")}
                    aria-label={t("terminal:sidebar.filterTargets")}
                  />
                </div>
              )}
              <ScrollArea className="max-h-72" gutter="overlay">
                <div className="flex flex-col gap-0.5">
                  {localItems.map((item) => (
                    <Button
                      key={item.key}
                      variant="menu"
                      size="menu-item"
                      onClick={() => handleLaunchOverride(item.override)}
                    >
                      <Home aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.detail && (
                        <span className="shrink-0 text-[11px] opacity-60">{item.detail}</span>
                      )}
                    </Button>
                  ))}

                  {workspaceItems.length > 0 && (
                    <>
                      <div className="px-2 pt-2 pb-0.5 text-[11px] font-medium text-subtle">
                        {t("terminal:sidebar.sectionWorkspaces")}
                      </div>
                      {workspaceItems.map((item) => (
                        <Button
                          key={item.key}
                          variant="menu"
                          size="menu-item"
                          onClick={() => handleLaunchOverride(item.override)}
                        >
                          {item.isWorktree ? (
                            <GitBranch aria-hidden="true" />
                          ) : (
                            <Folder aria-hidden="true" />
                          )}
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                          {item.detail && (
                            <span className="max-w-20 shrink-0 truncate text-[11px] opacity-60">
                              {item.detail}
                            </span>
                          )}
                        </Button>
                      ))}
                    </>
                  )}

                  {(sshItems.length > 0 || sshLoading) && (
                    <>
                      <div className="flex items-center justify-between px-2 pt-2 pb-0.5 text-[11px] font-medium text-subtle">
                        <span>{t("terminal:sidebar.sectionSsh")}</span>
                        {sshLoading && <Spinner size="xs" active={menuOpen} />}
                      </div>
                      {sshItems.map((item) => (
                        <Button
                          key={item.key}
                          variant="menu"
                          size="menu-item"
                          onClick={() => handleLaunchOverride(item.override)}
                        >
                          <Server aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                          {item.detail && (
                            <span className="max-w-24 shrink-0 truncate text-[11px] opacity-60">
                              {item.detail}
                            </span>
                          )}
                        </Button>
                      ))}
                    </>
                  )}

                  {filteredOptions.length === 0 && (
                    <p className="px-2 py-2 text-xs text-subtle">
                      {t("terminal:sidebar.noMatchingTargets")}
                    </p>
                  )}
                </div>
              </ScrollArea>
            </PopoverContent>
          </Popover>
        </div>
      </InspectorToolbar>

      {/* Secondary context & actions bar — blends cleanly onto the terminal surface */}
      {(contextLabel || activeSession) && (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-contrast/6 bg-surface px-3">
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-subtle">
            <span className="flex shrink-0 items-center text-muted" aria-hidden="true">
              {contextIsSsh ? (
                <Server size={12} />
              ) : activeSession?.isWorktree ? (
                <GitBranch size={12} />
              ) : activeSession?.target.kind === "local-home" ? (
                <Home size={12} />
              ) : (
                <Folder size={12} />
              )}
            </span>
            {contextLabel && (
              <span className="truncate text-subtle" title={contextTooltip}>
                {contextLabel}
              </span>
            )}
            {showFallbackWarning && (
              <span
                role="status"
                title={t("terminal:drawer.fallbackHomeWarning")}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-warning-tint-50 px-1.5 py-0.5 text-[11px] text-warning-text-600"
              >
                <AlertTriangle size={11} className="shrink-0" aria-hidden="true" />
                <span className="hidden truncate min-[900px]:inline">
                  {t("terminal:drawer.fallbackHomeWarning")}
                </span>
              </span>
            )}
            {activeSession?.status === "exited" && (
              <span className="shrink-0 rounded-md bg-warning-tint-50 px-1.5 py-0.5 text-[11px] text-warning-text-600">
                {exitStatusLabel(activeSession)}
              </span>
            )}
            {activeSession?.status === "error" && (
              <span className="shrink-0 rounded-md bg-danger-tint-50 px-1.5 py-0.5 text-[11px] text-danger-text-600">
                {t("terminal:drawer.error")}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {hasSelection && activeSession && (
              <Button variant="secondary" size="compact" onClick={handleAddToChat}>
                <MessageSquarePlus size={13} aria-hidden="true" />
                {t("terminal:drawer.addToChat")}
              </Button>
            )}
            {showRestart && activeSession && (
              <Button
                variant="ghost-muted"
                size="icon-tiny"
                aria-label={t("terminal:drawer.restart")}
                title={t("terminal:drawer.restart")}
                onClick={() => terminal.restartSession(activeTabId, activeSession.id)}
              >
                <RotateCw size={13} aria-hidden="true" />
              </Button>
            )}
            {activeSession && (
              <>
                <Button
                  variant="ghost-muted"
                  size="icon-tiny"
                  selected={searchOpen}
                  aria-label={t("terminal:drawer.search")}
                  title={t("terminal:drawer.search")}
                  aria-pressed={searchOpen}
                  onClick={() => setSearchOpen((value) => !value)}
                >
                  <Search size={13} aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-tiny"
                  aria-label={t("terminal:drawer.clear")}
                  title={t("terminal:drawer.clear")}
                  onClick={() => terminal.clearSession(activeSession.id)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Inline error action strip */}
      {active && activeSession && activeSession.status === "error" && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-danger-border-200 bg-danger-tint-50 px-3 py-1.5 text-xs text-danger-text-600"
        >
          <span className="min-w-0 truncate" title={errorText}>
            {errorText}
          </span>
          <Button
            variant="secondary"
            size="compact"
            onClick={() => terminal.restartSession(activeTabId, activeSession.id)}
          >
            <RotateCw size={12} aria-hidden="true" />
            {t("terminal:drawer.restart")}
          </Button>
        </div>
      )}

      {/* Full-height terminal canvas: all sessions stay mounted to preserve buffers */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
        {allSessions.map((session) => {
          const isActiveSession =
            active && session.tabId === activeTabId && session.id === activeSession?.id;
          return (
            <div
              key={session.id}
              className={cn("min-h-0 flex-1 flex-col", isActiveSession ? "flex" : "hidden")}
            >
              <TerminalView
                terminalId={session.id}
                visible={isActiveSession}
                status={session.status}
                searchOpen={isActiveSession && searchOpen}
                onSearchOpenChange={(next) => {
                  if (isActiveSession) setSearchOpen(next);
                }}
                onSelectionChange={(text) => handleSelectionChange(session.id, text)}
                onTitleChange={(title) => terminal.updateSessionTitle(session.id, title)}
                streamHub={terminal.streamHub}
              />
            </div>
          );
        })}

        {active && noticeKind && (
          <div
            role="status"
            className="flex min-h-0 flex-1 flex-col items-start justify-center gap-2.5 px-6 py-8 text-xs text-subtle"
          >
            <div className="flex size-9 items-center justify-center rounded-xl bg-surface-subtle text-subtle">
              <SquareTerminal size={18} aria-hidden="true" />
            </div>
            <p className="text-[13px] font-medium text-heading">
              {noticeKind === "cloud-unsupported"
                ? t("terminal:drawer.cloudNoticeTitle")
                : t("terminal:drawer.sshUnconfiguredTitle")}
            </p>
            <p className="max-w-sm leading-relaxed text-secondary">
              {noticeKind === "cloud-unsupported"
                ? t("terminal:drawer.cloudNoticeDescription")
                : t("terminal:drawer.sshUnconfiguredDescription")}
            </p>
            <div className="pt-1">
              <Button
                variant="secondary"
                size="compact"
                onClick={() =>
                  handleLaunchOverride({
                    target: { kind: "local-home" },
                    targetLabel: t("terminal:drawer.localHome"),
                  })
                }
              >
                <TerminalIcon size={13} aria-hidden="true" />
                {t("terminal:drawer.openLocalTerminal")}
              </Button>
            </div>
          </div>
        )}

        {active && !noticeKind && tabSessions.length === 0 && (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-6 py-8 text-center text-xs text-subtle">
            <div className="flex size-9 items-center justify-center rounded-xl bg-surface-subtle text-subtle">
              <SquareTerminal size={18} aria-hidden="true" />
            </div>
            <p className="text-[13px] font-medium text-heading">
              {t("terminal:drawer.emptyState")}
            </p>
            <p className="max-w-xs text-subtle">{t("terminal:sidebar.emptyHint")}</p>
            <div className="pt-1">
              <Button variant="secondary" size="compact" onClick={handleCreateSession}>
                <Plus size={13} aria-hidden="true" />
                {t("terminal:drawer.newTerminal")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
