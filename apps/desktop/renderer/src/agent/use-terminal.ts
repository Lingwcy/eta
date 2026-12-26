import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SshBinding } from "@eta/core/shared/ssh";
import type { DesktopLibrary } from "../../../src/bridge.ts";
import { isCloudId } from "../../../src/shared/bot.ts";
import type {
  TerminalEvent,
  TerminalSessionInfo,
  TerminalTarget,
} from "../../../src/shared/terminal.ts";
import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { t } from "@/i18n";
import type { ConversationTab } from "./desktop-tabs";

const MAX_EARLY_BUFFER_CHARS = 512 * 1024;
const DEFAULT_TERMINAL_COLS = 80;
const DEFAULT_TERMINAL_ROWS = 24;

export type TerminalSessionStatus = "starting" | "running" | "exited" | "error";

export interface TerminalSessionRecord {
  readonly id: string;
  readonly tabId: string;
  readonly title: string;
  readonly status: TerminalSessionStatus;
  readonly exitCode?: number | null;
  readonly error?: Message;
  readonly info?: TerminalSessionInfo;
  readonly target: TerminalTarget;
  readonly targetLabel: string;
  readonly isWorktree?: boolean;
}

export type ResolvedTabTerminalTarget =
  | {
      readonly kind: "ready";
      readonly target: TerminalTarget;
      readonly targetLabel: string;
      readonly isWorktree?: boolean;
    }
  | {
      readonly kind: "cloud-unsupported";
      readonly targetLabel: string;
    }
  | {
      readonly kind: "ssh-unconfigured";
      readonly targetLabel: string;
    };

export interface TerminalViewHandles {
  write: (data: string) => void;
  clear: () => void;
  focus: () => void;
}

/** Imperative stream hub keeps raw PTY stdout completely out of React state. */
export class TerminalStreamHub {
  private readonly handles = new Map<string, TerminalViewHandles>();
  private readonly earlyBuffers = new Map<string, { chunks: string[]; chars: number }>();

  push(terminalId: string, data: string) {
    if (!data) return;
    const handle = this.handles.get(terminalId);
    if (handle) {
      handle.write(data);
      return;
    }
    let buffered = this.earlyBuffers.get(terminalId);
    if (!buffered) {
      buffered = { chunks: [], chars: 0 };
      this.earlyBuffers.set(terminalId, buffered);
    }
    if (buffered.chars >= MAX_EARLY_BUFFER_CHARS) return;
    const remaining = MAX_EARLY_BUFFER_CHARS - buffered.chars;
    const slice = data.length > remaining ? data.slice(0, remaining) : data;
    buffered.chunks.push(slice);
    buffered.chars += slice.length;
  }

  attach(terminalId: string, handles: TerminalViewHandles) {
    this.handles.set(terminalId, handles);
    const buffered = this.earlyBuffers.get(terminalId);
    if (buffered) {
      this.earlyBuffers.delete(terminalId);
      for (const chunk of buffered.chunks) {
        handles.write(chunk);
      }
    }
    return () => {
      if (this.handles.get(terminalId) === handles) {
        this.handles.delete(terminalId);
      }
    };
  }

  clear(terminalId: string) {
    this.handles.get(terminalId)?.clear();
  }

  focus(terminalId: string) {
    this.handles.get(terminalId)?.focus();
  }

  remove(terminalId: string) {
    this.handles.delete(terminalId);
    this.earlyBuffers.delete(terminalId);
  }
}

export function pathBasename(filePath?: string): string {
  if (!filePath) return "";
  const trimmed = filePath.replace(/[\\/]+$/, "");
  if (!trimmed) return filePath;
  const parts = trimmed.split(/[\\/]/);
  return parts.at(-1) || filePath;
}

function formatSshLabel(binding: SshBinding): string {
  const explicit = binding.label?.trim();
  if (explicit) return explicit;
  if (binding.user && !binding.target.includes("@")) {
    return `${binding.user}@${binding.target}`;
  }
  return binding.target;
}

function titleFromSessionInfo(
  info: TerminalSessionInfo,
  fallbackTitle: string,
  targetLabel: string,
): string {
  if (info.targetKind === "ssh") {
    return t("terminal:drawer.sshPrefix", { target: info.sshTarget ?? targetLabel });
  }
  if (info.shell) {
    const base = pathBasename(info.shell).replace(/\.exe$/i, "");
    if (base) return base;
  }
  return fallbackTitle;
}

