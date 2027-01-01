import type {
  DesktopNotificationRequest,
  DesktopNotificationResult,
} from "../../shared/notifications.ts";

export interface NativeNotificationHandle {
  show(): void;
  close(): void;
  on(event: "click" | "close" | "failed", listener: () => void): void;
  removeListener(event: "click" | "close" | "failed", listener: () => void): void;
}

export interface DesktopNotificationPreferences {
  readonly enabled: boolean;
  readonly sound: boolean;
}

export interface DesktopNotificationsOptions {
  readonly isSupported: () => boolean;
  readonly createNotification: (options: {
    readonly title: string;
    readonly body: string;
    readonly silent: boolean;
  }) => NativeNotificationHandle;
  readonly focusedContentsId: () => number | undefined;
  readonly onSelectThread: (threadId: string, preferredContentsId?: number) => void;
  readonly maxSeenEvents?: number;
}

interface ActiveNotificationEntry {
  readonly notification: NativeNotificationHandle;
  readonly release: () => void;
}

const DEFAULT_MAX_SEEN_EVENTS = 500;

/**
 * Coordinates native OS notifications across desktop windows, deduplicating events,
 * suppressing alerts for the focused thread, and retaining handles until dismissal.
 */
export function createDesktopNotifications(options: DesktopNotificationsOptions) {
  const maxSeenEvents = Math.max(1, options.maxSeenEvents ?? DEFAULT_MAX_SEEN_EVENTS);
  const activeThreads = new Map<number, string>();
  const activeByThread = new Map<string, ActiveNotificationEntry>();
  const seenEvents = new Set<string>();
  let enabled = true;
  let sound = true;
  let disposed = false;

  const rememberEvent = (eventKey: string) => {
    if (seenEvents.has(eventKey)) return;
    if (seenEvents.size >= maxSeenEvents) {
      const oldest = seenEvents.values().next().value;
      if (oldest !== undefined) seenEvents.delete(oldest);
    }
    seenEvents.add(eventKey);
  };

  const findWindowViewingThread = (threadId: string): number | undefined => {
    for (const [contentsId, activeId] of activeThreads) {
      if (activeId === threadId) return contentsId;
    }
    return undefined;
  };

  const isThreadFocused = (threadId: string): boolean => {
    const focused = options.focusedContentsId();
    return focused !== undefined && activeThreads.get(focused) === threadId;
  };

  const dismissThread = (threadId: string) => {
    const existing = activeByThread.get(threadId);
    if (!existing) return;
    existing.release();
    try {
      existing.notification.close();
    } catch {
      // Closing an already-dismissed OS notification is harmless.
    }
  };

  const dismissAll = () => {
    const entries = [...activeByThread.values()];
    activeByThread.clear();
    for (const entry of entries) {
      entry.release();
      try {
        entry.notification.close();
      } catch {
        // Ignore OS errors while shutting down or disabling notifications.
      }
    }
  };

  return {
    configure(preferences: Partial<DesktopNotificationPreferences>) {
      if (disposed) return;
      if (preferences.enabled !== undefined) enabled = preferences.enabled;
      if (preferences.sound !== undefined) sound = preferences.sound;
      if (!enabled) dismissAll();
    },

    setActiveThread(contentsId: number, threadId: string | null) {
      if (disposed) return;
      if (threadId === null) {
        activeThreads.delete(contentsId);
        return;
      }
      activeThreads.set(contentsId, threadId);
      if (options.focusedContentsId() === contentsId) {
        dismissThread(threadId);
      }
    },

    clearWindow(contentsId: number) {
      activeThreads.delete(contentsId);
    },

    dismissActiveForWindow(contentsId: number) {
      if (disposed) return;
      const threadId = activeThreads.get(contentsId);
      if (threadId !== undefined) dismissThread(threadId);
    },

    dismissThread,

    notify(request: DesktopNotificationRequest): DesktopNotificationResult {
      if (disposed) return { delivered: false, reason: "disposed" };
      if (!enabled) return { delivered: false, reason: "disabled" };
      if (!options.isSupported()) return { delivered: false, reason: "unsupported" };
      if (seenEvents.has(request.eventKey)) return { delivered: false, reason: "duplicate" };
      if (isThreadFocused(request.threadId)) {
        // Record the event so unfocused sibling windows do not emit a delayed duplicate.
        rememberEvent(request.eventKey);
        return { delivered: false, reason: "focused" };
      }

      let notification: NativeNotificationHandle;
      try {
        notification = options.createNotification({
          title: request.title,
          body: request.body,
          silent: !sound,
        });
      } catch {
        return { delivered: false, reason: "unsupported" };
      }

      dismissThread(request.threadId);

      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        notification.removeListener("click", onClick);
        notification.removeListener("close", onClose);
        notification.removeListener("failed", onFailed);
        if (activeByThread.get(request.threadId) === entry) {
          activeByThread.delete(request.threadId);
        }
      };

      const onClick = () => {
        release();
        if (!disposed) {
          options.onSelectThread(request.threadId, findWindowViewingThread(request.threadId));
        }
      };
      const onClose = () => release();
      const onFailed = () => release();

      const entry: ActiveNotificationEntry = { notification, release };
      activeByThread.set(request.threadId, entry);
      notification.on("click", onClick);
      notification.on("close", onClose);
      notification.on("failed", onFailed);

      try {
        notification.show();
      } catch {
        release();
        return { delivered: false, reason: "unsupported" };
      }
      rememberEvent(request.eventKey);
      return { delivered: true };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      dismissAll();
      activeThreads.clear();
      seenEvents.clear();
    },
  };
}

export type DesktopNotificationsController = ReturnType<typeof createDesktopNotifications>;
