import { describe, expect, test, vi } from "vite-plus/test";
import { createQuitGuard } from "./quit-guard.ts";

function makeEvent() {
  return { preventDefault: vi.fn() };
}

describe("createQuitGuard", () => {
  test("shuts down immediately without confirmation when no local tasks are running", async () => {
    const confirm = vi.fn(async () => false);
    const shutdown = vi.fn(async () => {});
    const quit = vi.fn();
    const scheduled: (() => void)[] = [];

    const guard = createQuitGuard({
      runningCount: () => 0,
      confirm,
      shutdown,
      quit,
      scheduleQuit: (cb) => scheduled.push(cb),
    });

    const first = makeEvent();
    guard.handleBeforeQuit(first);
    expect(first.preventDefault).toHaveBeenCalledOnce();
    expect(guard.isQuitting()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(scheduled).toHaveLength(1));
    expect(shutdown).toHaveBeenCalledOnce();
    scheduled[0]!();
    expect(quit).toHaveBeenCalledOnce();

    // Re-fired before-quit after shutdown completes lets Electron exit cleanly.
    const finalEvent = makeEvent();
    guard.handleBeforeQuit(finalEvent);
    expect(finalEvent.preventDefault).not.toHaveBeenCalled();
  });

  test("prompts while tasks are running, ignores duplicate quit attempts, and supports cancel then confirm", async () => {
    const firstDialog = Promise.withResolvers<boolean>();
    const secondDialog = Promise.withResolvers<boolean>();
    const confirm = vi
      .fn<(count: number) => Promise<boolean>>()
      .mockReturnValueOnce(firstDialog.promise)
      .mockReturnValueOnce(secondDialog.promise);
    const shutdown = vi.fn(async () => {});
    const quit = vi.fn();
    const onCancel = vi.fn();
    const scheduled: (() => void)[] = [];

    const guard = createQuitGuard({
      runningCount: () => 2,
      confirm,
      shutdown,
      quit,
      onCancel,
      scheduleQuit: (cb) => scheduled.push(cb),
    });

    // First Cmd+Q opens confirmation; second Cmd+Q while confirming does not open another dialog.
    const e1 = makeEvent();
    const e2 = makeEvent();
    guard.handleBeforeQuit(e1);
    guard.handleBeforeQuit(e2);
    expect(e1.preventDefault).toHaveBeenCalledOnce();
    expect(e2.preventDefault).toHaveBeenCalledOnce();
    expect(guard.isConfirming()).toBe(true);
    expect(guard.isQuitting()).toBe(false);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledWith(2);

    // Canceling returns to idle without shutting down.
    firstDialog.resolve(false);
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
    expect(guard.isConfirming()).toBe(false);
    expect(guard.isQuitting()).toBe(false);
    expect(shutdown).not.toHaveBeenCalled();

    // Confirming on a later quit transitions to shutdown and exits.
    const e3 = makeEvent();
    guard.handleBeforeQuit(e3);
    expect(e3.preventDefault).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    secondDialog.resolve(true);

    await vi.waitFor(() => expect(scheduled).toHaveLength(1));
    expect(guard.isQuitting()).toBe(true);
    expect(shutdown).toHaveBeenCalledOnce();
    scheduled[0]!();
    expect(quit).toHaveBeenCalledOnce();
  });

  test("prevents premature exit if another before-quit arrives while shutdown is still pending", async () => {
    const shutdownDone = Promise.withResolvers<void>();
    const shutdown = vi.fn(() => shutdownDone.promise);
    const quit = vi.fn();
    const scheduled: (() => void)[] = [];

    const guard = createQuitGuard({
      runningCount: () => 0,
      confirm: vi.fn(async () => true),
      shutdown,
      quit,
      scheduleQuit: (cb) => scheduled.push(cb),
    });

    const e1 = makeEvent();
    guard.handleBeforeQuit(e1);
    expect(e1.preventDefault).toHaveBeenCalledOnce();

    // Second before-quit during async teardown is still prevented until shutdown finishes.
    const e2 = makeEvent();
    guard.handleBeforeQuit(e2);
    expect(e2.preventDefault).toHaveBeenCalledOnce();
    expect(shutdown).toHaveBeenCalledOnce();

    shutdownDone.resolve();
    await vi.waitFor(() => expect(scheduled).toHaveLength(1));
    scheduled[0]!();
    expect(quit).toHaveBeenCalledOnce();

    const e3 = makeEvent();
    guard.handleBeforeQuit(e3);
    expect(e3.preventDefault).not.toHaveBeenCalled();
  });

  test("skips confirmation when disabled via settings or bypassed for update install", async () => {
    const confirm = vi.fn(async () => false);
    const shutdown = vi.fn(async () => {});
    const quit = vi.fn();

    const disabledGuard = createQuitGuard({
      runningCount: () => 3,
      confirm,
      shutdown,
      quit,
      scheduleQuit: (cb) => cb(),
    });
    disabledGuard.configure(false);
    disabledGuard.handleBeforeQuit(makeEvent());
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
    expect(confirm).not.toHaveBeenCalled();

    const quit2 = vi.fn();
    const bypassedGuard = createQuitGuard({
      runningCount: () => 3,
      confirm,
      shutdown,
      quit: quit2,
      scheduleQuit: (cb) => cb(),
    });
    bypassedGuard.bypassConfirmation();
    bypassedGuard.handleBeforeQuit(makeEvent());
    await vi.waitFor(() => expect(quit2).toHaveBeenCalledOnce());
    expect(confirm).not.toHaveBeenCalled();
  });

  test("recovers to idle if confirm dialog throws and still quits if shutdown rejects", async () => {
    const onCancel = vi.fn();
    const quit = vi.fn();
    const guard = createQuitGuard({
      runningCount: () => 1,
      confirm: vi
        .fn()
        .mockRejectedValueOnce(new Error("dialog failed"))
        .mockResolvedValueOnce(true),
      shutdown: vi.fn().mockRejectedValue(new Error("cleanup failed")),
      quit,
      onCancel,
      scheduleQuit: (cb) => cb(),
    });

    guard.handleBeforeQuit(makeEvent());
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
    expect(guard.isQuitting()).toBe(false);

    guard.handleBeforeQuit(makeEvent());
    await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
    expect(guard.isQuitting()).toBe(true);
  });
});
