// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSnapshot } from "@eta/core/agent/protocol";
import { i18n } from "@/i18n";
import { ChatTranscript } from "./chat-transcript";
import {
  MAX_QUOTE_SELECTION_CHARS,
  appendQuoteToDraft,
  extractAssistantSelection,
  focusComposerTextarea,
  formatQuotedSnippet,
  normalizeQuotedText,
  resolveSelectionToolbarPosition,
} from "./chat-quote";

let root: Root | undefined;
const observers = new Set<{ callback: ResizeObserverCallback; elements: Set<Element> }>();

afterEach(async () => {
  window.getSelection()?.removeAllRanges();
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  observers.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
});

function mockRangeRect(range: Range, rect: DOMRect) {
  Object.defineProperty(range, "getBoundingClientRect", {
    configurable: true,
    value: () => rect,
  });
  Object.defineProperty(range, "getClientRects", {
    configurable: true,
    value: () => [rect] as unknown as DOMRectList,
  });
}

function selectTextNode(node: Node, rect: DOMRect, start = 0, end?: number) {
  const range = document.createRange();
  const length = node.textContent?.length ?? 0;
  range.setStart(node, start);
  range.setEnd(node, end ?? length);
  mockRangeRect(range, rect);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return { range, selection };
}

function findTextNode(rootNode: Node, needle: string): Text {
  const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (current.textContent?.includes(needle)) return current as Text;
    current = walker.nextNode();
  }
  throw new Error(`Text node containing "${needle}" not found`);
}

async function renderTranscript(options?: {
  assistantText?: string;
  userText?: string;
  onQuote?: (text: string) => void;
  active?: boolean;
}) {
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
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute("data-index") ? 100 : 600;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.hasAttribute("data-chat-selection-toolbar")) {
      return new DOMRect(0, 0, 84, 32);
    }
    return new DOMRect(0, 0, 900, 600);
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: function (this: HTMLElement, scrollOptions: ScrollToOptions) {
      this.scrollTop = Math.max(0, scrollOptions.top ?? 0);
      queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
    },
  });
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });

  await i18n.changeLanguage("en");
  const snapshot: AgentSnapshot = {
    configuration: { model: { provider: "test", modelId: "test" }, thinkingLevel: "off" },
    transcript: [
      {
        id: "u1",
        type: "message",
        message: {
          role: "user",
          content: options?.userText ?? "Explain the retry policy",
          timestamp: 1000,
        },
      },
      {
        id: "a1",
        type: "message",
        message: fauxAssistantMessage(
          options?.assistantText ?? "Retries use exponential backoff with jitter.",
          { timestamp: 2500 },
        ),
      },
    ],
    lastResult: null,
    operation: null,
    faulted: false,
  };

  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  const rerender = async (overrides?: { active?: boolean; onQuote?: (text: string) => void }) => {
    const active = overrides?.active ?? options?.active ?? true;
    const onQuote = overrides && "onQuote" in overrides ? overrides.onQuote : options?.onQuote;
    await act(async () => {
      root!.render(
        createElement(ChatTranscript, {
          snapshot,
          running: false,
          active,
          onQuote,
          children: null,
        }),
      );
    });
    await act(async () => {
      for (const observer of Array.from(observers)) {
        const entries = [...observer.elements].map((target) => ({
          target,
          borderBoxSize: [{ inlineSize: 900, blockSize: (target as HTMLElement).offsetHeight }],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
          contentRect: target.getBoundingClientRect(),
        }));
        observer.callback(entries, {} as ResizeObserver);
      }
    });
  };

  await rerender();
  return { container, rerender };
}

