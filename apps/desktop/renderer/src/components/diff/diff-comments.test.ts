// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { parsePatchFiles } from "@pierre/diffs";
import { i18n } from "@/i18n";
import {
  extractDiffExcerpt,
  formatDiffLineRange,
  formatDiffReviewSnippet,
  inferFenceLanguage,
  normalizeDiffSelection,
} from "./diff-comments";
import { DiffCommentComposer } from "./diff-comment-composer";
import { DiffPreview } from "./diff-preview";

let root: Root | undefined;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        queueMicrotask(() =>
          this.callback(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(CSSStyleSheet.prototype, "replaceSync", { configurable: true, value() {} });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  );
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  await i18n.changeLanguage("zh-CN");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const samplePatch = [
  "diff --git a/src/retry.ts b/src/retry.ts",
  "index 1111111..2222222 100644",
  "--- a/src/retry.ts",
  "+++ b/src/retry.ts",
  "@@ -1,3 +1,4 @@",
  " export function retryDelay(attempt: number) {",
  "-  return attempt * 100;",
  "+  const base = Math.min(attempt * 200, 5000);",
  "+  return base + 50;",
  " }",
  "",
].join("\n");

test("normalizes selections, extracts hunk excerpts, and formats fenced diff review snippets", () => {
  // Reversed multi-line drag normalizes cleanly.
  const reversed = normalizeDiffSelection({
    start: 4,
    end: 2,
    side: "additions",
    endSide: "additions",
  });
  expect(reversed).toEqual({ startLine: 2, endLine: 4, side: "additions" });
  expect(formatDiffLineRange("src/retry.ts", reversed)).toBe("src/retry.ts:L2-L4");
  expect(formatDiffLineRange("src/retry.ts", { startLine: 2, endLine: 2, side: "additions" })).toBe(
    "src/retry.ts:L2",
  );
  expect(inferFenceLanguage("src/retry.ts")).toBe("ts");
  expect(inferFenceLanguage("deploy/Dockerfile")).toBe("dockerfile");
  expect(inferFenceLanguage("README")).toBe("");

  const parsed = parsePatchFiles(samplePatch)[0]!.files[0]!;
  const added = extractDiffExcerpt(parsed, { startLine: 2, endLine: 3, side: "additions" });
  expect(added).toEqual({
    lines: ["  const base = Math.min(attempt * 200, 5000);", "  return base + 50;"],
    truncated: false,
  });

  const removed = extractDiffExcerpt(parsed, { startLine: 2, endLine: 2, side: "deletions" });
  expect(removed).toEqual({
    lines: ["  return attempt * 100;"],
    truncated: false,
  });

  // Excerpt truncation caps huge selections cleanly.
  const capped = extractDiffExcerpt(parsed, { startLine: 1, endLine: 4, side: "additions" }, 2);
  expect(capped.lines).toHaveLength(2);
  expect(capped.truncated).toBe(true);

  // Formats comment with file path, range, fenced code, and body.
  expect(
    formatDiffReviewSnippet({
      path: "src/retry.ts",
      selection: { startLine: 2, endLine: 3, side: "additions" },
      excerpt: added,
      comment: "Use jitter instead of a fixed +50ms offset.",
    }),
  ).toBe(
    [
      "`src/retry.ts:L2-L3`:",
      "```ts",
      "  const base = Math.min(attempt * 200, 5000);",
      "  return base + 50;",
      "```",
      "Use jitter instead of a fixed +50ms offset.",
    ].join("\n"),
  );

  // Formats deleted line quote with (removed) marker and dynamic fence when backticks appear inside code.
  expect(
    formatDiffReviewSnippet({
      path: "docs/note.md",
      selection: { startLine: 2, endLine: 2, side: "deletions" },
      excerpt: { lines: ["```ts", "const x = 1;", "```"], truncated: false },
      comment: "",
    }),
  ).toBe(
    ["`docs/note.md:L2` (removed):", "````markdown", "```ts", "const x = 1;", "```", "````"].join(
      "\n",
    ),
  );
});

test("DiffCommentComposer supports IME-safe Enter, Cmd/Ctrl+Enter, Shift+Enter, Escape, and Quote lines", async () => {
  const onSubmit = vi.fn();
  const onQuote = vi.fn();
  const onCancel = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(DiffCommentComposer, {
        path: "src/retry.ts",
        selection: { startLine: 2, endLine: 2, side: "deletions" },
        onSubmit,
        onQuote,
        onCancel,
      }),
    );
  });
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
  const label = container.querySelector<HTMLLabelElement>("label")!;
  expect(label.htmlFor).toBe(textarea.id);
  expect(document.activeElement).toBe(textarea);
  expect(container.textContent).toContain("src/retry.ts:L2");
  expect(container.textContent).toContain("Removed");

  const submitButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.type === "submit",
  )!;
  expect(submitButton.disabled).toBe(true);

  // Quote lines works even with an empty comment.
  const quoteButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes("Quote lines"),
  )!;
  await act(async () => quoteButton.click());
  expect(onQuote).toHaveBeenCalledTimes(1);

  // Type a comment.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea,
      "Keep the old multiplier",
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(submitButton.disabled).toBe(false);

  // IME confirmation Enter (isComposing or keyCode 229) must NOT submit.
  await act(async () => {
    const composing = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    textarea.dispatchEvent(composing);
    const keyCode229 = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(keyCode229, "keyCode", { value: 229 });
    textarea.dispatchEvent(keyCode229);
  });
  expect(onSubmit).not.toHaveBeenCalled();

  // Shift+Enter does not submit.
  await act(async () => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(onSubmit).not.toHaveBeenCalled();

  // Plain Enter submits cleanly.
  await act(async () => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(onSubmit).toHaveBeenCalledWith("Keep the old multiplier");

  // Escape cancels cleanly.
  await act(async () => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(onCancel).toHaveBeenCalledTimes(1);
});

function createPointerLikeEvent(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
  const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, ...init });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  return event;
}

