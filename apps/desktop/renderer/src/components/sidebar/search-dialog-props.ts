import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { ThemePreference } from "../../../../src/appearance.ts";
import type { ThreadActivityDetail } from "@/agent/thread-activity";
import type { ThreadUnreadKind } from "@/agent/thread-unread";
import type { SettingsCategory } from "../settings/settings-categories";

export interface SearchDialogProps {
  library: DesktopLibrary | null;
  archived: boolean;
  busy: boolean;
  canCreate: boolean;
  runningThreadIds: ReadonlySet<string>;
  threadActivities?: ReadonlyMap<string, ThreadActivityDetail>;
  scheduledThreadIds?: ReadonlySet<string>;
  pinnedThreadIds?: ReadonlySet<string>;
  pinnedThreadOrder?: ReadonlyMap<string, number>;
  unreadThreads?: ReadonlyMap<string, ThreadUnreadKind>;
  activeThreadPinned?: boolean;
  theme?: ThemePreference;
  onThemeChange?: (theme: ThemePreference) => void;
  onTogglePinChat?: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onChoose: () => void;
  onSchedules?: () => void;
  onOpenSettings?: (category?: SettingsCategory) => void;
  onSkills: () => void;
  onToggleSidebar?: () => void;
  onToggleTerminal?: () => void;
  onOpenDiff?: () => void;
  onFindInChat?: () => void;
  onCopyChatMarkdown?: () => void;
  onSaveChatMarkdown?: () => void;
}
