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

test("Ctrl+` and macOS Cmd+J trigger toggleTerminal, while non-macOS Ctrl+J does not", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const originalUserAgent = navigator.userAgent;

  const setUserAgent = (value: string) => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value });
  };

  try {
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    const tabs = new DesktopTabs();
    const toggleTerminal = vi.fn();

    function Harness() {
      useDesktopShortcuts(tabs, vi.fn(), vi.fn(), vi.fn(), toggleTerminal);
      return createElement("textarea", { "data-testid": "composer" });
    }

    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(createElement(Harness)));

    const composer = container.querySelector<HTMLTextAreaElement>('[data-testid="composer"]')!;

    // Ctrl+` works even from inside an editable textarea (both ` key and Backquote code).
    const backtickEvent = new KeyboardEvent("keydown", {
      key: "`",
      code: "Backquote",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => composer.dispatchEvent(backtickEvent));
    expect(backtickEvent.defaultPrevented).toBe(true);
    expect(toggleTerminal).toHaveBeenCalledTimes(1);

    const deadBackquoteEvent = new KeyboardEvent("keydown", {
      key: "Dead",
      code: "Backquote",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => composer.dispatchEvent(deadBackquoteEvent));
    expect(deadBackquoteEvent.defaultPrevented).toBe(true);
    expect(toggleTerminal).toHaveBeenCalledTimes(2);

    // macOS Cmd+J triggers toggleTerminal.
    const macCmdJ = new KeyboardEvent("keydown", {
      key: "j",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => window.dispatchEvent(macCmdJ));
    expect(macCmdJ.defaultPrevented).toBe(true);
    expect(toggleTerminal).toHaveBeenCalledTimes(3);

    // Non-macOS Ctrl+J does NOT trigger toggleTerminal, while Ctrl+` still does.
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    const linuxCtrlJ = new KeyboardEvent("keydown", {
      key: "j",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => window.dispatchEvent(linuxCtrlJ));
    expect(linuxCtrlJ.defaultPrevented).toBe(false);
    expect(toggleTerminal).toHaveBeenCalledTimes(3);

    const linuxBacktick = new KeyboardEvent("keydown", {
      key: "`",
      code: "Backquote",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => window.dispatchEvent(linuxBacktick));
    expect(linuxBacktick.defaultPrevented).toBe(true);
    expect(toggleTerminal).toHaveBeenCalledTimes(4);
  } finally {
    setUserAgent(originalUserAgent);
  }
});
