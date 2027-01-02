import {
  BookOpen,
  Clock,
  Copy,
  Download,
  FileDiff,
  FolderClosed,
  Monitor,
  Moon,
  PanelLeft,
  Pin,
  PinOff,
  Search,
  Settings,
  SquarePen,
  SquareTerminal,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { t } from "@/i18n";
import { themePreferences, type ThemePreference } from "../../../../src/appearance.ts";
import { settingsGroups, type SettingsCategory } from "../settings/settings-categories";
import type { SearchDialogProps } from "./search-dialog-props";

export interface PaletteActionItem {
  readonly id: string;
  readonly label: string;
  readonly kind: "action";
  readonly icon: LucideIcon;
  readonly shortcut: string;
  readonly detail?: string;
  readonly current?: boolean;
  readonly disabled: boolean;
  readonly run: () => void;
}

export interface PaletteActionGroup {
  readonly id: "quick-actions" | "appearance" | "settings";
  readonly label: string;
  readonly items: readonly PaletteActionItem[];
}

const THEME_MODES: Record<
  ThemePreference,
  {
    readonly icon: LucideIcon;
    readonly labelKey:
      | "navigation:threadSearchContent.appearanceSystem"
      | "navigation:threadSearchContent.appearanceLight"
      | "navigation:threadSearchContent.appearanceDark";
  }
> = {
  system: { icon: Monitor, labelKey: "navigation:threadSearchContent.appearanceSystem" },
  light: { icon: Sun, labelKey: "navigation:threadSearchContent.appearanceLight" },
  dark: { icon: Moon, labelKey: "navigation:threadSearchContent.appearanceDark" },
};

const SETTINGS_KEYWORD_KEYS = {
  accounts: "navigation:threadSearchContent.settingsKeywords.accounts",
  "api-keys": "navigation:threadSearchContent.settingsKeywords.apiKeys",
  bot: "navigation:threadSearchContent.settingsKeywords.bot",
  mobile: "navigation:threadSearchContent.settingsKeywords.mobile",
  appearance: "navigation:threadSearchContent.settingsKeywords.appearance",
  subagents: "navigation:threadSearchContent.settingsKeywords.subagents",
  conversations: "navigation:threadSearchContent.settingsKeywords.conversations",
  permissions: "navigation:threadSearchContent.settingsKeywords.permissions",
  tools: "navigation:threadSearchContent.settingsKeywords.tools",
  skills: "navigation:threadSearchContent.settingsKeywords.skills",
  storage: "navigation:threadSearchContent.settingsKeywords.storage",
  about: "navigation:threadSearchContent.settingsKeywords.about",
} as const satisfies Record<SettingsCategory, string>;

/** Matches whitespace-separated tokens case-insensitively across localized text fields. */
export function matchesCommandQuery(
  query: string,
  fields: readonly (string | undefined)[],
): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return true;
  const tokens = normalized.split(/\s+/u);
  const haystack = fields.filter(Boolean).join(" ").toLocaleLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/** Builds filtered Quick Actions, Appearance, and Settings groups for the command palette. */
export function buildCommandPaletteGroups(
  props: SearchDialogProps,
  query: string,
  mac: boolean,
): readonly PaletteActionGroup[] {
  const searching = query.trim().length > 0;
  const groups: PaletteActionGroup[] = [];

  const rawQuickActions: PaletteActionItem[] = [
    ...(props.onTogglePinChat
      ? [
          {
            id: "toggle-pin-chat",
            label: props.activeThreadPinned
              ? t("navigation:threadSearchContent.unpinChat")
              : t("navigation:threadSearchContent.pinChat"),
            kind: "action" as const,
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
            kind: "action" as const,
            icon: Search,
            shortcut: mac ? "⌘F" : "Ctrl+F",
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
            kind: "action" as const,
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
            kind: "action" as const,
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
            kind: "action" as const,
            icon: SquareTerminal,
            shortcut: "⌃`",
            disabled: false,
            run: props.onToggleTerminal,
          },
        ]
      : []),
    ...(props.onOpenDiff
      ? [
          {
            id: "code-diff",
            label: t("navigation:threadSearchContent.codeDiff"),
            kind: "action" as const,
            icon: FileDiff,
            shortcut: "",
            disabled: false,
            run: props.onOpenDiff,
          },
        ]
      : []),
    ...(props.onToggleSidebar
      ? [
          {
            id: "toggle-sidebar",
            label: t("navigation:threadSearchContent.toggleSidebar"),
            kind: "action" as const,
            icon: PanelLeft,
            shortcut: mac ? "⌘B" : "Ctrl+B",
            disabled: false,
            run: props.onToggleSidebar,
          },
        ]
      : []),
    ...(props.onSchedules
      ? [
          {
            id: "schedules",
            label: t("navigation:threadSearchContent.scheduledTasks"),
            kind: "action" as const,
            icon: Clock,
            shortcut: "",
            disabled: props.busy,
            run: props.onSchedules,
          },
        ]
      : []),
    ...(props.onOpenSettings
      ? [
          {
            id: "open-settings",
            label: t("navigation:threadSearchContent.settings"),
            kind: "action" as const,
            icon: Settings,
            shortcut: mac ? "⌘," : "Ctrl+,",
            disabled: props.busy,
            run: () => props.onOpenSettings?.(),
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
      shortcut: mac ? "⌘N" : "Ctrl+N",
      disabled: !props.canCreate,
      run: props.onNew,
    },
    {
      id: "choose",
      label: t("navigation:threadSearchContent.openFolder"),
      kind: "action",
      icon: FolderClosed,
      shortcut: mac ? "⌘O" : "Ctrl+O",
      disabled: props.busy,
      run: props.onChoose,
    },
  ];
  const quickActions = rawQuickActions.filter((action) =>
    matchesCommandQuery(query, [action.label]),
  );

  if (quickActions.length > 0) {
    groups.push({
      id: "quick-actions",
      label: t("navigation:threadSearchContent.quickActions"),
      items: quickActions,
    });
  }

  if (props.onThemeChange) {
    const onThemeChange = props.onThemeChange;
    const currentTheme = props.theme ?? "system";
    const appearanceGroupLabel = t("navigation:threadSearchContent.appearance");
    const appearanceKeywords = t("navigation:threadSearchContent.appearanceKeywords");
    const appearanceItems = themePreferences
      .map((mode): PaletteActionItem => {
        const config = THEME_MODES[mode];
        const current = currentTheme === mode;
        return {
          id: `appearance:${mode}`,
          label: t(config.labelKey),
          kind: "action",
          icon: config.icon,
          shortcut: "",
          current,
          disabled: props.busy || !props.library,
          run: () => {
            if (!current) onThemeChange(mode);
          },
        };
      })
      .filter((item) =>
        matchesCommandQuery(query, [item.label, appearanceGroupLabel, appearanceKeywords]),
      );

    if (appearanceItems.length > 0) {
      groups.push({
        id: "appearance",
        label: appearanceGroupLabel,
        items: appearanceItems,
      });
    }
  }

  // Only list individual settings sections when searching so the initial palette stays concise.
  if (searching && props.onOpenSettings) {
    const onOpenSettings = props.onOpenSettings;
    const settingsGroupLabel = t("navigation:threadSearchContent.settings");
    const settingsItems: PaletteActionItem[] = [];
    for (const section of settingsGroups()) {
      for (const item of section.items) {
        const keywords = t(SETTINGS_KEYWORD_KEYS[item.id]);
        if (
          !matchesCommandQuery(query, [
            item.label,
            item.title,
            section.label,
            settingsGroupLabel,
            keywords,
          ])
        ) {
          continue;
        }
        settingsItems.push({
          id: `setting:${item.id}`,
          label: item.label,
          kind: "action",
          icon: item.icon,
          shortcut: "",
          detail: section.label,
          disabled: props.busy,
          run: () => onOpenSettings(item.id),
        });
      }
    }
    if (settingsItems.length > 0) {
      groups.push({
        id: "settings",
        label: settingsGroupLabel,
        items: settingsItems,
      });
    }
  }

  return groups;
}
