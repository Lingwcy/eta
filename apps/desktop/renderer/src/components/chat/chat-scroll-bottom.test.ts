// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { i18n } from "@/i18n";
import type { ChatEntry } from "./chat-messages";
import {
  SCROLL_BOTTOM_HIDE_DISTANCE,
  SCROLL_BOTTOM_SHOW_DISTANCE,
  nextScrollBottomVisibility,
  transcriptOutputFingerprint,
  viewportDistanceFromEnd,
} from "./chat-scroll-bottom";
import { ChatScrollBottomButton } from "./chat-scroll-bottom-button";

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  await i18n.changeLanguage("zh-CN");
  vi.unstubAllGlobals();
});

test("viewportDistanceFromEnd clamps to zero and handles null or non-finite inputs", () => {
  expect(viewportDistanceFromEnd(null)).toBe(0);
  expect(
    viewportDistanceFromEnd({ scrollHeight: Number.NaN, clientHeight: 400, scrollTop: 0 }),
  ).toBe(0);
  expect(viewportDistanceFromEnd({ scrollHeight: 400, clientHeight: 400, scrollTop: 0 })).toBe(0);
  expect(viewportDistanceFromEnd({ scrollHeight: 1200, clientHeight: 400, scrollTop: 500 })).toBe(
    300,
  );
  expect(viewportDistanceFromEnd({ scrollHeight: 400, clientHeight: 500, scrollTop: 20 })).toBe(0);
});

test("nextScrollBottomVisibility applies show/hide hysteresis and ignores empty or unsettled views", () => {
  expect(
    nextScrollBottomVisibility({
      visible: false,
      distanceFromEnd: 500,
      hasMessages: false,
      settled: true,
    }),
  ).toBe(false);
  expect(
    nextScrollBottomVisibility({
      visible: false,
      distanceFromEnd: 500,
      hasMessages: true,
      settled: false,
    }),
  ).toBe(false);
  // Stays hidden through the show threshold.
  expect(
    nextScrollBottomVisibility({
      visible: false,
      distanceFromEnd: SCROLL_BOTTOM_SHOW_DISTANCE,
      hasMessages: true,
      settled: true,
    }),
  ).toBe(false);
  // Shows once scrolled beyond the show threshold.
  expect(
    nextScrollBottomVisibility({
      visible: false,
      distanceFromEnd: SCROLL_BOTTOM_SHOW_DISTANCE + 1,
      hasMessages: true,
      settled: true,
    }),
  ).toBe(true);
  // Remains visible inside the hysteresis band while returning toward the bottom.
  expect(
    nextScrollBottomVisibility({
      visible: true,
      distanceFromEnd: SCROLL_BOTTOM_HIDE_DISTANCE + 1,
      hasMessages: true,
      settled: true,
    }),
  ).toBe(true);
  // Hides immediately once within the end-follow threshold.
  expect(
    nextScrollBottomVisibility({
      visible: true,
      distanceFromEnd: SCROLL_BOTTOM_HIDE_DISTANCE,
      hasMessages: true,
      settled: true,
    }),
  ).toBe(false);
});

test("transcriptOutputFingerprint tracks tail appends and streaming growth", () => {
  expect(transcriptOutputFingerprint([])).toBe("");
  const user: ChatEntry = {
    id: "u1",
    sourceId: "u1",
    streaming: false,
    message: { role: "user", content: "Hello", timestamp: 1 },
  };
  const streamA: ChatEntry = {
    id: "stream",
    sourceId: "stream",
    streaming: true,
    message: fauxAssistantMessage([{ type: "thinking", thinking: "Step 1" }], { timestamp: 2 }),
  };
  const streamB: ChatEntry = {
    id: "stream",
    sourceId: "stream",
    streaming: true,
    message: fauxAssistantMessage(
      [
        { type: "thinking", thinking: "Step 1" },
        fauxToolCall("bash", { command: "ls" }, { id: "c1" }),
      ],
      { timestamp: 2 },
    ),
  };
  const streamC: ChatEntry = {
    id: "stream",
    sourceId: "stream",
    streaming: true,
    message: fauxAssistantMessage("Final answer", { timestamp: 2 }),
  };

  const fpUser = transcriptOutputFingerprint([user]);
  const fpA = transcriptOutputFingerprint([user, streamA]);
  const fpB = transcriptOutputFingerprint([user, streamB]);
  const fpC = transcriptOutputFingerprint([user, streamC]);

  expect(fpA).not.toBe(fpUser);
  expect(fpB).not.toBe(fpA);
  expect(fpC).not.toBe(fpB);
  expect(transcriptOutputFingerprint([user, streamC])).toBe(fpC);
});

test("ChatScrollBottomButton preserves composer focus on pointer down and recovers focus when hidden while keyboard-focused", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const onScrollToBottom = vi.fn();
  const onReturnFocus = vi.fn();

  await act(async () =>
    root!.render(
      createElement(ChatScrollBottomButton, {
        visible: true,
        hasNewOutput: false,
        onScrollToBottom,
        onReturnFocus,
      }),
    ),
  );

  const button = container.querySelector<HTMLButtonElement>("[data-scroll-to-bottom]")!;
  expect(button).not.toBeNull();
  expect(button.closest("[data-chat-find-ignore]")).not.toBeNull();
  expect(button.getAttribute("aria-label")).toBe("Scroll to bottom");
  expect(button.textContent).toBe("");

  // Mouse pointer-down prevents default so an active composer input keeps focus.
  const pointerDown = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
  button.dispatchEvent(pointerDown);
  expect(pointerDown.defaultPrevented).toBe(true);

  // Switching to unread output displays the compact label and updates aria-label.
  await act(async () =>
    root!.render(
      createElement(ChatScrollBottomButton, {
        visible: true,
        hasNewOutput: true,
        onScrollToBottom,
        onReturnFocus,
      }),
    ),
  );
  expect(button.getAttribute("data-new-output")).toBe("true");
  expect(button.textContent).toBe("New output");
  expect(button.getAttribute("aria-label")).toBe("Scroll to bottom — new output");

  // Keyboard focus on the button triggers onReturnFocus when the button disappears.
  await act(async () => {
    button.focus();
  });
  expect(document.activeElement).toBe(button);
  await act(async () =>
    root!.render(
      createElement(ChatScrollBottomButton, {
        visible: false,
        hasNewOutput: false,
        onScrollToBottom,
        onReturnFocus,
      }),
    ),
  );
  expect(container.querySelector("[data-scroll-to-bottom]")).toBeNull();
  expect(onReturnFocus).toHaveBeenCalledOnce();

  // If focus explicitly moved elsewhere before hiding, onReturnFocus is not called.
  const other = document.createElement("button");
  document.body.append(other);
  await act(async () =>
    root!.render(
      createElement(ChatScrollBottomButton, {
        visible: true,
        hasNewOutput: false,
        onScrollToBottom,
        onReturnFocus,
      }),
    ),
  );
  const reopened = container.querySelector<HTMLButtonElement>("[data-scroll-to-bottom]")!;
  await act(async () => {
    reopened.focus();
    other.focus();
  });
  await act(async () =>
    root!.render(
      createElement(ChatScrollBottomButton, {
        visible: false,
        hasNewOutput: false,
        onScrollToBottom,
        onReturnFocus,
      }),
    ),
  );
  expect(onReturnFocus).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(other);
});
