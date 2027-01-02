// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  applyFileFindHighlights,
  clearFileFindHighlights,
  FILE_FIND_ACTIVE_HIGHLIGHT,
  FILE_FIND_HIGHLIGHT,
  findFileMatches,
  readFileSelectionQuery,
  reconcileFileFindIndex,
  shouldHandleFileFindShortcut,
  stepFileFindIndex,
} from "./file-find";

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("findFileMatches", () => {
  test("finds case-insensitive and case-sensitive matches, preserves whitespace queries, and caps results", () => {
    const lines = ["const Answer = 42;", "  const answer = Answer + 1;", "export default answer;"];

    const insensitive = findFileMatches(lines, "answer");
    expect(insensitive.truncated).toBe(false);
    expect(insensitive.matches).toEqual([
      { lineNumber: 1, startColumn: 6, endColumn: 12, occurrenceInLine: 0 },
      { lineNumber: 2, startColumn: 8, endColumn: 14, occurrenceInLine: 0 },
      { lineNumber: 2, startColumn: 17, endColumn: 23, occurrenceInLine: 1 },
      { lineNumber: 3, startColumn: 15, endColumn: 21, occurrenceInLine: 0 },
    ]);

    const sensitive = findFileMatches(lines, "Answer", { matchCase: true });
    expect(sensitive.matches).toEqual([
      { lineNumber: 1, startColumn: 6, endColumn: 12, occurrenceInLine: 0 },
      { lineNumber: 2, startColumn: 17, endColumn: 23, occurrenceInLine: 0 },
    ]);

    // Leading spaces are significant in code search.
    expect(findFileMatches(lines, "  const").matches).toEqual([
      { lineNumber: 2, startColumn: 0, endColumn: 7, occurrenceInLine: 0 },
    ]);

    const capped = findFileMatches(lines, "answer", { maxMatches: 2 });
    expect(capped.truncated).toBe(true);
    expect(capped.matches).toHaveLength(2);

    // Non-finite maxMatches must fall back to MAX_FILE_FIND_MATCHES instead of disabling the cap.
    const nanCapped = findFileMatches(["a".repeat(5005)], "a", { maxMatches: Number.NaN });
    expect(nanCapped.truncated).toBe(true);
    expect(nanCapped.matches).toHaveLength(5000);
  });

  test("maps Unicode case-folding offset expansions accurately", () => {
    const lines = ["İSTANBUL target match"];
    const result = findFileMatches(lines, "target");
    expect(result.matches).toEqual([
      { lineNumber: 1, startColumn: 9, endColumn: 15, occurrenceInLine: 0 },
    ]);
    expect(lines[0]!.slice(result.matches[0]!.startColumn, result.matches[0]!.endColumn)).toBe(
      "target",
    );
  });
});

describe("stepping and reconciliation", () => {
  test("wraps match stepping and preserves pinned line/occurrence across refreshes", () => {
    expect(stepFileFindIndex(0, 3, 1)).toBe(1);
    expect(stepFileFindIndex(2, 3, 1)).toBe(0);
    expect(stepFileFindIndex(0, 3, -1)).toBe(2);
    expect(stepFileFindIndex(-1, 0, 1)).toBe(-1);

    const initial = [
      { lineNumber: 2, startColumn: 0, endColumn: 4, occurrenceInLine: 0 },
      { lineNumber: 5, startColumn: 0, endColumn: 4, occurrenceInLine: 0 },
    ];
    const updated = [
      { lineNumber: 1, startColumn: 0, endColumn: 4, occurrenceInLine: 0 },
      ...initial,
    ];
    expect(reconcileFileFindIndex(initial[1], updated, 1)).toBe(2);
    expect(reconcileFileFindIndex(initial[1], [], 1)).toBe(-1);
  });
});