test("formats single-line and indented multi-line quotes and appends cleanly into drafts", () => {
  expect(normalizeQuotedText("   keep this phrase   ")).toBe("keep this phrase");
  expect(normalizeQuotedText("   \n\t\n  ")).toBe("");

  const indentedCode = ["", "    if (ready) {", "      runTask();", "", "", "    }", ""].join(
    "\r\n",
  );
  expect(formatQuotedSnippet(indentedCode)).toBe(
    ["> if (ready) {", ">   runTask();", ">", "> }"].join("\n"),
  );

  expect(appendQuoteToDraft("", "First sentence.")).toBe("> First sentence.\n\n");
  expect(appendQuoteToDraft("   \n", "First sentence.")).toBe("> First sentence.\n\n");
  expect(appendQuoteToDraft("Check this:\n", "Line one\nLine two")).toBe(
    "Check this:\n\n> Line one\n> Line two\n\n",
  );
  expect(appendQuoteToDraft("> First quote\n\n", "Second quote")).toBe(
    "> First quote\n\n> Second quote\n\n",
  );
  expect(appendQuoteToDraft("Existing draft", "   ")).toBe("Existing draft");
});

test("resolves floating toolbar coordinates above, flipped below, horizontally clamped, and rejects offscreen", () => {
  const viewportRect = { left: 100, top: 50, right: 700, bottom: 550, width: 600, height: 500 };

  expect(
    resolveSelectionToolbarPosition({
      selectionRect: { left: 300, top: 200, right: 500, bottom: 224, width: 200, height: 24 },
      viewportRect,
      toolbarWidth: 80,
      toolbarHeight: 32,
    }),
  ).toEqual({ left: 260, top: 110, placement: "above" });

  // Near top edge: flips below the selection.
  expect(
    resolveSelectionToolbarPosition({
      selectionRect: { left: 300, top: 60, right: 500, bottom: 84, width: 200, height: 24 },
      viewportRect,
      toolbarWidth: 80,
      toolbarHeight: 32,
    }),
  ).toEqual({ left: 260, top: 42, placement: "below" });

  // Near left and right edges: clamps inside padding.
  expect(
    resolveSelectionToolbarPosition({
      selectionRect: { left: 102, top: 200, right: 120, bottom: 220, width: 18, height: 20 },
      viewportRect,
      toolbarWidth: 80,
      toolbarHeight: 32,
    }),
  ).toEqual({ left: 8, top: 110, placement: "above" });

  expect(
    resolveSelectionToolbarPosition({
      selectionRect: { left: 685, top: 200, right: 698, bottom: 220, width: 13, height: 20 },
      viewportRect,
      toolbarWidth: 80,
      toolbarHeight: 32,
    }),
  ).toEqual({ left: 512, top: 110, placement: "above" });

  // Completely outside viewport: hidden.
  expect(
    resolveSelectionToolbarPosition({
      selectionRect: { left: 300, top: 10, right: 500, bottom: 40, width: 200, height: 30 },
      viewportRect,
      toolbarWidth: 80,
      toolbarHeight: 32,
    }),
  ).toBeNull();
});

test("extractAssistantSelection enforces single-reply assistant boundaries and length limits", () => {
  const viewport = document.createElement("div");
  viewport.innerHTML = `
    <article class="user">User question</article>
    <article data-quote-source id="reply-1">
      <p>First reply with <button data-markdown-block="file">app.ts</button> and <button>Copy</button></p>
    </article>
    <div data-chat-find-ignore><span>1.2s</span></div>
    <article data-quote-source id="reply-2"><p>Second reply</p></article>
  `;
  document.body.append(viewport);
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 500));

  // Valid assistant selection including inline file chip.
  const firstReply = viewport.querySelector("#reply-1")!;
  const chipText = findTextNode(firstReply, "app.ts");
  selectTextNode(chipText, new DOMRect(120, 120, 60, 18));
  const extracted = extractAssistantSelection(viewport, window.getSelection());
  expect(extracted).toMatchObject({ text: "app.ts", tooLong: false });

  // Non-markdown button (e.g. code block action button) is rejected.
  const copyText = findTextNode(firstReply, "Copy");
  selectTextNode(copyText, new DOMRect(200, 120, 40, 18));
  expect(extractAssistantSelection(viewport, window.getSelection())).toBeNull();

  // User message is rejected.
  const userText = findTextNode(viewport.querySelector(".user")!, "User question");
  selectTextNode(userText, new DOMRect(120, 60, 100, 18));
  expect(extractAssistantSelection(viewport, window.getSelection())).toBeNull();

  // Footer marked data-chat-find-ignore is rejected.
  const footerText = findTextNode(viewport.querySelector("[data-chat-find-ignore]")!, "1.2s");
  selectTextNode(footerText, new DOMRect(120, 180, 30, 16));
  expect(extractAssistantSelection(viewport, window.getSelection())).toBeNull();

  // Cross-reply selection is rejected.
  const range = document.createRange();
  range.setStart(findTextNode(firstReply, "First reply"), 0);
  range.setEnd(findTextNode(viewport.querySelector("#reply-2")!, "Second reply"), 6);
  mockRangeRect(range, new DOMRect(120, 120, 200, 80));
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  expect(extractAssistantSelection(viewport, selection)).toBeNull();
});

