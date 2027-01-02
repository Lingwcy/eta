import { renderMessage } from "@/i18n/messages";
import { describeError, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { isCloudId, sameEnvironment } from "../../../../src/shared/bot.ts";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  Clock,
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  CircleCheck,
  CircleDot,
  Copy,
  Download,
  FileText,
  Folder,
  FolderMinus,
  FolderSymlink,
  GitBranch,
  GitFork,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  AppWindow,
} from "lucide-react";
import type { DesktopLibraryController } from "@/agent/use-desktop-library";
import type { ThreadUnreadKind } from "@/agent/thread-unread";
import { forkConversation } from "@/agent/fork-thread";
import type { ThreadMetadata } from "@eta/core/shared/threads";
import { threadProjectId } from "@eta/core/shared/thread-project";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSubmenu,
  ContextMenuSubmenuTrigger,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";

type Edit = { kind: "rename" | "delete"; thread: ThreadMetadata };
const Actions = createContext<{
  desktop: DesktopLibraryController;
  edit: (value: Edit) => void;
  schedule?: (id: string) => void;
  openThread?: (id: string, workspaceId: string) => void;
  pinnedThreadIds?: ReadonlySet<string>;
  togglePin?: (id: string) => void;
  unreadThreads?: ReadonlyMap<string, ThreadUnreadKind>;
  runningThreadIds?: ReadonlySet<string>;
  toggleUnread?: (id: string) => void;
  exportThread?: (id: string, mode: "copy" | "save") => void;
  overlay: (open: boolean) => void;
} | null>(null);

export function ThreadActionsProvider({
  desktop,
  onOverlay,
  onSchedule,
  onOpenThread,
  pinnedThreadIds,
  onTogglePin,
  unreadThreads,
  runningThreadIds,
  onToggleUnread,
  onDeleteThread,
  onExportThread,
  children,
}: {
  desktop: DesktopLibraryController;
  onOverlay: (open: boolean) => void;
  onSchedule?: (id: string) => void;
  onOpenThread?: (id: string, workspaceId: string) => void;
  pinnedThreadIds?: ReadonlySet<string>;
  onTogglePin?: (id: string) => void;
  unreadThreads?: ReadonlyMap<string, ThreadUnreadKind>;
  runningThreadIds?: ReadonlySet<string>;
  onToggleUnread?: (id: string) => void;
  onDeleteThread?: (id: string) => void;
  onExportThread?: (id: string, mode: "copy" | "save") => void;
  children: ReactNode;
}) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [menuCount, setMenuCount] = useState(0);
  const handleMenuOverlay = useCallback((open: boolean) => {
    setMenuCount((count) => Math.max(0, count + (open ? 1 : -1)));
  }, []);
  useEffect(() => {
    onOverlay(menuCount > 0 || !!edit);
  }, [menuCount, edit, onOverlay]);
  useEffect(() => () => onOverlay(false), [onOverlay]);
  return (
    <Actions.Provider
      value={{
        desktop,
        edit: setEdit,
        overlay: handleMenuOverlay,
        schedule: onSchedule,
        openThread: onOpenThread,
        pinnedThreadIds,
        togglePin: onTogglePin,
        unreadThreads,
        runningThreadIds,
        toggleUnread: onToggleUnread,
        exportThread: onExportThread,
      }}
    >
      {children}
      <Dialog
        open={!!edit}
        onOpenChange={(open) => {
          if (!open) setEdit(null);
        }}
      >
        {edit && (
          <ThreadEditForm
            key={`${edit.kind}:${edit.thread.id}`}
            edit={edit}
            onClose={() => setEdit((current) => (current === edit ? null : current))}
            onSaved={desktop.reload}
            onDeleted={onDeleteThread}
          />
        )}
      </Dialog>
    </Actions.Provider>
  );
}

export function useThreadContextTarget(id?: string) {
  const actions = useContext(Actions);
  const library = actions?.desktop.library;
  const thread = library?.threads.find((entry) => entry.id === id);
  if (!actions || !thread || !library) return null;
  return { actions, thread, library };
}

