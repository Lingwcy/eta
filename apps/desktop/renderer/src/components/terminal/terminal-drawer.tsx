import {
  AlertTriangle,
  ChevronDown,
  GitBranch,
  MessageSquarePlus,
  Plus,
  RotateCw,
  Search,
  Server,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConversationTab } from "@/agent/desktop-tabs";
import type { TerminalController, TerminalSessionRecord } from "@/agent/use-terminal";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/i18n";
import { renderMessage } from "@/i18n/messages";
import { cn } from "@/lib/utils";
import { TerminalView } from "./terminal-view";
import { useTerminalHeight } from "./use-terminal-height";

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

export interface TerminalDrawerProps {
  readonly terminal: TerminalController;
  readonly activeTab: ConversationTab | undefined;
  readonly workspaceActive: boolean;
  readonly onAddToChat: (tabId: string, snippet: string) => void;
}

export function TerminalDrawer({
  terminal,
  activeTab,
  workspaceActive,
  onAddToChat,
}: TerminalDrawerProps) {
  useTranslation();
  const visible = terminal.open && workspaceActive && Boolean(activeTab);
  const resize = useTerminalHeight<HTMLElement>(visible);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selections, setSelections] = useState<ReadonlyMap<string, string>>(() => new Map());

  const activeTabId = activeTab?.id;
  const tabSessions = useMemo(
    () => (activeTabId ? (terminal.sessionsByTab.get(activeTabId) ?? []) : []),
    [activeTabId, terminal.sessionsByTab],
  );
  const activeSessionId = activeTabId
    ? (terminal.activeSessionByTab.get(activeTabId) ?? tabSessions[0]?.id)
    : undefined;
  const activeSession = tabSessions.find((session) => session.id === activeSessionId);

  const allSessions = useMemo(() => {
    const list: TerminalSessionRecord[] = [];
    for (const entries of terminal.sessionsByTab.values()) {
      for (const entry of entries) list.push(entry);
    }
    return list;
  }, [terminal.sessionsByTab]);

  // Close search bar when switching sessions or hiding drawer.
  useEffect(() => {
    setSearchOpen(false);
  }, [activeSessionId, visible]);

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
    if (!activeTabId || !activeSession || !hasSelection) return;
    const label = activeSession.title || activeSession.targetLabel;
    onAddToChat(activeTabId, formatTerminalContextSnippet(label, activeSelection));
  };

  const handleCreateSession = () => {
    if (!activeTabId) return;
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

  const handleOpenLocalTerminal = () => {
    if (!activeTabId) return;
    terminal.createSession(activeTabId, {
      target: { kind: "local-home" },
      targetLabel: t("terminal:drawer.localHome"),
    });
  };

  const resolvedTarget = terminal.resolvedActiveTarget;
  const contextIsSsh =
    activeSession?.target.kind === "ssh" || activeSession?.info?.targetKind === "ssh";
  const contextBadgeLabel = activeSession
    ? contextIsSsh
      ? t("terminal:drawer.sshPrefix", {
          target: activeSession.info?.sshTarget ?? activeSession.targetLabel,
        })
      : activeSession.targetLabel
    : resolvedTarget?.targetLabel;
  const showFallbackWarning = Boolean(activeSession?.info?.fallbackHome);
  const showRestart = activeSession?.status === "exited" || activeSession?.status === "error";

  const noticeKind =
    tabSessions.length === 0 && resolvedTarget && resolvedTarget.kind !== "ready"
      ? resolvedTarget.kind
      : undefined;

  return (
    <section
      ref={resize.ref}
      id="terminal-drawer"
      aria-label={t("terminal:drawer.regionLabel")}
      aria-hidden={!visible}
      style={visible ? { height: resize.height } : undefined}
      className={cn(
        "relative min-w-0 shrink-0 flex-col overflow-hidden border-t border-border bg-surface-soft",
        visible ? "flex" : "hidden",
      )}
    >
      {visible && (
        <div
          role="separator"
          tabIndex={0}
          aria-label={t("terminal:drawer.resize")}
          aria-orientation="horizontal"
          aria-controls="terminal-drawer"
          aria-valuemin={resize.min}
          aria-valuemax={resize.max}
          aria-valuenow={resize.height}
          className="absolute inset-x-0 top-0 z-20 h-1.5 cursor-row-resize touch-none focus-visible:border-t focus-visible:border-sky-border-500 focus-visible:outline-none"
          onPointerDown={resize.onPointerDown}
          onPointerMove={resize.onPointerMove}
          onPointerUp={resize.onPointerUp}
          onPointerCancel={resize.onPointerCancel}
          onLostPointerCapture={resize.onLostPointerCapture}
          onKeyDown={resize.onKeyDown}
        />
      )}

      {/* Compact 32px terminal drawer header */}
      <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border-soft bg-surface-soft px-2">
        <div
          role="tablist"
          aria-label={t("terminal:drawer.sessions")}
          className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        >
          {tabSessions.map((session) => {
            const selected = session.id === activeSession?.id;
            return (
              <div
                key={session.id}
                className={cn(
                  "group flex h-6 max-w-44 shrink-0 items-center rounded-md border text-xs transition-colors",
                  selected
                    ? "border-border bg-surface text-heading"
                    : "border-transparent text-subtle hover:bg-surface-hover/60 hover:text-heading",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  title={session.info?.cwd ?? session.info?.sshTarget ?? session.targetLabel}
                  onClick={() => activeTabId && terminal.selectSession(activeTabId, session.id)}
                  className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-l-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400"
                >
                  {session.status === "starting" ? (
                    <Spinner size="xs" active={visible} />
                  ) : session.status === "exited" ? (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-warning-text-500"
                    />
                  ) : session.status === "error" ? (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-danger-fill-500"
                    />
                  ) : (
                    <TerminalIcon size={12} className="shrink-0 text-muted" aria-hidden="true" />
                  )}
                  <span className="truncate">{session.title}</span>
                </button>
                <button
                  type="button"
                  aria-label={t("terminal:drawer.closeSession", { title: session.title })}
                  onClick={() => {
                    if (!activeTabId) return;
                    handleSelectionChange(session.id, "");
                    terminal.killSession(activeTabId, session.id);
                  }}
                  className={cn(
                    "mr-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted outline-none transition-colors hover:bg-surface-hover hover:text-heading focus-visible:ring-2 focus-visible:ring-focus-ring-400",
                    selected ? "opacity-80" : "opacity-0 group-hover:opacity-80 focus:opacity-100",
                  )}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </div>
            );
          })}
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

        {contextBadgeLabel && (
          <div className="flex min-w-0 items-center gap-1.5 pl-1 text-[11px] text-subtle">
            <span
              className="inline-flex min-w-0 items-center gap-1 rounded-md bg-surface-subtle px-1.5 py-0.5 text-[11px] text-secondary"
              title={
                activeSession?.info?.cwd ?? activeSession?.info?.sshTarget ?? contextBadgeLabel
              }
            >
              {contextIsSsh ? (
                <Server size={11} className="shrink-0 text-muted" aria-hidden="true" />
              ) : activeSession?.isWorktree ? (
                <GitBranch size={11} className="shrink-0 text-muted" aria-hidden="true" />
              ) : null}
              <span className="max-w-44 truncate">{contextBadgeLabel}</span>
            </span>
            {showFallbackWarning && (
              <span
                role="status"
                title={t("terminal:drawer.fallbackHomeWarning")}
                className="inline-flex items-center gap-1 rounded-md bg-warning-tint-50 px-1.5 py-0.5 text-[11px] text-warning-text-600"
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
        )}

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {hasSelection && activeSession && (
            <Button variant="secondary" size="compact" onClick={handleAddToChat}>
              <MessageSquarePlus size={13} aria-hidden="true" />
              {t("terminal:drawer.addToChat")}
            </Button>
          )}
          {showRestart && activeTabId && activeSession && (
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
          <Button
            variant="ghost-muted"
            size="icon-tiny"
            aria-label={t("terminal:drawer.hide")}
            title={t("terminal:drawer.hide")}
            onClick={terminal.closeTerminal}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Inline error/exited action strip when the active session stopped or failed */}
      {visible && activeTabId && activeSession && activeSession.status === "error" && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-danger-border-200 bg-danger-tint-50 px-3 py-1.5 text-xs text-danger-text-600"
        >
          <span
            className="min-w-0 truncate"
            title={renderMessage(activeSession.error) ?? t("terminal:drawer.startFailed")}
          >
            {renderMessage(activeSession.error) ?? t("terminal:drawer.startFailed")}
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

      {/* Content area: keep all running sessions mounted (hidden when inactive) to preserve buffers */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {allSessions.map((session) => {
          const isActiveSession =
            visible && session.tabId === activeTabId && session.id === activeSession?.id;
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

        {visible && noticeKind && (
          <div
            role="status"
            className="flex min-h-0 flex-1 flex-col items-start justify-center gap-2 px-5 py-4 text-xs text-subtle"
          >
            <p className="font-medium text-heading">
              {noticeKind === "cloud-unsupported"
                ? t("terminal:drawer.cloudNoticeTitle")
                : t("terminal:drawer.sshUnconfiguredTitle")}
            </p>
            <p className="max-w-md text-secondary">
              {noticeKind === "cloud-unsupported"
                ? t("terminal:drawer.cloudNoticeDescription")
                : t("terminal:drawer.sshUnconfiguredDescription")}
            </p>
            <div className="pt-1">
              <Button variant="secondary" size="compact" onClick={handleOpenLocalTerminal}>
                <TerminalIcon size={13} aria-hidden="true" />
                {t("terminal:drawer.openLocalTerminal")}
              </Button>
            </div>
          </div>
        )}

        {visible && !noticeKind && tabSessions.length === 0 && (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-5 py-4 text-xs text-subtle">
            <p>{t("terminal:drawer.emptyState")}</p>
            <Button variant="secondary" size="compact" onClick={handleCreateSession}>
              <Plus size={13} aria-hidden="true" />
              {t("terminal:drawer.newTerminal")}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
