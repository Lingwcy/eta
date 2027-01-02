import { threadTitle } from "@/i18n/thread-title";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { ThreadContextMenu } from "../threads/thread-actions";
import { useMemo, useState } from "react";
import { Check, MessageSquare } from "lucide-react";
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
import { buildCommandPaletteGroups, type PaletteActionItem } from "./command-palette-actions";

import type { SearchDialogProps } from "./search-dialog-props";

interface ChatPaletteItem {
  readonly id: string;
  readonly label: string;
  readonly project: string;
  readonly kind: "chat";
  readonly worktree: boolean;
}

type PaletteItem = ChatPaletteItem | PaletteActionItem;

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
  const chats: ChatPaletteItem[] = (query.trim() ? matches : matches.slice(0, 9)).map(
    ({ thread, project }) => ({
      id: thread.id,
      label: threadTitle(thread),
      project,
      kind: "chat",
      worktree: worktrees.has(thread.workspaceId),
    }),
  );
  const mac = navigator.userAgent.includes("Mac");
  const actionGroups = buildCommandPaletteGroups(props, query, mac);
  const showChatsGroup = !query.trim() || chats.length > 0 || actionGroups.length === 0;
  const chatGroupLabel = props.archived
    ? t("navigation:threadSearchContent.archivedChats")
    : t("navigation:threadSearchContent.chat");
  const groups: { label: string; items: readonly PaletteItem[] }[] = [
    ...(showChatsGroup ? [{ label: chatGroupLabel, items: chats }] : []),
    ...actionGroups.map((group) => ({ label: group.label, items: group.items })),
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
          if (key === "n" || key === "o" || (key === "," && props.onOpenSettings)) {
            event.preventDefault();
            event.stopPropagation();
            if (key === "n" && props.canCreate) choose(props.onNew);
            if (key === "o" && !props.busy) choose(props.onChoose);
            if (key === "," && !props.busy && props.onOpenSettings) {
              const openSettings = props.onOpenSettings;
              choose(() => openSettings());
            }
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
          placeholder={t("navigation:threadSearchContent.searchPlaceholder")}
          onClear={query ? () => setQuery("") : undefined}
        />
        <CommandList>
          {showChatsGroup && (
            <CommandGroup>
              <CommandGroupLabel>{chatGroupLabel}</CommandGroupLabel>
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
                    <span className="max-w-28 truncate text-[11px] text-subtle">
                      {chat.project}
                    </span>
                    {index < 9 && <Kbd variant="badge">⌃{index + 1}</Kbd>}
                  </CommandItem>
                </ThreadContextMenu>
              ))}
              {!chats.length && (
                <p className="px-3 py-3 text-xs text-subtle">
                  {query.trim()
                    ? t("navigation:threadSearchContent.noMatchingChatsFound")
                    : t("navigation:threadSearchContent.noChatHistory")}
                </p>
              )}
            </CommandGroup>
          )}
          {actionGroups.map((group) => (
            <CommandGroup key={group.id}>
              <CommandGroupLabel>{group.label}</CommandGroupLabel>
              {group.items.map((action) => (
                <CommandItem
                  key={action.id}
                  variant="row"
                  value={action}
                  disabled={action.disabled}
                  onClick={() => choose(action.run)}
                >
                  <action.icon className="shrink-0 text-muted" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{action.label}</span>
                  {action.current && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-contrast/[0.065] px-1.5 py-px text-[10.5px]/3.5 font-medium text-strong">
                      <Check size={10} strokeWidth={2.4} aria-hidden="true" />
                      {t("navigation:tabListMenu.current")}
                    </span>
                  )}
                  {action.detail && (
                    <span className="max-w-28 shrink-0 truncate text-[11px] text-subtle">
                      {action.detail}
                    </span>
                  )}
                  {action.shortcut && <Kbd variant="badge">{action.shortcut}</Kbd>}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </Command>
    </DialogContent>
  );
}
