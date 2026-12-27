// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { i18n } from "@/i18n";
import type { ThreadActivityDetail } from "@/agent/thread-activity";
import { RunningAnimation } from "@/components/ui/running-indicator";
import { ThreadActivityIndicator } from "./thread-activity-indicator";

let root: Root;
let container: HTMLDivElement;

function stubReducedMotion(reduced: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion: reduce") ? reduced : !reduced,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-27T12:00:00Z"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stubReducedMotion(false);
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function renderIndicator(activity?: ThreadActivityDetail, visible = true) {
  await act(async () =>
    root.render(
      createElement(
        RunningAnimation.Provider,
        { value: visible },
        createElement(ThreadActivityIndicator, { activity }),
      ),
    ),
  );
}

test("transitions smoothly from bash to python with exit roll, ring pulse, and localized tooltip", async () => {
  await renderIndicator({ badge: "bash", summary: "ls -la" });
  const indicator = () => container.querySelector<HTMLElement>("[data-activity-badge]")!;
  expect(indicator().getAttribute("data-activity-badge")).toBe("bash");
  expect(indicator().getAttribute("title")).toBe("Running command · ls -la");
  expect(container.querySelector('.eta-activity-ring-svg[data-active="true"]')).not.toBeNull();
  expect(container.querySelector(".eta-activity-icon-exit")).toBeNull();

  await renderIndicator({ badge: "python", summary: "python3 train.py" });
  expect(indicator().getAttribute("data-activity-badge")).toBe("python");
  expect(indicator().getAttribute("title")).toBe("Working with Python · python3 train.py");
  expect(container.querySelector(".eta-activity-icon-exit")).not.toBeNull();
  expect(container.querySelector(".eta-activity-icon-enter")).not.toBeNull();
  expect(container.querySelector(".eta-activity-ring-pulse")).not.toBeNull();

  await act(async () => {
    vi.advanceTimersByTime(240);
  });
  expect(container.querySelector(".eta-activity-icon-exit")).toBeNull();

  await act(async () => i18n.changeLanguage("zh-CN"));
  expect(indicator().getAttribute("title")).toBe("正在处理 Python · python3 train.py");
  expect(indicator().textContent).toContain("正在运行");
});

test("holds briefly on inter-tool thinking gaps so back-to-back tools transition directly", async () => {
  await renderIndicator({ badge: "bash", summary: "ls -la" });
  // Advance past initial interval, then briefly drop to thinking between consecutive tool calls.
  await act(async () => {
    vi.advanceTimersByTime(500);
  });
  await renderIndicator({ badge: "thinking" });
  expect(
    container.querySelector("[data-activity-badge]")?.getAttribute("data-activity-badge"),
  ).toBe("bash");

  // Next tool arrives within the grace window -> transitions straight from bash to python.
  await act(async () => {
    vi.advanceTimersByTime(100);
  });
  await renderIndicator({ badge: "python", summary: "python3 app.py" });
  expect(
    container.querySelector("[data-activity-badge]")?.getAttribute("data-activity-badge"),
  ).toBe("python");
});

test("coalesces rapid bursts of tool switches to prevent strobing", async () => {
  await renderIndicator({ badge: "thinking" });
  await renderIndicator({ badge: "bash", summary: "ls" });
  expect(
    container.querySelector("[data-activity-badge]")?.getAttribute("data-activity-badge"),
  ).toBe("bash");

  await act(async () => {
    vi.advanceTimersByTime(60);
  });
  await renderIndicator({ badge: "read", summary: "README.md" });
  await act(async () => {
    vi.advanceTimersByTime(60);
  });
  await renderIndicator({ badge: "python", summary: "train.py" });
  expect(
    container.querySelector("[data-activity-badge]")?.getAttribute("data-activity-badge"),
  ).toBe("bash");
  expect(container.querySelector("[data-activity-badge]")?.getAttribute("title")).toBe(
    "Working with Python · train.py",
  );

  await act(async () => {
    vi.advanceTimersByTime(240);
  });
  expect(
    container.querySelector("[data-activity-badge]")?.getAttribute("data-activity-badge"),
  ).toBe("python");
});

test("pauses ring and thinking dot wave when hidden and uses warning tone for approvals", async () => {
  await renderIndicator({ badge: "thinking" }, true);
  expect(container.querySelector('.eta-thinking-dots[data-active="true"]')).not.toBeNull();
  await renderIndicator({ badge: "thinking" }, false);
  expect(container.querySelector('.eta-thinking-dots[data-active="false"]')).not.toBeNull();

  await renderIndicator({ badge: "approval", summary: "Run rm -rf dist" }, true);
  expect(
    container.querySelector('.eta-activity-ring-svg[data-tone="warning"][data-active="true"]'),
  ).not.toBeNull();

  await renderIndicator({ badge: "approval", summary: "Run rm -rf dist" }, false);
  expect(
    container.querySelector('.eta-activity-ring-svg[data-tone="warning"][data-active="false"]'),
  ).not.toBeNull();
});

test("swaps icons cleanly without overlapping exit overlays under reduced motion", async () => {
  stubReducedMotion(true);
  await renderIndicator({ badge: "bash", summary: "ls" });
  await renderIndicator({ badge: "python", summary: "python3 app.py" });
  expect(
    container.querySelector("[data-activity-badge]")?.getAttribute("data-activity-badge"),
  ).toBe("python");
  expect(container.querySelector(".eta-activity-icon-exit")).toBeNull();
});
