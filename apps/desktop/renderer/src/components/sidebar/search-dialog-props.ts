import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { ThreadActivityDetail } from "@/agent/thread-activity";
import type { ThreadUnreadKind } from "@/agent/thread-unread";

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
  onTogglePinChat?: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onChoose: () => void;
  onSchedules?: () => void;
  onSkills: () => void;
  onToggleTerminal?: () => void;
  onFindInChat?: () => void;
  onCopyChatMarkdown?: () => void;
  onSaveChatMarkdown?: () => void;
}