describe("shortcuts and selection prefill", () => {
  test("scopes keyboard shortcuts to panel and toolbar roots while ignoring dialogs and IME", () => {
    const panel = document.createElement("div");
    const codeTarget = document.createElement("div");
    panel.append(codeTarget);
    const toolbar = document.createElement("div");
    const tabButton = document.createElement("button");
    toolbar.append(tabButton);
    const outside = document.createElement("div");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogInput = document.createElement("input");
    dialog.append(dialogInput);
    panel.append(dialog);
    document.body.append(panel, toolbar, outside);

    const base = {
      key: "f",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 70,
      target: codeTarget,
    };

    expect(
      shouldHandleFileFindShortcut(
        { ...base, metaKey: true },
        { mac: true, findOpen: false, roots: [panel, toolbar] },
      ),
    ).toBe("open");
    // Works when focus is inside the portaled file tab toolbar.
    expect(
      shouldHandleFileFindShortcut(
        { ...base, metaKey: true, target: tabButton },
        { mac: true, findOpen: false, roots: [panel, toolbar] },
      ),
    ).toBe("open");
    // Ignores events outside the file viewer or inside a dialog.
    expect(
      shouldHandleFileFindShortcut(
        { ...base, metaKey: true, target: outside },
        { mac: true, findOpen: false, roots: [panel, toolbar] },
      ),
    ).toBe(null);
    expect(
      shouldHandleFileFindShortcut(
        { ...base, metaKey: true, target: dialogInput },
        { mac: true, findOpen: false, roots: [panel, toolbar] },
      ),
    ).toBe(null);
    // Cmd+G / F3 / Escape active only when findOpen is true.
    expect(
      shouldHandleFileFindShortcut(
        { ...base, key: "g", metaKey: true },
        { mac: true, findOpen: true, roots: [panel, toolbar] },
      ),
    ).toBe("next");
    expect(
      shouldHandleFileFindShortcut(
        { ...base, key: "g", metaKey: true, shiftKey: true },
        { mac: true, findOpen: true, roots: [panel, toolbar] },
      ),
    ).toBe("previous");
    expect(
      shouldHandleFileFindShortcut(
        { ...base, key: "F3", shiftKey: true },
        { mac: false, findOpen: true, roots: [panel, toolbar] },
      ),
    ).toBe("previous");
    expect(
      shouldHandleFileFindShortcut(
        { ...base, key: "Escape" },
        { mac: true, findOpen: true, roots: [panel, toolbar] },
      ),
    ).toBe("close");
    expect(
      shouldHandleFileFindShortcut(
        { ...base, key: "Escape", isComposing: true },
        { mac: true, findOpen: true, roots: [panel, toolbar] },
      ),
    ).toBe(null);
  });

  test("reads single-line selections inside file content and ignores multiline or outside selections", () => {
    const root = document.createElement("div");
    root.innerHTML = `<span data-file-line-content>const token = 1;</span>`;
    document.body.append(root);

    const textNode = root.querySelector("span")!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 6);
    range.setEnd(textNode, 11);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(readFileSelectionQuery(root, selection)).toBe("token");
    expect(readFileSelectionQuery(document.createElement("div"), selection)).toBeUndefined();
  });
});

describe("applyFileFindHighlights", () => {
  test("highlights across syntax-highlighted token spans and guards highlight ownership", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div data-line="1">
        <span>1</span>
        <span data-file-line-content><span>const</span><span> </span><span>fooBar</span><span> = 1;</span></span>
      </div>
      <div data-line="2">
        <span>2</span>
        <span data-file-line-content>return fooBar;</span>
      </div>
    `;
    document.body.append(root);

    const registry = new Map<string, { priority: number; ranges: Range[] }>();
    class FakeHighlight {
      priority = 0;
      readonly ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("CSS", { highlights: registry });

    const matches = findFileMatches(
      ["const fooBar = 1;", "return fooBar;"],
      "const fooBar",
    ).matches;
    const ownerA = Symbol("ownerA");
    const ownerB = Symbol("ownerB");

    const active = applyFileFindHighlights({
      root,
      matches,
      activeIndex: 0,
      owner: ownerA,
    });
    expect(active?.toString()).toBe("const fooBar");
    expect(registry.get(FILE_FIND_HIGHLIGHT)?.ranges).toHaveLength(1);
    expect(registry.get(FILE_FIND_ACTIVE_HIGHLIGHT)?.priority).toBe(1);

    // Owner B takes over; clearing by stale owner A must not remove owner B's highlights.
    const matchesB = findFileMatches(["const fooBar = 1;", "return fooBar;"], "fooBar").matches;
    applyFileFindHighlights({
      root,
      matches: matchesB,
      activeIndex: 1,
      owner: ownerB,
    });
    clearFileFindHighlights(ownerA);
    expect(registry.get(FILE_FIND_HIGHLIGHT)?.ranges).toHaveLength(2);
    expect(registry.get(FILE_FIND_ACTIVE_HIGHLIGHT)?.ranges[0]?.toString()).toBe("fooBar");

    clearFileFindHighlights(ownerB);
    expect(registry.size).toBe(0);
  });
});