test("DiffPreview opens an inline review composer via Pierre's gutter button and sends formatted feedback to chat", async () => {
  const onAddToChat = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(DiffPreview, {
        patch: samplePatch,
        layout: "unified",
        location: "workspace:src/retry.ts",
        positions: new Map(),
        filePath: "src/retry.ts",
        onAddToChat,
      }),
    );
  });

  await vi.waitFor(() => {
    expect(document.querySelector("diffs-container")?.shadowRoot?.textContent).toContain(
      "const base = Math.min",
    );
  });

  // At rest, no inline composer or extra form fields are mounted.
  expect(container.querySelector("[data-diff-comment-composer]")).toBeNull();

  // Hovering an added line exposes Pierre's built-in gutter `+` button in the shadow DOM.
  const shadow = document.querySelector("diffs-container")!.shadowRoot!;
  const addedLine = shadow.querySelector<HTMLElement>(
    '[data-line="2"][data-line-type="change-addition"]',
  )!;
  expect(addedLine).not.toBeNull();

  await act(async () => {
    addedLine.dispatchEvent(createPointerLikeEvent("pointermove"));
  });

  const utilityButton = shadow.querySelector<HTMLButtonElement>("[data-utility-button]");
  expect(utilityButton).not.toBeNull();

  await act(async () => {
    utilityButton!.dispatchEvent(createPointerLikeEvent("pointerdown", { button: 0 }));
    document.dispatchEvent(createPointerLikeEvent("pointerup", { button: 0 }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  // Inline comment composer opens right inside Pierre's annotation slot.
  const composer = container.querySelector<HTMLElement>("[data-diff-comment-composer]");
  expect(composer).not.toBeNull();
  expect(composer!.textContent).toContain("src/retry.ts:L2");

  const textarea = composer!.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea,
      "Cap backoff via a named constant.",
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await act(async () => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });

  expect(onAddToChat).toHaveBeenCalledTimes(1);
  expect(onAddToChat.mock.calls[0]![0]).toContain("`src/retry.ts:L2`:");
  expect(onAddToChat.mock.calls[0]![0]).toContain("const base = Math.min(attempt * 200, 5000);");
  expect(onAddToChat.mock.calls[0]![0]).toContain("Cap backoff via a named constant.");
  expect(container.querySelector("[data-diff-comment-composer]")).toBeNull();
});

test("diff comment helpers sanitize non-finite line ranges, NaN maxLines, and paths with backticks or newlines", () => {
  expect(normalizeDiffSelection({ start: Number.NaN, end: 4.9, side: "additions" })).toEqual({
    startLine: 1,
    endLine: 4,
    side: "additions",
  });
  expect(
    normalizeDiffSelection({ start: Number.POSITIVE_INFINITY, end: -2, side: "deletions" }),
  ).toEqual({
    startLine: 1,
    endLine: 1,
    side: "deletions",
  });

  const longPatch = [
    "diff --git a/src/long.ts b/src/long.ts",
    "--- a/src/long.ts",
    "+++ b/src/long.ts",
    "@@ -0,0 +1,30 @@",
    ...Array.from({ length: 30 }, (_, i) => `+const line${i + 1} = ${i + 1};`),
  ].join("\n");
  const longDiff = parsePatchFiles(longPatch)[0]!.files[0]!;
  const bounded = extractDiffExcerpt(
    longDiff,
    { startLine: 1, endLine: 30, side: "additions" },
    Number.NaN,
  );
  expect(bounded.lines).toHaveLength(24);
  expect(bounded.truncated).toBe(true);

  const snippet = formatDiffReviewSnippet({
    path: "src/`weird`\npath.ts",
    selection: { startLine: 2, endLine: 2, side: "additions" },
    excerpt: { lines: ["const x = 1;"], truncated: false },
    comment: "Escape safely.",
  });
  expect(snippet.startsWith("``src/`weird` path.ts:L2``:\n")).toBe(true);
});

test("DiffCommentComposer ignores Escape and Cmd/Ctrl+Enter while IME composition is active", async () => {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(DiffCommentComposer, {
        path: "src/retry.ts",
        selection: { startLine: 2, endLine: 2, side: "additions" },
        onSubmit,
        onQuote: vi.fn(),
        onCancel,
      }),
    );
  });

  const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea,
      "测试评论",
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await act(async () => {
    const esc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    textarea.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(false);

    const metaEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: true,
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    textarea.dispatchEvent(metaEnter);
    expect(metaEnter.defaultPrevented).toBe(false);
  });

  expect(onCancel).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

