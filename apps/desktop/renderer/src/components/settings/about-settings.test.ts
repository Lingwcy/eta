// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vite-plus/test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { UpdateState } from "../../../../src/bridge.ts";
import { ToastProvider } from "@/components/ui/toast";
import { AboutSettings } from "./about-settings";

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function renderAbout(initialUpdate: UpdateState) {
  let pushUpdate: ((next: UpdateState) => void) | undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("eta", {
    appInfo: async () => ({ version: "0.1.232", platform: "darwin" }),
    updateState: async () => initialUpdate,
    subscribeUpdate: (listener: (next: UpdateState) => void) => {
      pushUpdate = listener;
      return () => {};
    },
    checkForUpdates: async () => ({ status: "checking" as const }),
    installUpdate: async () => {},
    openReleasePage: async () => {},
  });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(
        ToastProvider,
        null,
        createElement(AboutSettings, {
          autoCheck: true,
          backgroundOnClose: false,
          onBackgroundChange: () => {},
          busy: false,
          onAutoCheckChange: () => {},
        }),
      ),
    ),
  );
  return { container, pushUpdate: (next: UpdateState) => pushUpdate?.(next) };
}

test("AboutSettings shows a native progress bar during download and clears it once downloaded", async () => {
  const { container, pushUpdate } = await renderAbout({
    status: "downloading",
    version: "0.1.233",
    percent: 64,
  });

  const progress = container.querySelector<HTMLProgressElement>("progress");
  expect(progress).not.toBeNull();
  expect(progress?.value).toBe(64);
  expect(progress?.max).toBe(100);

  const checkButton = container.querySelector<HTMLButtonElement>("button");
  expect(checkButton?.disabled).toBe(true);

  await act(async () => {
    pushUpdate({ status: "downloaded", version: "0.1.233" });
  });

  expect(container.querySelector("progress")).toBeNull();
  const installButton = container.querySelector<HTMLButtonElement>("button");
  expect(installButton?.disabled).toBe(false);
});