export function ThreadContextMenuItems({
  id,
  onScheduleOpen,
}: {
  id?: string;
  onScheduleOpen?: () => void;
}) {
  useTranslation();
  const target = useThreadContextTarget(id);
  if (!target) return null;
  const { actions, thread, library } = target;
  const { desktop, edit } = actions;
  const projectId = threadProjectId(thread, library);
  const pinned = actions.pinnedThreadIds?.has(thread.id) ?? false;
  const unread = actions.unreadThreads?.has(thread.id) ?? false;
  const running = actions.runningThreadIds?.has(thread.id) ?? false;
  const run = (action: () => Promise<unknown>) =>
    void desktop.act(async () => {
      await action();
    });
  return (
    <>
      {actions.togglePin && (thread.archivedAt === undefined || pinned) && (
        <ContextMenuItem onClick={() => actions.togglePin?.(thread.id)}>
          {pinned ? <PinOff size={16} /> : <Pin size={16} />}
          {pinned ? t("chat:threadActions.unpin") : t("chat:threadActions.pin")}
        </ContextMenuItem>
      )}
      {actions.toggleUnread && (unread || (thread.archivedAt === undefined && !running)) && (
        <ContextMenuItem onClick={() => actions.toggleUnread?.(thread.id)}>
          {unread ? <CircleCheck size={16} /> : <CircleDot size={16} />}
          {unread ? t("chat:threadActions.markAsRead") : t("chat:threadActions.markAsUnread")}
        </ContextMenuItem>
      )}
      {actions.schedule && thread.archivedAt === undefined && (
        <ContextMenuItem
          disabled={desktop.busy}
          onClick={() => {
            onScheduleOpen?.();
            actions.schedule?.(thread.id);
          }}
        >
          <Clock size={16} />
          {t("chat:threadActions.addScheduledTask")}
        </ContextMenuItem>
      )}
      <ContextMenuItem disabled={desktop.busy} onClick={() => edit({ kind: "rename", thread })}>
        <Pencil size={16} />
        {t("chat:threadActions.rename")}
      </ContextMenuItem>
      {typeof window.eta?.forkThread === "function" && (
        <ContextMenuSubmenu>
          <ContextMenuSubmenuTrigger disabled={desktop.busy}>
            <GitFork size={16} />
            {t("chat:threadActions.forkConversation")}
          </ContextMenuSubmenuTrigger>
          <ContextMenuContent submenu>
            <ContextMenuItem
              disabled={desktop.busy}
              onClick={() =>
                void forkConversation({
                  threadId: thread.id,
                  mode: "current",
                  workspaceId: thread.workspaceId,
                  projectId: projectId ?? undefined,
                  desktop,
                  onOpenThread: actions.openThread,
                })
              }
            >
              <Folder size={16} />
              {t("chat:threadActions.forkInCurrentFolder")}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={desktop.busy || Boolean(thread.ssh) || !projectId}
              onClick={() =>
                void forkConversation({
                  threadId: thread.id,
                  mode: "worktree",
                  workspaceId: thread.workspaceId,
                  projectId: projectId ?? undefined,
                  desktop,
                  onOpenThread: actions.openThread,
                })
              }
            >
              <GitBranch size={16} />
              {t("chat:threadActions.forkInNewWorktree")}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenuSubmenu>
      )}
      <ContextMenuSubmenu>
        <ContextMenuSubmenuTrigger disabled={desktop.busy}>
          <FolderSymlink size={16} />
          {t("chat:threadActions.projects")}
        </ContextMenuSubmenuTrigger>
        <ContextMenuContent submenu>
          {library.projects
            .filter((project) => sameEnvironment(thread.id, project.id))
            .map((project) => (
              <ContextMenuItem
                key={project.id}
                title={project.name}
                disabled={project.id === projectId}
                onClick={() => run(() => window.eta.moveThread(thread.id, project.id))}
              >
                <Folder size={16} />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
              </ContextMenuItem>
            ))}
          {projectId && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => run(() => window.eta.moveThread(thread.id, null))}>
                <FolderMinus size={16} />
                {t("chat:threadActions.removeFromProject")}
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenuSubmenu>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={desktop.busy}
        onClick={() => run(() => window.eta.openThreadWindow(thread.id))}
      >
        <AppWindow size={16} />
        {t("chat:threadActions.openInNewWindow")}
      </ContextMenuItem>
      <ContextMenuSubmenu>
        <ContextMenuSubmenuTrigger disabled={desktop.busy || isCloudId(thread.id)}>
          <ArrowUpRight size={16} />
          {t("chat:threadActions.openWith")}
        </ContextMenuSubmenuTrigger>
        <ContextMenuContent submenu>
          <ContextMenuItem
            onClick={() => run(() => window.eta.openThreadFile(thread.id, "default"))}
          >
            <FileText size={16} />
            {t("chat:threadActions.systemDefaultApp")}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => run(() => window.eta.openThreadFile(thread.id, "reveal"))}
          >
            <Folder size={16} />
            {navigator.userAgent.includes("Mac")
              ? t("chat:threadActions.showInFinder")
              : t("chat:threadActions.showInFileManager")}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => run(() => window.eta.openThreadFile(thread.id, "choose"))}
          >
            <ArrowUpRight size={16} />
            {t("chat:threadActions.chooseAnotherApp")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenuSubmenu>
      {actions.exportThread && (
        <ContextMenuSubmenu>
          <ContextMenuSubmenuTrigger disabled={desktop.busy}>
            <Download size={16} />
            {t("chat:threadActions.export")}
          </ContextMenuSubmenuTrigger>
          <ContextMenuContent submenu>
            <ContextMenuItem onClick={() => actions.exportThread?.(thread.id, "copy")}>
              <Copy size={16} />
              {t("chat:threadActions.copyAsMarkdown")}
            </ContextMenuItem>
            <ContextMenuItem onClick={() => actions.exportThread?.(thread.id, "save")}>
              <Download size={16} />
              {t("chat:threadActions.saveAsMarkdown")}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenuSubmenu>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={desktop.busy}
        onClick={() =>
          run(() => window.eta.archiveThread(thread.id, thread.archivedAt === undefined))
        }
      >
        {thread.archivedAt === undefined ? <Archive size={16} /> : <ArchiveRestore size={16} />}
        {thread.archivedAt === undefined
          ? t("chat:threadActions.archive")
          : t("chat:threadActions.resume")}
      </ContextMenuItem>
      <ContextMenuItem
        destructive
        disabled={desktop.busy}
        onClick={() => edit({ kind: "delete", thread })}
      >
        <Trash2 size={16} />
        {t("chat:threadActions.deletePermanently")}
      </ContextMenuItem>
    </>
  );
}

export function ThreadContextMenu({
  id,
  children,
  onScheduleOpen,
}: {
  id?: string;
  children: ReactElement;
  onScheduleOpen?: () => void;
}) {
  const target = useThreadContextTarget(id);
  if (!target) return children;
  return (
    <ThreadContextMenuBound
      id={id}
      overlay={target.actions.overlay}
      onScheduleOpen={onScheduleOpen}
    >
      {children}
    </ThreadContextMenuBound>
  );
}

function ThreadContextMenuBound({
  id,
  overlay,
  onScheduleOpen,
  children,
}: {
  id?: string;
  overlay: (open: boolean) => void;
  onScheduleOpen?: () => void;
  children: ReactElement;
}) {
  const openRef = useRef(false);
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;

  useEffect(
    () => () => {
      if (openRef.current) {
        openRef.current = false;
        overlayRef.current(false);
      }
    },
    [],
  );

  const handleOpenChange = (open: boolean) => {
    if (openRef.current === open) return;
    openRef.current = open;
    overlayRef.current(open);
  };

  return (
    <ContextMenu onOpenChange={handleOpenChange}>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent>
        <ThreadContextMenuItems id={id} onScheduleOpen={onScheduleOpen} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ThreadEditForm({
  edit,
  onClose,
  onSaved,
  onDeleted,
}: {
  edit: Edit;
  onClose: () => void;
  onSaved: () => void;
  onDeleted?: (id: string) => void;
}) {
  useTranslation();
  const [title, setTitle] = useState(edit.thread.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Message>();
  const inputRef = useRef<HTMLInputElement>(null);
  const deleting = edit.kind === "delete";
  const save = async () => {
    if (busy || (!deleting && !title.trim())) return;
    setBusy(true);
    setError(undefined);
    try {
      if (deleting) {
        await window.eta.deleteThread(edit.thread.id);
        onDeleted?.(edit.thread.id);
      } else {
        await window.eta.renameThread(edit.thread.id, title);
      }
      onSaved();
      onClose();
    } catch (error) {
      setError(describeError(error, String(error)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DialogContent variant="compact-form" initialFocus={deleting ? undefined : inputRef}>
      <form
        className="flex flex-col gap-3.5"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <DialogHeader
          icon={
            deleting ? (
              <Trash2 size={14} className="shrink-0 text-danger-text-600" aria-hidden="true" />
            ) : (
              <Pencil size={14} className="shrink-0 text-subtle" aria-hidden="true" />
            )
          }
          title={
            deleting
              ? t("chat:threadActions.deleteChatPermanently")
              : t("chat:threadActions.renameChat")
          }
          closeLabel={t("chat:threadActions.cancel")}
          disabled={busy}
          onClose={onClose}
        />
        {deleting ? (
          <p className="text-xs/5 text-subtle">
            {t("navigation:threadActions.deleteDescription", { title: edit.thread.title })}
          </p>
        ) : (
          <Input
            ref={inputRef}
            variant="tonal-compact"
            aria-label={t("chat:threadActions.chatName")}
            value={title}
            onValueChange={setTitle}
            onFocus={(event) => event.target.select()}
            disabled={busy}
          />
        )}
        {error && <Alert size="compact">{renderMessage(error)}</Alert>}
        <DialogFooter>
          <Button variant="ghost-muted" size="compact" disabled={busy} onClick={onClose}>
            {t("chat:threadActions.cancel")}
          </Button>
          <Button
            variant={deleting ? "ghost-destructive" : "default"}
            size="compact"
            type="submit"
            disabled={busy || (!deleting && !title.trim())}
          >
            {busy && <Spinner size="xs" />}
            {busy
              ? t("chat:threadActions.processing")
              : deleting
                ? t("chat:threadActions.deletePermanently")
                : t("chat:threadActions.save")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
