import { threadTitle } from "@/i18n/thread-title";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { ThreadContextMenu } from "../threads/thread-actions";
import { useMemo, useState } from "react";
import {
  Clock,
  Copy,
  Download,
  FolderClosed,
  MessageSquare,
  Pin,
  PinOff,
  Search,
  SquarePen,
  BookOpen,
  SquareTerminal,
} from "lucide-react";
import { sortThreadsWithPins } from "@/agent/thread-pins";
import { DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { ThreadItemStatus } from "./thread-item-status";
import { searchThreads } from "./search-threads";

import type { SearchDialogProps } from "./search-dialog-props";

export function ThreadSearchContent(props: SearchDialogProps & { onClose: () => void }) {
  useTranslation();
  const [query, setQuery] = useState("");
  const worktrees = useMemo(
    () =>
      new Set(
        props.library?.workspaces
          .filter((workspace) => workspace.kind === "worktree")
          .map((workspace) => workspace.id),
      ),
    [props.library],
  );
  const rawMatches = searchThreads(props.library, query, props.archived);
  const matches = sortThreadsWithPins(
    rawMatches.map((entry) => ({ ...entry, id: entry.thread.id })),
    props.pinnedThreadOrder,
  );
  const chats = (query.trim() ? matches : matches.slice(0, 9)).map(({ thread, project }) => ({
    id: thread.id,
    label: threadTitle(thread),
    project,
    kind: "chat",
    worktree: worktrees.has(thread.workspaceId),
  }));
  const actionSearch = query.trim().toLocaleLowerCase();
  const actions = [
    ...(props.onTogglePinChat
      ? [
          {
            id: "toggle-pin-chat",
            label: props.activeThreadPinned
              ? t("navigation:threadSearchContent.unpinChat")
              : t("navigation:threadSearchContent.pinChat"),
            kind: "action",
            icon: props.activeThreadPinned ? PinOff : Pin,
            shortcut: "",
            disabled: false,
            run: props.onTogglePinChat,
          },
        ]
      : []),
    ...(props.onFindInChat
      ? [
          {
            id: "find-in-chat",
            label: t("navigation:threadSearchContent.findInChat"),
            kind: "action",
            icon: Search,
            shortcut: navigator.userAgent.includes("Mac") ? "⌘F" : "Ctrl+F",
            disabled: false,
            run: props.onFindInChat,
          },
        ]
      : []),
    ...(props.onCopyChatMarkdown
      ? [
          {
            id: "copy-chat-markdown",
            label: t("navigation:threadSearchContent.copyChatAsMarkdown"),
            kind: "action",
            icon: Copy,
            shortcut: "",
            disabled: props.busy,
            run: props.onCopyChatMarkdown,
          },
        ]
      : []),
    ...(props.onSaveChatMarkdown
      ? [
          {
            id: "save-chat-markdown",
            label: t("navigation:threadSearchContent.saveChatAsMarkdown"),
            kind: "action",
            icon: Download,
            shortcut: "",
            disabled: props.busy,
            run: props.onSaveChatMarkdown,
          },
        ]
      : []),
    ...(props.onToggleTerminal
      ? [
          {
            id: "terminal",
            label: t("navigation:threadSearchContent.toggleTerminal"),
            kind: "action",
            icon: SquareTerminal,
            shortcut: "⌃`",
            disabled: false,
            run: props.onToggleTerminal,
          },
        ]
      : []),
    ...(props.onSchedules
      ? [
          {
            id: "schedules",
            label: t("navigation:threadSearchContent.scheduledTasks"),
            kind: "action",
            icon: Clock,
            shortcut: "",
            disabled: props.busy,
            run: props.onSchedules,
          },
        ]
      : []),
    {
      id: "skills",
      label: t("navigation:threadSearchContent.skillSettings"),
      kind: "action",
      icon: BookOpen,
      shortcut: "",
      disabled: props.busy,
      run: props.onSkills,
    },
    {
      id: "new",
      label: t("navigation:threadSearchContent.newChat"),
      kind: "action",
      icon: SquarePen,
      shortcut: "⌘N",
      disabled: !props.canCreate,
      run: props.onNew,
    },
    {
      id: "choose",
      label: t("navigation:threadSearchContent.openFolder"),
      kind: "action",
      icon: FolderClosed,
      shortcut: "⌘O",
      disabled: props.busy,
      run: props.onChoose,
    },
  ].filter((action) => !actionSearch || action.label.toLocaleLowerCase().includes(actionSearch));
  const groups = [
    {
      label: props.archived
        ? t("navigation:threadSearchContent.archivedChats")
        : t("navigation:threadSearchContent.chat"),
      items: chats,
    },
    { label: t("navigation:threadSearchContent.quickActions"), items: actions },
  ];
  const choose = (action: () => void) => {
    props.onClose();
    action();
  };
  return (
    <DialogContent
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.ctrlKey && /^[1-9]$/.test(event.key)) {
          const chat = chats[Number(event.key) - 1];
          if (chat) {
            event.preventDefault();
            event.stopPropagation();
            choose(() => props.onSelect(chat.id));
          }
        }
        if (event.metaKey || event.ctrlKey) {
          const key = event.key.toLowerCase();
          if (key === "n" || key === "o") {
            event.preventDefault();
            event.stopPropagation();
            if (key === "n" && props.canCreate) choose(props.onNew);
            if (key === "o" && !props.busy) choose(props.onChoose);
          }
        }
      }}
    >
      <DialogTitle className="sr-only">
        {t("navigation:threadSearchContent.searchChats")}
      </DialogTitle>
      <Command
        items={groups}
        mode="none"
        inline
        open
        autoHighlight="always"
        value={query}
        onValueChange={setQuery}
        itemToStringValue={(item) => item.label}
      >
        <CommandInput
          variant="search"
          aria-label={t("navigation:threadSearchContent.searchChats")}
          placeholder={t("navigation:threadSearchContent.searchChats")}
        />
        <CommandList>
          <CommandGroup>
            <CommandGroupLabel>
              {props.archived
                ? t("navigation:threadSearchContent.archivedChats")
                : t("navigation:threadSearchContent.chat")}
            </CommandGroupLabel>
            {chats.map((chat, index) => (
              <ThreadContextMenu key={chat.id} id={chat.id} onScheduleOpen={props.onClose}>
                <CommandItem
                  variant="row"
                  value={chat}
                  onClick={() => choose(() => props.onSelect(chat.id))}
                >
                  <MessageSquare size={14} className="shrink-0 text-muted" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{chat.label}</span>
                  <ThreadItemStatus
                    running={props.runningThreadIds.has(chat.id)}
                    activity={props.threadActivities?.get(chat.id)}
                    scheduled={props.scheduledThreadIds?.has(chat.id) ?? false}
                    worktree={chat.worktree}
                    pinned={props.pinnedThreadIds?.has(chat.id) ?? false}
                    unread={props.unreadThreads?.get(chat.id)}
                  />
                  <span className="max-w-28 truncate text-[11px] text-subtle">{chat.project}</span>
                  {index < 9 && <Kbd variant="badge">⌃{index + 1}</Kbd>}
                </CommandItem>
              </ThreadContextMenu>
            ))}
            {!chats.length && (
              <p className="px-4 py-3 text-[13px] text-subtle">
                {query.trim()
                  ? t("navigation:threadSearchContent.noMatchingChatsFound")
                  : t("navigation:threadSearchContent.noChatHistory")}
              </p>
            )}
          </CommandGroup>
          {actions.length > 0 && (
            <CommandGroup>
              <CommandGroupLabel>
                {t("navigation:threadSearchContent.quickActions")}
              </CommandGroupLabel>
              {actions.map((action) => (
                <CommandItem
                  key={action.id}
                  variant="row"
                  value={action}
                  disabled={action.disabled}
                  onClick={() => choose(action.run)}
                >
                  <action.icon aria-hidden="true" />
                  <span className="flex-1">{action.label}</span>
                  {action.shortcut && <Kbd variant="badge">{action.shortcut}</Kbd>}
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </DialogContent>
  );
}
