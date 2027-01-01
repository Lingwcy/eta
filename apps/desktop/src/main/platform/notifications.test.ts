import { expect, test, vi } from "vite-plus/test";
import { createDesktopNotifications, type NativeNotificationHandle } from "./notifications.ts";
import type { DesktopNotificationRequest } from "../../shared/notifications.ts";

class FakeNotification implements NativeNotificationHandle {
  readonly shown = vi.fn();
  readonly closed = vi.fn();
  private readonly listeners = new Map<"click" | "close" | "failed", Set<() => void>>();

  constructor(
    readonly options: {
      readonly title: string;
      readonly body: string;
      readonly silent: boolean;
    },
  ) {}

  show() {
    this.shown();
  }

  close() {
    this.closed();
  }

  on(event: "click" | "close" | "failed", listener: () => void) {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  removeListener(event: "click" | "close" | "failed", listener: () => void) {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: "click" | "close" | "failed") {
    const callbacks = Array.from(this.listeners.get(event) ?? []);
    for (const listener of callbacks) listener();
  }

  listenerCount(event: "click" | "close" | "failed") {
    return this.listeners.get(event)?.size ?? 0;
  }
}

function makeRequest(
  overrides: Partial<DesktopNotificationRequest> = {},
): DesktopNotificationRequest {
  return {
    eventKey: "run:t1:op1:completed",
    threadId: "t1",
    kind: "completed",
    title: "Fix tests",
    body: "All checks pass.",
    ...overrides,
  };
}

test("delivers native notifications, respects sound preference, and routes click to thread", () => {
  const created: FakeNotification[] = [];
  let focusedWindow: number | undefined = 1;
  const onSelectThread = vi.fn();
  const controller = createDesktopNotifications({
    isSupported: () => true,
    createNotification: (options) => {
      const handle = new FakeNotification(options);
      created.push(handle);
      return handle;
    },
    focusedContentsId: () => focusedWindow,
    onSelectThread,
  });

  controller.setActiveThread(1, "other-thread");
  controller.setActiveThread(2, "t1");

  expect(controller.notify(makeRequest())).toEqual({ delivered: true });
  expect(created).toHaveLength(1);
  expect(created[0]!.options).toEqual({
    title: "Fix tests",
    body: "All checks pass.",
    silent: false,
  });
  expect(created[0]!.shown).toHaveBeenCalledTimes(1);

  // Clicking releases listeners and routes to the window currently viewing that thread.
  created[0]!.emit("click");
  expect(onSelectThread).toHaveBeenCalledWith("t1", 2);
  expect(created[0]!.listenerCount("click")).toBe(0);
  expect(created[0]!.listenerCount("close")).toBe(0);

  // Sound toggle maps to silent: true on subsequent notifications.
  controller.configure({ sound: false });
  focusedWindow = undefined;
  expect(
    controller.notify(makeRequest({ eventKey: "run:t1:op2:completed", body: "Done quietly." })),
  ).toEqual({ delivered: true });
  expect(created[1]!.options.silent).toBe(true);

  controller.dispose();
  expect(created[1]!.closed).toHaveBeenCalledTimes(1);
});

test("suppresses focused thread, deduplicates across windows, and replaces stale per-thread banners", () => {
  const created: FakeNotification[] = [];
  let focusedWindow: number | undefined = 1;
  const controller = createDesktopNotifications({
    isSupported: () => true,
    createNotification: (options) => {
      const handle = new FakeNotification(options);
      created.push(handle);
      return handle;
    },
    focusedContentsId: () => focusedWindow,
    onSelectThread: vi.fn(),
  });

  // Focused window viewing t1 suppresses notifications for t1 and records eventKey.
  controller.setActiveThread(1, "t1");
  expect(controller.notify(makeRequest({ eventKey: "run:t1:op1:completed" }))).toEqual({
    delivered: false,
    reason: "focused",
  });
  expect(created).toHaveLength(0);

  // Even if focus leaves immediately, a sibling window reporting the same event is deduped.
  focusedWindow = undefined;
  expect(controller.notify(makeRequest({ eventKey: "run:t1:op1:completed" }))).toEqual({
    delivered: false,
    reason: "duplicate",
  });
  expect(created).toHaveLength(0);

  // A new event for t1 delivers while unfocused, and a second event for t1 replaces the first.
  expect(
    controller.notify(makeRequest({ eventKey: "approval:t1:req1", kind: "approval" })),
  ).toEqual({ delivered: true });
  expect(created).toHaveLength(1);
  expect(controller.notify(makeRequest({ eventKey: "run:t1:op2:completed" }))).toEqual({
    delivered: true,
  });
  expect(created).toHaveLength(2);
  expect(created[0]!.closed).toHaveBeenCalledTimes(1);
  expect(created[0]!.listenerCount("click")).toBe(0);

  // Focusing the window on t1 dismisses the open banner.
  focusedWindow = 1;
  controller.dismissActiveForWindow(1);
  expect(created[1]!.closed).toHaveBeenCalledTimes(1);
  expect(created[1]!.listenerCount("close")).toBe(0);
});

test("enforces disabled/unsupported states, bounded dedup memory, and prototype-safe thread IDs", () => {
  const created: FakeNotification[] = [];
  let supported = false;
  const onSelectThread = vi.fn();
  const controller = createDesktopNotifications({
    isSupported: () => supported,
    createNotification: (options) => {
      const handle = new FakeNotification(options);
      created.push(handle);
      return handle;
    },
    focusedContentsId: () => undefined,
    onSelectThread,
    maxSeenEvents: 2,
  });

  expect(controller.notify(makeRequest())).toEqual({ delivered: false, reason: "unsupported" });

  supported = true;
  controller.configure({ enabled: false });
  expect(controller.notify(makeRequest())).toEqual({ delivered: false, reason: "disabled" });
  expect(created).toHaveLength(0);

  // Re-enabling delivers the event because disabled did not poison seenEvents.
  controller.configure({ enabled: true });
  expect(controller.notify(makeRequest({ eventKey: "e1", threadId: "__proto__" }))).toEqual({
    delivered: true,
  });
  expect(controller.notify(makeRequest({ eventKey: "e2", threadId: "constructor" }))).toEqual({
    delivered: true,
  });
  expect(created).toHaveLength(2);

  // Disabling closes any open banners cleanly.
  controller.configure({ enabled: false });
  expect(created[0]!.closed).toHaveBeenCalledTimes(1);
  expect(created[1]!.closed).toHaveBeenCalledTimes(1);

  // Evicting oldest seen event key keeps memory bounded at maxSeenEvents.
  controller.configure({ enabled: true });
  expect(controller.notify(makeRequest({ eventKey: "e3", threadId: "t3" }))).toEqual({
    delivered: true,
  });
  expect(controller.notify(makeRequest({ eventKey: "e1", threadId: "__proto__" }))).toEqual({
    delivered: true,
  });

  // Clearing a window forgets its active thread, and failed/disposed states are safe.
  controller.setActiveThread(9, "t3");
  controller.clearWindow(9);
  created.at(-1)!.emit("failed");
  expect(created.at(-1)!.listenerCount("click")).toBe(0);

  controller.dispose();
  expect(controller.notify(makeRequest({ eventKey: "e4" }))).toEqual({
    delivered: false,
    reason: "disposed",
  });
});

test("handles createNotification and show failures without throwing or poisoning deduplication", () => {
  const created: FakeNotification[] = [];
  let mode: "throw-create" | "throw-show" | "ok" = "throw-create";
  const controller = createDesktopNotifications({
    isSupported: () => true,
    createNotification: (options) => {
      if (mode === "throw-create") throw new Error("notification subsystem unavailable");
      const handle = new FakeNotification(options);
      if (mode === "throw-show") {
        handle.show = () => {
          throw new Error("show failed");
        };
      }
      created.push(handle);
      return handle;
    },
    focusedContentsId: () => undefined,
    onSelectThread: vi.fn(),
  });

  // Synchronous creation failure returns unsupported and does not poison seenEvents.
  expect(controller.notify(makeRequest({ eventKey: "retryable-1" }))).toEqual({
    delivered: false,
    reason: "unsupported",
  });

  // Synchronous show failure releases listeners and does not poison seenEvents.
  mode = "throw-show";
  expect(controller.notify(makeRequest({ eventKey: "retryable-1" }))).toEqual({
    delivered: false,
    reason: "unsupported",
  });
  expect(created[0]!.listenerCount("click")).toBe(0);
  expect(created[0]!.listenerCount("close")).toBe(0);
  expect(created[0]!.listenerCount("failed")).toBe(0);

  // Subsequent retry with the same eventKey succeeds once the OS subsystem recovers.
  mode = "ok";
  expect(controller.notify(makeRequest({ eventKey: "retryable-1" }))).toEqual({
    delivered: true,
  });
  expect(controller.notify(makeRequest({ eventKey: "retryable-1" }))).toEqual({
    delivered: false,
    reason: "duplicate",
  });
});
