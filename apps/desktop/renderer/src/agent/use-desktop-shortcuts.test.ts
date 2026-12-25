// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { DesktopTabs } from "./desktop-tabs";
import { useDesktopShortcuts } from "./use-desktop-shortcuts";

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("Alt+ArrowLeft does not hijack word navigation inside editable fields, but toggles inspector elsewhere", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const tabs = new DesktopTabs();
  const toggleSidebar = vi.fn();
  const toggleInspector = vi.fn();
  const openSearch = vi.fn();

  function Harness() {
    useDesktopShortcuts(tabs, toggleSidebar, toggleInspector, openSearch);
    return createElement(
      "div",
      null,
      createElement("textarea", { "data-testid": "composer" }),
      createElement("input", { "data-testid": "search" }),
      createElement("button", { type: "button", "data-testid": "action" }, "Action"),
    );
  }

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(Harness)));

  const textarea = container.querySelector<HTMLTextAreaElement>('[data-testid="composer"]')!;
  const input = container.querySelector<HTMLInputElement>('[data-testid="search"]')!;
  const button = container.querySelector<HTMLButtonElement>('[data-testid="action"]')!;

  const textareaEvent = new KeyboardEvent("keydown", {
    key: "ArrowLeft",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    textarea.dispatchEvent(textareaEvent);
  });
  expect(textareaEvent.defaultPrevented).toBe(false);
  expect(toggleInspector).not.toHaveBeenCalled();

  const inputEvent = new KeyboardEvent("keydown", {
    key: "ArrowLeft",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    input.dispatchEvent(inputEvent);
  });
  expect(inputEvent.defaultPrevented).toBe(false);
  expect(toggleInspector).not.toHaveBeenCalled();

  const buttonEvent = new KeyboardEvent("keydown", {
    key: "ArrowLeft",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    button.dispatchEvent(buttonEvent);
  });
  expect(buttonEvent.defaultPrevented).toBe(true);
  expect(toggleInspector).toHaveBeenCalledOnce();
});