test("selecting assistant text reveals the Quote toolbar after pointer release and invokes onQuote", async () => {
  const onQuote = vi.fn();
  const { container } = await renderTranscript({ onQuote });
  const viewport = container.querySelector<HTMLElement>("[class*='overflow-anchor']")!;
  const replyNode = findTextNode(container, "exponential backoff");

  // While dragging (pointerdown before pointerup), selectionchange must not show the toolbar.
  await act(async () => {
    viewport.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    selectTextNode(replyNode, new DOMRect(200, 220, 180, 20), 12, 31);
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(container.querySelector("[data-chat-selection-toolbar]")).toBeNull();

  // Releasing pointer reveals the toolbar above the selection.
  await act(async () => {
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));
  });
  const toolbar = container.querySelector<HTMLElement>("[data-chat-selection-toolbar]");
  expect(toolbar).not.toBeNull();
  expect(toolbar?.getAttribute("role")).toBe("toolbar");
  expect(toolbar?.getAttribute("focusgroup")).toBe("toolbar wrap");
  expect(toolbar?.dataset.placement).toBe("above");

  const button = toolbar!.querySelector<HTMLButtonElement>("[data-quote-selection-action]")!;
  expect(button.textContent).toBe("Quote");
  expect(button.hasAttribute("aria-pressed")).toBe(false);

  // pointerdown preserves the active selection until click fires.
  const downEvent = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 });
  button.dispatchEvent(downEvent);
  expect(downEvent.defaultPrevented).toBe(true);

  await act(async () => {
    button.click();
  });

  expect(onQuote).toHaveBeenCalledTimes(1);
  expect(onQuote).toHaveBeenCalledWith("exponential backoff");
  expect(window.getSelection()?.isCollapsed).toBe(true);
  expect(container.querySelector("[data-chat-selection-toolbar]")).toBeNull();
});

