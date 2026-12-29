// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import { i18n } from "@/i18n";

const renderCounts = vi.hoisted(() => new Map<object, number>());

vi.mock("./chat-message", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chat-message")>();
  return {
    ...actual,
    ChatMessage: (props: Parameters<typeof actual.ChatMessage>[0]) => {
      renderCounts.set(props.message, (renderCounts.get(props.message) ?? 0) + 1);
      return actual.ChatMessage(props);
    },
  };
});

import { ChatTranscript } from "./chat-transcript";

let root: Root | undefined;
const observers = new Set<{ callback: ResizeObserverCallback; elements: Set<Element> }>();

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  observers.clear();
  renderCounts.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
});

async function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      elements = new Set<Element>();
      constructor(readonly callback: ResizeObserverCallback) {
        observers.add(this);
      }
      observe(element: Element) {
        this.elements.add(element);
      }
      unobserve(element: Element) {
        this.elements.delete(element);
      }
      disconnect() {
        this.elements.clear();
        observers.delete(this);
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(960);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-index") ? 80 : 600;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(960);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    const content = this.querySelector<HTMLElement>('[style*="height:"]');
    return Math.max(600, Number.parseFloat(content?.style.height ?? "0") || 0);
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return new DOMRect(0, 0, 960, this.offsetHeight);
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: function (this: HTMLElement, options: ScrollToOptions) {
      this.scrollTop = Math.max(
        0,
        Math.min(options.top ?? 0, this.scrollHeight - this.clientHeight),
      );
      queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
    },
  });
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  await i18n.changeLanguage("en");
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const render = async (value: AgentSnapshot, footerText = "Footer") => {
    await act(async () =>
      root!.render(
        createElement(ChatTranscript, {
          snapshot: value,
          running: Boolean(value.operation),
          active: true,
          children: createElement("output", null, footerText),
        }),
      ),
    );
    await act(async () => {
      for (const observer of Array.from(observers)) {
        const entries = [...observer.elements].map((target) => ({
          target,
          borderBoxSize: [{ inlineSize: 960, blockSize: (target as HTMLElement).offsetHeight }],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
          contentRect: target.getBoundingClientRect(),
        }));
        observer.callback(entries, {} as ResizeObserver);
      }
    });
  };
  return { container, render };
}

test("streaming updates and parent re-renders skip unchanged historical rows while updating the active stream", async () => {
  const { container, render } = await setup();
  const userMessage = { role: "user" as const, content: "Inspect repository", timestamp: 1 };
  const toolAssistant = fauxAssistantMessage(
    [fauxToolCall("bash", { command: "git status" }, { id: "call-1" })],
    { timestamp: 2 },
  );
  const answerAssistant = fauxAssistantMessage("Initial summary", { timestamp: 4 });
  const sharedTranscript: AgentSnapshot["transcript"] = [
    { id: "u1", type: "message", message: userMessage },
    { id: "a1", type: "message", message: toolAssistant },
    {
      id: "r1",
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "bash",
        content: [{ type: "text", text: "clean" }],
        isError: false,
        timestamp: 3,
      },
    },
    { id: "a2", type: "message", message: answerAssistant },
  ];

  const baseSnapshot = (text: string): AgentSnapshot => ({
    configuration: { model: { provider: "test", modelId: "test" }, thinkingLevel: "off" },
    transcript: sharedTranscript,
    toolIntents: { "call-1": "Check git status" },
    operation: {
      id: "run",
      kind: "run",
      startedAt: 10,
      status: "running",
      fromTipId: null,
      runningTools: [],
      streamingMessage: fauxAssistantMessage(text, { timestamp: 10 }),
    },
    lastResult: null,
    faulted: false,
  });

  await render(baseSnapshot("Stream 0"));
  // Wait for initial render + measurement settlement.
  const settledUser = renderCounts.get(userMessage) ?? 0;
  const settledTool = renderCounts.get(toolAssistant) ?? 0;
  const settledAnswer = renderCounts.get(answerAssistant) ?? 0;
  expect(settledUser).toBeGreaterThan(0);
  expect(settledTool).toBeGreaterThan(0);
  expect(settledAnswer).toBeGreaterThan(0);

  // 10 streaming ticks with unchanged committed transcript must NOT re-render historical rows.
  for (let tick = 1; tick <= 10; tick++) {
    await render(baseSnapshot(`Stream ${tick}`));
  }
  expect(container.textContent).toContain("Stream 10");
  expect(renderCounts.get(userMessage)).toBe(settledUser);
  expect(renderCounts.get(toolAssistant)).toBe(settledTool);
  expect(renderCounts.get(answerAssistant)).toBe(settledAnswer);

  // Parent re-renders (e.g. composer keystrokes changing children) also skip all mounted rows.
  const lastSnapshot = baseSnapshot("Stream 10");
  await render(lastSnapshot, "Footer 1");
  const afterFooter1User = renderCounts.get(userMessage);
  const afterFooter1Tool = renderCounts.get(toolAssistant);
  const afterFooter1Answer = renderCounts.get(answerAssistant);
  await render(lastSnapshot, "Footer 2");
  await render(lastSnapshot, "Footer 3");
  expect(renderCounts.get(userMessage)).toBe(afterFooter1User);
  expect(renderCounts.get(toolAssistant)).toBe(afterFooter1Tool);
  expect(renderCounts.get(answerAssistant)).toBe(afterFooter1Answer);
});
