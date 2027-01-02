import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { UpdateState } from "../../bridge.ts";
import { createUpdater } from "./updater.ts";

class FakeBackend extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  checkForUpdates = vi.fn(async () => {
    this.emit("checking-for-update");
    return null;
  });
  quitAndInstall = vi.fn();
}

function fixture(autoCheck = false) {
  const backend = new FakeBackend();
  const states: UpdateState[] = [];
  const updater = createUpdater({
    backend: backend as unknown as Parameters<typeof createUpdater>[0]["backend"],
    autoCheck,
    broadcast: (state) => states.push(state),
  });
  return { backend, states, updater };
}

afterEach(() => {
  vi.useRealTimers();
});

test("development builds report unsupported and never schedule checks", async () => {
  vi.useFakeTimers();
  const updater = createUpdater({ backend: undefined, autoCheck: true, broadcast: () => {} });
  expect(await updater.check()).toEqual({ status: "unsupported" });
  expect(vi.getTimerCount()).toBe(0);
  expect(() => updater.install()).toThrow();
});

test("a found update downloads in the background and becomes installable", async () => {
  const { backend, states, updater } = fixture();
  expect(backend.autoDownload).toBe(true);
  await updater.check();
  backend.emit("update-available", { version: "0.0.3" });
  backend.emit("download-progress", { percent: 12.2 });
  backend.emit("download-progress", { percent: 12.9 });
  backend.emit("download-progress", { percent: 40.1 });
  backend.emit("update-downloaded", { version: "0.0.3" });
  expect(states).toEqual([
    { status: "checking" },
    { status: "available", version: "0.0.3" },
    { status: "downloading", version: "0.0.3", percent: 12 },
    { status: "downloading", version: "0.0.3", percent: 40 },
    { status: "downloaded", version: "0.0.3" },
  ]);
  updater.install();
  expect(backend.quitAndInstall).toHaveBeenCalledOnce();
});

test("later checks do not hide an update that is ready to install", async () => {
  const { backend, updater } = fixture();
  backend.emit("update-downloaded", { version: "0.0.3" });
  await updater.check();
  backend.emit("error", new Error("offline"));
  expect(backend.checkForUpdates).not.toHaveBeenCalled();
  expect(updater.state()).toEqual({ status: "downloaded", version: "0.0.3" });
});

test("failures keep only the first line and point at the release page", async () => {
  const { backend, updater } = fixture();
  backend.checkForUpdates.mockImplementationOnce(async () => {
    const error = new Error("HttpError: 404\nHeaders: {...}");
    backend.emit("error", error);
    throw error;
  });
  const state = await updater.check();
  expect(state).toMatchObject({ status: "error", message: "检查更新失败：HttpError: 404" });
  expect(state.status === "error" && state.releaseUrl).toContain("/releases/latest");
});

test("turning automatic checks off stops the schedule, and back on restores it", async () => {
  vi.useFakeTimers();
  const { backend, updater } = fixture(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(backend.checkForUpdates).toHaveBeenCalledOnce();
  backend.emit("update-not-available");
  updater.setAutoCheck(false);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000);
  expect(backend.checkForUpdates).toHaveBeenCalledOnce();
  updater.setAutoCheck(true);
  expect(vi.getTimerCount()).toBe(2);
  // Saving unrelated settings repeats the same value and must not restart the cadence.
  updater.setAutoCheck(true);
  expect(vi.getTimerCount()).toBe(2);
});

test("clamps non-finite or out-of-range progress, coalesces concurrent checks, and stays silent after dispose", async () => {
  const { backend, states, updater } = fixture();
  const deferred = Promise.withResolvers<null>();
  backend.checkForUpdates.mockImplementationOnce(() => deferred.promise);

  // Two concurrent check() calls before checking-for-update fires must invoke backend once.
  const first = updater.check();
  const second = updater.check();
  expect(backend.checkForUpdates).toHaveBeenCalledTimes(1);
  deferred.resolve(null);
  await Promise.all([first, second]);

  backend.emit("update-available", { version: "0.0.4" });
  backend.emit("download-progress", { percent: Number.NaN });
  backend.emit("download-progress", { percent: Number.NaN });
  backend.emit("download-progress", { percent: -5 });
  backend.emit("download-progress", { percent: 150 });
  backend.emit("download-progress", { percent: 100.9 });
  expect(states).toEqual([
    { status: "available", version: "0.0.4" },
    { status: "downloading", version: "0.0.4", percent: 0 },
    { status: "downloading", version: "0.0.4", percent: 100 },
  ]);

  updater.dispose();
  const countAfterDispose = states.length;
  expect(backend.listenerCount("checking-for-update")).toBe(0);
  expect(backend.listenerCount("download-progress")).toBe(0);
  expect(backend.listenerCount("update-downloaded")).toBe(0);
  backend.emit("update-downloaded", { version: "0.0.4" });
  backend.emit("error", new Error("late error"));
  expect(states).toHaveLength(countAfterDispose);
  updater.setAutoCheck(true);
  await updater.check();
  expect(backend.checkForUpdates).toHaveBeenCalledTimes(1);
});

test("recovers from checkForUpdates rejection when backend does not emit an error event", async () => {
  const { backend, states, updater } = fixture();
  backend.checkForUpdates.mockImplementationOnce(async () => {
    backend.emit("checking-for-update");
    throw new Error("missing app-update.yml\nstack detail");
  });

  const failed = await updater.check();
  expect(failed).toMatchObject({
    status: "error",
    message: "检查更新失败：missing app-update.yml",
  });
  expect(states).toEqual([
    { status: "checking" },
    expect.objectContaining({ status: "error", message: "检查更新失败：missing app-update.yml" }),
  ]);

  // Updater must not stay stuck in "checking"; a later check must still run.
  backend.checkForUpdates.mockImplementationOnce(async () => {
    backend.emit("checking-for-update");
    backend.emit("update-not-available");
    return null;
  });
  expect(await updater.check()).toEqual({ status: "not-available" });
  expect(backend.checkForUpdates).toHaveBeenCalledTimes(2);
});

test("invokes onBeforeInstall only when an update is downloaded and about to install", () => {
  const backend = new FakeBackend();
  const onBeforeInstall = vi.fn();
  const updater = createUpdater({
    backend: backend as unknown as Parameters<typeof createUpdater>[0]["backend"],
    autoCheck: false,
    broadcast: () => {},
    onBeforeInstall,
  });

  expect(() => updater.install()).toThrow();
  expect(onBeforeInstall).not.toHaveBeenCalled();

  backend.emit("update-downloaded", { version: "0.0.5" });
  updater.install();
  expect(onBeforeInstall).toHaveBeenCalledOnce();
  expect(backend.quitAndInstall).toHaveBeenCalledOnce();
  expect(onBeforeInstall.mock.invocationCallOrder[0]).toBeLessThan(
    backend.quitAndInstall.mock.invocationCallOrder[0]!,
  );
});