/** Resolve the authoritative terminal target for a conversation tab from durable library metadata. */
export function resolveTabTerminalTarget(
  tab: ConversationTab,
  library: DesktopLibrary | null,
): ResolvedTabTerminalTarget {
  const thread = tab.threadId
    ? library?.threads.find((entry) => entry.id === tab.threadId)
    : undefined;
  const workspaceId = thread?.workspaceId ?? tab.workspaceId ?? null;
  const workspace = workspaceId
    ? library?.workspaces.find((entry) => entry.id === workspaceId)
    : undefined;
  const project = workspace?.projectId
    ? library?.projects.find((entry) => entry.id === workspace.projectId)
    : undefined;

  const isCloud =
    isCloudId(tab.threadId) ||
    isCloudId(workspaceId) ||
    (!tab.threadId && !workspaceId && tab.environment === "cloud");
  if (isCloud) {
    return {
      kind: "cloud-unsupported",
      targetLabel: project?.name ?? t("terminal:drawer.title"),
    };
  }

  const sshBinding =
    thread?.ssh ?? (!tab.threadId && tab.environment === "ssh" ? tab.ssh : undefined);
  if (sshBinding) {
    return {
      kind: "ready",
      target: {
        kind: "ssh",
        ...(tab.threadId ? { threadId: tab.threadId } : {}),
        binding: sshBinding,
      },
      targetLabel: formatSshLabel(sshBinding),
    };
  }
  if (!tab.threadId && tab.environment === "ssh") {
    return {
      kind: "ssh-unconfigured",
      targetLabel: "SSH",
    };
  }

  if (workspace) {
    const isWorktree = workspace.kind === "worktree";
    const base = pathBasename(workspace.cwd);
    const targetLabel = isWorktree
      ? base
      : workspace.kind === "temporary"
        ? t("terminal:drawer.temporaryWorkspace")
        : workspace.kind === "project-root"
          ? base || project?.name || t("terminal:drawer.localHome")
          : base || t("terminal:drawer.localHome");
    return {
      kind: "ready",
      target: {
        kind: "workspace",
        ...(tab.threadId ? { threadId: tab.threadId } : {}),
        workspaceId: workspace.id,
      },
      targetLabel,
      isWorktree,
    };
  }

  if (tab.threadId || workspaceId) {
    return {
      kind: "ready",
      target: {
        kind: "workspace",
        ...(tab.threadId ? { threadId: tab.threadId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      },
      targetLabel: t("terminal:drawer.localHome"),
    };
  }

  return {
    kind: "ready",
    target: { kind: "local-home" },
    targetLabel: t("terminal:drawer.localHome"),
  };
}

export interface CreateTerminalOverride {
  readonly target: TerminalTarget;
  readonly targetLabel?: string;
}

export interface UseTerminalOptions {
  readonly activeTab: ConversationTab | undefined;
  readonly tabs: readonly ConversationTab[];
  readonly library: DesktopLibrary | null;
}

export function useTerminal({ activeTab, tabs, library }: UseTerminalOptions) {
  const [open, setOpen] = useState(false);
  const [sessionsByTab, setSessionsByTab] = useState<
    ReadonlyMap<string, readonly TerminalSessionRecord[]>
  >(() => new Map());
  const [activeSessionByTab, setActiveSessionByTab] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [streamHub] = useState(() => new TerminalStreamHub());

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const libraryRef = useRef(library);
  libraryRef.current = library;
  const sessionsByTabRef = useRef(sessionsByTab);
  sessionsByTabRef.current = sessionsByTab;

  const openTabIds = useMemo(() => new Set(tabs.map((tab) => tab.id)), [tabs]);
  const openTabIdsRef = useRef(openTabIds);
  openTabIdsRef.current = openTabIds;
  const previousTabIdsRef = useRef<Set<string>>(new Set(tabs.map((tab) => tab.id)));

  // Tracks live spawn ownership per terminalId so killed/closed/unmounted sessions never leak.
  const spawnOwnersRef = useRef(new Map<string, object>());
  const tabCountersRef = useRef(new Map<string, number>());
  const emptiedTabsRef = useRef(new Set<string>());

  useEffect(() => {
    mountedRef.current = true;
    const owners = spawnOwnersRef.current;
    return () => {
      mountedRef.current = false;
      owners.clear();
    };
  }, []);

  const updateSessionRecord = useCallback(
    (terminalId: string, updater: (record: TerminalSessionRecord) => TerminalSessionRecord) => {
      setSessionsByTab((previous) => {
        let changed = false;
        const next = new Map(previous);
        for (const [tabId, list] of previous) {
          const index = list.findIndex((item) => item.id === terminalId);
          if (index < 0) continue;
          const updated = updater(list[index]!);
          if (updated !== list[index]) {
            const copy = [...list];
            copy[index] = updated;
            next.set(tabId, copy);
            changed = true;
          }
          break;
        }
        return changed ? next : previous;
      });
    },
    [],
  );

  // Single global IPC subscription for all terminal streams and lifecycle events.
  useEffect(() => {
    if (typeof window.eta?.subscribeTerminal !== "function") return;
    const unsubscribe = window.eta.subscribeTerminal((event: TerminalEvent) => {
      if (event.type === "data") {
        streamHub.push(event.terminalId, event.data);
        return;
      }
      if (event.type === "exit") {
        updateSessionRecord(event.terminalId, (record) => ({
          ...record,
          status: "exited",
          exitCode: event.exitCode,
          info: record.info ? { ...record.info, status: "exited" } : record.info,
        }));
        return;
      }
      if (event.type === "error") {
        updateSessionRecord(event.terminalId, (record) => ({
          ...record,
          status: "error",
          error: event.localization ?? event.message,
        }));
      }
    });
    return () => {
      unsubscribe();
    };
  }, [streamHub, updateSessionRecord]);

  const spawnInBackend = useCallback(
    (
      tabId: string,
      terminalId: string,
      target: TerminalTarget,
      targetLabel: string,
      initialTitle: string,
    ) => {
      const owner = {};
      spawnOwnersRef.current.set(terminalId, owner);
      if (typeof window.eta?.terminal !== "function") {
        updateSessionRecord(terminalId, (record) => ({
          ...record,
          status: "error",
          error: localizedMessage("errors:terminal.unavailable"),
        }));
        return;
      }
      void window.eta
        .terminal({
          type: "create",
          terminalId,
          tabId,
          cols: DEFAULT_TERMINAL_COLS,
          rows: DEFAULT_TERMINAL_ROWS,
          target,
        })
        .then(
          (info) => {
            const retired =
              !mountedRef.current ||
              spawnOwnersRef.current.get(terminalId) !== owner ||
              !openTabIdsRef.current.has(tabId);
            if (retired) {
              streamHub.remove(terminalId);
              void window.eta?.terminal?.({ type: "kill", terminalId }).catch(() => {});
              return;
            }
            updateSessionRecord(terminalId, (record) => {
              const nextLabel =
                info?.targetKind === "ssh"
                  ? (info.sshTarget ?? record.targetLabel)
                  : info?.cwd && record.target.kind === "local-home"
                    ? pathBasename(info.cwd)
                    : record.targetLabel;
              return {
                ...record,
                title: info ? titleFromSessionInfo(info, initialTitle, nextLabel) : record.title,
                // Preserve exited/error if an IPC lifecycle event beat the create reply.
                status: record.status === "starting" ? (info?.status ?? "running") : record.status,
                info: info ?? record.info,
                targetLabel: nextLabel,
              };
            });
          },
          (cause: unknown) => {
            const retired =
              !mountedRef.current ||
              spawnOwnersRef.current.get(terminalId) !== owner ||
              !openTabIdsRef.current.has(tabId);
            if (retired) return;
            updateSessionRecord(terminalId, (record) => ({
              ...record,
              status: "error",
              error: describeError(cause, localizedMessage("terminal:drawer.startFailed")),
            }));
          },
        );
    },
    [streamHub, updateSessionRecord],
  );

  const createSession = useCallback(
    (tabId: string, targetOverride?: CreateTerminalOverride): string | undefined => {
      const tab = tabsRef.current.find((entry) => entry.id === tabId);
      let target: TerminalTarget;
      let targetLabel: string;
      let isWorktree: boolean | undefined;

      if (targetOverride) {
        target = targetOverride.target;
        targetLabel = targetOverride.targetLabel ?? t("terminal:drawer.localHome");
      } else {
        if (!tab) return undefined;
        const resolved = resolveTabTerminalTarget(tab, libraryRef.current);
        if (resolved.kind !== "ready") return undefined;
        target = resolved.target;
        targetLabel = resolved.targetLabel;
        isWorktree = resolved.isWorktree;
      }

      const terminalId = crypto.randomUUID();
      const nextIndex = (tabCountersRef.current.get(tabId) ?? 0) + 1;
      tabCountersRef.current.set(tabId, nextIndex);
      const initialTitle =
        target.kind === "ssh"
          ? t("terminal:drawer.sshPrefix", { target: targetLabel })
          : t("terminal:drawer.defaultTitle", { index: nextIndex });

      const record: TerminalSessionRecord = {
        id: terminalId,
        tabId,
        title: initialTitle,
        status: "starting",
        target,
        targetLabel,
        ...(isWorktree ? { isWorktree } : {}),
      };

      emptiedTabsRef.current.delete(tabId);
      setSessionsByTab((previous) => {
        const next = new Map(previous);
        const existing = previous.get(tabId) ?? [];
        next.set(tabId, [...existing, record]);
        return next;
      });
      setActiveSessionByTab((previous) => new Map(previous).set(tabId, terminalId));
      spawnInBackend(tabId, terminalId, target, targetLabel, initialTitle);
      return terminalId;
    },
    [spawnInBackend],
  );

  const selectSession = useCallback(
    (tabId: string, terminalId: string) => {
      setActiveSessionByTab((previous) => new Map(previous).set(tabId, terminalId));
      queueMicrotask(() => {
        if (openRef.current) streamHub.focus(terminalId);
      });
    },
    [streamHub],
  );

  const killSession = useCallback(
    (tabId: string, terminalId: string) => {
      spawnOwnersRef.current.delete(terminalId);
      streamHub.remove(terminalId);

      const currentList = sessionsByTabRef.current.get(tabId) ?? [];
      const index = currentList.findIndex((item) => item.id === terminalId);
      const remaining = currentList.filter((item) => item.id !== terminalId);
      if (remaining.length === 0) {
        emptiedTabsRef.current.add(tabId);
      }

      setSessionsByTab((previous) => {
        const list = previous.get(tabId);
        if (!list) return previous;
        const filtered = list.filter((item) => item.id !== terminalId);
        const next = new Map(previous);
        if (filtered.length === 0) next.delete(tabId);
        else next.set(tabId, filtered);
        return next;
      });

      setActiveSessionByTab((previous) => {
        const next = new Map(previous);
        if (remaining.length === 0) {
          next.delete(tabId);
        } else if (previous.get(tabId) === terminalId) {
          const fallback = remaining[Math.min(Math.max(index, 0), remaining.length - 1)]!;
          next.set(tabId, fallback.id);
        }
        return next;
      });

      void window.eta?.terminal?.({ type: "kill", terminalId }).catch(() => {});
    },
    [streamHub],
  );

  const restartSession = useCallback(
    (tabId: string, terminalId: string) => {
      const currentList = sessionsByTabRef.current.get(tabId);
      const previousRecord = currentList?.find((item) => item.id === terminalId);
      if (!previousRecord) return;

      spawnOwnersRef.current.delete(terminalId);
      streamHub.remove(terminalId);
      if (previousRecord.status === "starting" || previousRecord.status === "running") {
        void window.eta?.terminal?.({ type: "kill", terminalId }).catch(() => {});
      }

      const nextId = crypto.randomUUID();
      const replacement: TerminalSessionRecord = {
        id: nextId,
        tabId,
        title: previousRecord.title,
        status: "starting",
        target: previousRecord.target,
        targetLabel: previousRecord.targetLabel,
        ...(previousRecord.isWorktree ? { isWorktree: previousRecord.isWorktree } : {}),
      };

      setSessionsByTab((previous) => {
        const list = previous.get(tabId);
        if (!list) return previous;
        const idx = list.findIndex((item) => item.id === terminalId);
        if (idx < 0) return previous;
        const copy = [...list];
        copy[idx] = replacement;
        return new Map(previous).set(tabId, copy);
      });

      setActiveSessionByTab((previous) =>
        previous.get(tabId) === terminalId ? new Map(previous).set(tabId, nextId) : previous,
      );

      spawnInBackend(
        tabId,
        nextId,
        previousRecord.target,
        previousRecord.targetLabel,
        previousRecord.title,
      );
    },
    [spawnInBackend, streamHub],
  );

  const clearSession = useCallback(
    (terminalId: string) => {
      streamHub.clear(terminalId);
    },
    [streamHub],
  );

  const updateSessionTitle = useCallback(
    (terminalId: string, title: string) => {
      const cleaned = title.trim().slice(0, 64);
      if (!cleaned) return;
      updateSessionRecord(terminalId, (record) =>
        record.title === cleaned ? record : { ...record, title: cleaned },
      );
    },
    [updateSessionRecord],
  );

  const openTerminal = useCallback(
    (tabIdOverride?: string) => {
      const targetTabId = tabIdOverride ?? activeTabRef.current?.id;
      if (targetTabId) emptiedTabsRef.current.delete(targetTabId);
      setOpen(true);
      if (!targetTabId) return;
      const existing = sessionsByTabRef.current.get(targetTabId);
      if (!existing?.length && tabsRef.current.some((entry) => entry.id === targetTabId)) {
        createSession(targetTabId);
      }
    },
    [createSession],
  );

  const closeTerminal = useCallback(() => {
    emptiedTabsRef.current.clear();
    setOpen(false);
  }, []);

  const toggleTerminal = useCallback(
    (tabIdOverride?: string) => {
      if (openRef.current) {
        closeTerminal();
      } else {
        openTerminal(tabIdOverride);
      }
    },
    [closeTerminal, openTerminal],
  );

  // Auto-spawn when drawer is open and user switches to a conversation tab with zero sessions.
  const activeTabId = activeTab?.id;
  useEffect(() => {
    if (!open || !activeTabId) return;
    if (emptiedTabsRef.current.has(activeTabId)) return;
    const existing = sessionsByTabRef.current.get(activeTabId);
    if (existing && existing.length > 0) return;
    createSession(activeTabId);
  }, [open, activeTabId, createSession]);

  // Kill all PTYs owned by closed conversation tabs so no orphan dev servers hold ports.
  useEffect(() => {
    const previous = previousTabIdsRef.current;
    const closed: string[] = [];
    for (const id of previous) {
      if (!openTabIds.has(id)) closed.push(id);
    }
    previousTabIdsRef.current = new Set(openTabIds);
    if (closed.length === 0) return;

    for (const tabId of closed) {
      emptiedTabsRef.current.delete(tabId);
      tabCountersRef.current.delete(tabId);
      const list = sessionsByTabRef.current.get(tabId) ?? [];
      for (const session of list) {
        spawnOwnersRef.current.delete(session.id);
        streamHub.remove(session.id);
      }
      void window.eta?.terminal?.({ type: "kill-tab", tabId }).catch(() => {});
    }

    setSessionsByTab((current) => {
      let changed = false;
      const next = new Map(current);
      for (const tabId of closed) {
        if (next.delete(tabId)) changed = true;
      }
      return changed ? next : current;
    });
    setActiveSessionByTab((current) => {
      let changed = false;
      const next = new Map(current);
      for (const tabId of closed) {
        if (next.delete(tabId)) changed = true;
      }
      return changed ? next : current;
    });
  }, [openTabIds, streamHub]);

  const resolvedActiveTarget = useMemo(
    () => (activeTab ? resolveTabTerminalTarget(activeTab, library) : undefined),
    [activeTab, library],
  );

  return {
    open,
    openTerminal,
    closeTerminal,
    toggleTerminal,
    sessionsByTab,
    activeSessionByTab,
    resolvedActiveTarget,
    streamHub,
    createSession,
    selectSession,
    killSession,
    restartSession,
    clearSession,
    updateSessionTitle,
  };
}

export type TerminalController = ReturnType<typeof useTerminal>;