test("DiffPreview closes an open inline composer when patch refreshes for the same location", async () => {
  const onAddToChat = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(
      createElement(DiffPreview, {
        patch: samplePatch,
        layout: "unified",
        location: "workspace:src/retry.ts",
        positions: new Map(),
        filePath: "src/retry.ts",
        onAddToChat,
      }),
    );
  });

  await vi.waitFor(() => {
    expect(document.querySelector("diffs-container")?.shadowRoot?.textContent).toContain(
      "const base = Math.min",
    );
  });

  const shadow = document.querySelector("diffs-container")!.shadowRoot!;
  const addedLine = shadow.querySelector<HTMLElement>(
    '[data-line="2"][data-line-type="change-addition"]',
  )!;
  await act(async () => {
    addedLine.dispatchEvent(createPointerLikeEvent("pointermove"));
  });
  const utilityButton = shadow.querySelector<HTMLButtonElement>("[data-utility-button]")!;
  await act(async () => {
    utilityButton.dispatchEvent(createPointerLikeEvent("pointerdown", { button: 0 }));
    document.dispatchEvent(createPointerLikeEvent("pointerup", { button: 0 }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(container.querySelector("[data-diff-comment-composer]")).not.toBeNull();

  const updatedPatch = samplePatch.replace("5000", "8000");
  await act(async () => {
    root!.render(
      createElement(DiffPreview, {
        patch: updatedPatch,
        layout: "unified",
        location: "workspace:src/retry.ts",
        positions: new Map(),
        filePath: "src/retry.ts",
        onAddToChat,
      }),
    );
  });

  expect(container.querySelector("[data-diff-comment-composer]")).toBeNull();
});
