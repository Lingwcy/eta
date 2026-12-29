// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { t } from "@/i18n";
import { dispatchCommand } from "../../../../src/main/ipc.ts";
import type { DesktopApplication } from "../../../../src/main/bootstrap.ts";
import { startMobileGateway } from "../../../../src/main/mobile/gateway.ts";
import { MobileSettings } from "./mobile-settings.tsx";

test("network switches coexist and closing the QR dialog retires its ticket", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "eta-pair-ui-"));
  const gateway = await startMobileGateway({
    dataRoot,
    hostId: randomUUID(),
    port: 0,
    route: async () => {},
    interfaces: () => [
      { address: "127.0.0.1", name: "en0", tailscale: false },
      { address: "::1", name: "tail", tailscale: true },
    ],
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const application = { mobile: gateway.command } satisfies Pick<DesktopApplication, "mobile">;
  vi.stubGlobal("eta", {
    mobile: (command: unknown) =>
      dispatchCommand(application as DesktopApplication, { type: "mobile", command }),
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const status = () => gateway.command({ action: "status" });
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text || item.getAttribute("aria-label") === text,
    )!;
  try {
    await act(async () => root.render(createElement(MobileSettings, { active: true })));
    const pair = () => button(t("settings:mobile.pair"));
    expect(pair().disabled).toBe(true);
    for (const toggle of document.querySelectorAll<HTMLElement>('[role="switch"]')) {
      await act(async () => {
        toggle.click();
        await status();
      });
    }
    expect((await status()).listening).toEqual(["127.0.0.1", "::1"]);
    vi.useFakeTimers();
    await act(async () => pair().click());
    const ticket = (await status()).invitationId;
    expect(ticket).toBeTruthy();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      t("settings:mobile.scan"),
    );
    await act(async () => button(t("settings:mobile.regenerate")).click());
    const refreshed = (await status()).invitationId;
    expect(refreshed).toBeTruthy();
    expect(refreshed).not.toBe(ticket);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const qr = dialog.querySelector("svg path[fill]")!;
    const exit = Promise.withResolvers<void>();
    Object.defineProperty(dialog, "getAnimations", { value: () => [{ finished: exit.promise }] });
    await act(async () => button(t("settings:mobile.close")).click());
    // The code must already be revoked but still occupy its space during the exit transition.
    await act(async () => {
      vi.advanceTimersToNextFrame();
    });
    expect(qr.isConnected).toBe(true);
    expect((await status()).invitationId).toBeUndefined();
    await act(async () => exit.resolve());
    expect(qr.isConnected).toBe(false);
    await act(async () => pair().click());
    const consumed = (await status()).invitationId!;
    expect(consumed).toBeTruthy();
    // The renderer sees the same invalidation when another window or a phone consumes the ticket.
    await gateway.command({ action: "cancel-pair", id: consumed });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => pair().click());
    expect((await status()).invitationId).toBeTruthy();
    await act(async () => root.render(createElement(MobileSettings, { active: false })));
    expect((await status()).invitationId).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    await gateway.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