test("ignores user bubbles, disables oversized selections with aria-disabled, and dismisses on Escape, scroll, or tab switch", async () => {
  const longText = "a".repeat(MAX_QUOTE_SELECTION_CHARS + 50);
  const onQuote = vi.fn();
  const { container, rerender } = await renderTranscript({
    assistantText: longText,
    userText: "My prompt text",
    onQuote,
  });
  const viewport = container.querySelector<HTMLElement>("[class*='overflow-anchor']")!;

  // Selecting user text does not reveal the toolbar.
  const userNode = findTextNode(container, "My prompt text");
  await act(async () => {
    selectTextNode(userNode, new DOMRect(400, 120, 120, 20));
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(container.querySelector("[data-chat-selection-toolbar]")).toBeNull();

  // Selecting an oversized assistant passage disables via aria-disabled (focusable) and ignores clicks.
  const longNode = findTextNode(container, "aaaa");
  await act(async () => {
    selectTextNode(longNode, new DOMRect(200, 240, 300, 40));
    document.dispatchEvent(new Event("selectionchange"));
  });
  const button = container.querySelector<HTMLButtonElement>("[data-quote-selection-action]");
  expect(button).not.toBeNull();
  expect(button?.getAttribute("aria-disabled")).toBe("true");
  expect(button?.disabled).toBe(false);
  expect(button?.textContent).toBe("Selection too long");

  await act(async () => {
    button!.click();
  });
  expect(onQuote).not.toHaveBeenCalled();

  // Escape dismisses the toolbar.
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(container.querySelector("[data-chat-selection-toolbar]")).toBeNull();

  // Re-open via selectionchange, then scroll dismisses it.
  await act(async () => {
    selectTextNode(longNode, new DOMRect(200, 240, 300, 40), 0, 20);
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(container.querySelector("[data-chat-selection-toolbar]")).not.toBeNull();

  await act(async () => {
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(container.querySelector("[data-chat-selection-toolbar]")).toBeNull();

  // Switching locale updates labels to Chinese, and deactivating the tab hides the toolbar.
  await act(async () => {
    await i18n.changeLanguage("zh-CN");
    selectTextNode(longNode, new DOMRect(200, 240, 120, 20), 0, 12);
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(container.querySelector("[data-quote-selection-action]")?.textContent).toBe("引用");

  await rerender({ active: false });
  expect(container.querySelector("[data-chat-selection-toolbar]")).toBeNull();

  // When composer quoting is disabled (onQuote omitted), selecting assistant text stays idle.
  await rerender({ active: true, onQuote: undefined });
  await act(async () => {
    selectTextNode(longNode, new DOMRect(200, 240, 120, 20), 0, 12);
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(container.querySelector("[data-chat-selection-toolbar]")).toBeNull();
});

test("focusComposerTextarea focuses an enabled textarea at the end and skips disabled inputs", () => {
  const wrap = document.createElement("div");
  const textarea = document.createElement("textarea");
  textarea.value = "> Quoted line\n\n";
  wrap.append(textarea);
  document.body.append(wrap);

  expect(focusComposerTextarea(wrap)).toBe(true);
  expect(document.activeElement).toBe(textarea);
  expect(textarea.selectionStart).toBe(textarea.value.length);
  expect(textarea.selectionEnd).toBe(textarea.value.length);

  textarea.blur();
  textarea.disabled = true;
  expect(focusComposerTextarea(wrap)).toBe(false);
  expect(document.activeElement).not.toBe(textarea);
});

test("normalizes Unicode line separators, handles throwing getRangeAt, and rejects non-finite toolbar geometry", () => {
  expect(formatQuotedSnippet("line one\u2028line two\u2029line three")).toBe(
    "> line one\n> line two\n> line three",
  );
  expect(normalizeQuotedText("a\u2028b")).toBe("a\nb");

  const viewport = document.createElement("div");
  const throwingSelection = {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => {
      throw new DOMException("Index out of bounds", "IndexSizeError");
    },
  } as unknown as Selection;
  expect(extractAssistantSelection(viewport, throwingSelection)).toBeNull();

  const validRect = { left: 100, top: 100, right: 200, bottom: 120, width: 100, height: 20 };
  const validViewport = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
  expect(
    resolveSelectionToolbarPosition({
      selectionRect: { ...validRect, left: Number.NaN },
      viewportRect: validViewport,
      toolbarWidth: 80,
      toolbarHeight: 32,
    }),
  ).toBeNull();
  expect(
    resolveSelectionToolbarPosition({
      selectionRect: validRect,
      viewportRect: validViewport,
      toolbarWidth: Number.NaN,
      toolbarHeight: 32,
    }),
  ).toBeNull();
  expect(
    resolveSelectionToolbarPosition({
      selectionRect: validRect,
      viewportRect: validViewport,
      toolbarWidth: 0,
      toolbarHeight: 32,
    }),
  ).toBeNull();
});
