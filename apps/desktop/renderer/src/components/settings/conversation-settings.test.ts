// @vitest-environment jsdom
import { act, createElement, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { setup } from "../../../../src/main/tests/runtime-fixture.ts";
import { dispatchCommand } from "../../../../src/main/ipc.ts";
import type { DesktopApplication } from "../../../../src/main/bootstrap.ts";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import { DesktopLibraryClient } from "@/desktop/library-client";
import { settingsPanels } from "./settings-panels";
import { t } from "@/i18n";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("conversation notification toggles persist through IPC and hide sound while disabled", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const f = await setup();
  const application = {
    updateSettings: (patch) => f.runtime.runPromise(f.settings.update(patch)),
  } satisfies Pick<DesktopApplication, "updateSettings">;
  const bridge = {
    library: async (): Promise<DesktopLibrary> => ({
      projects: [],
      workspaces: [],
      threads: [],
      models: [],
      providers: [],
      credentials: [],
      settings: await f.runtime.runPromise(f.settings.read),
    }),
    updateSettings: async (patch: Parameters<DesktopApplication["updateSettings"]>[0]) =>
      dispatchCommand(application as DesktopApplication, { type: "settings", patch }) as ReturnType<
        DesktopApplication["updateSettings"]
      >,
    subscribeLibrary: (notify: () => void) => f.settings.subscribe(notify),
  };
  vi.stubGlobal("eta", bridge);
  const client = new DesktopLibraryClient(bridge);
  const View = () => {
    const state = useSyncExternalStore(client.subscribe, client.getSnapshot);
    if (!state.library) return null;
    return settingsPanels.conversations({
      library: state.library,
      busy: state.busy,
      active: true,
      updateSettings: (patch) => client.updateSettings(patch),
      act: (action) => action(),
      reconnect() {},
      refreshAuthentication: async () => {},
    });
  };
  document.body.append(document.createElement("div"));
  root = createRoot(document.body.firstElementChild!);
  try {
    await act(async () => {
      client.connect();
      root!.render(createElement(View));
    });
    const notificationsToggle = () =>
      document.querySelector<HTMLButtonElement>(
        `button[aria-label="${t("settings:conversationSettings.desktopNotifications")}"]`,
      );
    const soundToggle = () =>
      document.querySelector<HTMLButtonElement>(
        `button[aria-label="${t("settings:conversationSettings.notificationSound")}"]`,
      );
    const quitGuardToggle = () =>
      document.querySelector<HTMLButtonElement>(
        `button[aria-label="${t("settings:conversationSettings.confirmQuitWhileRunning")}"]`,
      );

    expect(notificationsToggle()?.getAttribute("aria-checked")).toBe("true");
    expect(soundToggle()?.getAttribute("aria-checked")).toBe("true");
    expect(quitGuardToggle()?.getAttribute("aria-checked")).toBe("true");

    // Turning off quit confirmation persists confirmQuitWhileRunning: false.
    await act(async () => {
      quitGuardToggle()!.click();
      await expect.poll(() => client.getSnapshot().busy).toBe(false);
    });
    expect(await f.runtime.runPromise(f.settings.read)).toMatchObject({
      confirmQuitWhileRunning: false,
    });
    expect(quitGuardToggle()?.getAttribute("aria-checked")).toBe("false");

    // Turning it back on persists confirmQuitWhileRunning: true.
    await act(async () => {
      quitGuardToggle()!.click();
      await expect.poll(() => client.getSnapshot().busy).toBe(false);
    });
    expect(await f.runtime.runPromise(f.settings.read)).toMatchObject({
      confirmQuitWhileRunning: true,
    });
    expect(quitGuardToggle()?.getAttribute("aria-checked")).toBe("true");

    // Turning off sound persists desktopNotificationSound: false while keeping notifications on.
    await act(async () => {
      soundToggle()!.click();
      await expect.poll(() => client.getSnapshot().busy).toBe(false);
    });
    expect(await f.runtime.runPromise(f.settings.read)).toMatchObject({
      desktopNotificationSound: false,
    });
    expect(soundToggle()?.getAttribute("aria-checked")).toBe("false");

    // Turning off desktop notifications hides the sound control and persists desktopNotifications: false.
    await act(async () => {
      notificationsToggle()!.click();
      await expect.poll(() => client.getSnapshot().busy).toBe(false);
    });
    expect(await f.runtime.runPromise(f.settings.read)).toMatchObject({
      desktopNotifications: false,
      desktopNotificationSound: false,
    });
    expect(notificationsToggle()?.getAttribute("aria-checked")).toBe("false");
    expect(soundToggle()).toBeNull();

    // Turning desktop notifications back on restores the sound control with its saved state.
    await act(async () => {
      notificationsToggle()!.click();
      await expect.poll(() => client.getSnapshot().busy).toBe(false);
    });
    expect(await f.runtime.runPromise(f.settings.read)).toMatchObject({
      desktopNotifications: true,
      desktopNotificationSound: false,
    });
    expect(notificationsToggle()?.getAttribute("aria-checked")).toBe("true");
    expect(soundToggle()?.getAttribute("aria-checked")).toBe("false");
  } finally {
    client.dispose();
  }
});
