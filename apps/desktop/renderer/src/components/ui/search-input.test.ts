// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { SearchInput } from "./search-input";

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function ControlledSearch({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return createElement(SearchInput, {
    "aria-label": "Filter items",
    clearLabel: "Clear filter",
    value,
    onValueChange: setValue,
  });
}

test("hides clear button when empty and clears plus refocuses input on click", () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root.render(createElement(ControlledSearch, { key: "empty", initial: "" }));
  });
  expect(container.querySelector('button[aria-label="Clear filter"]')).toBeNull();

  act(() => {
    root.render(createElement(ControlledSearch, { key: "filled", initial: "claude" }));
  });
  const input = container.querySelector("input");
  const clearButton = container.querySelector('button[aria-label="Clear filter"]');
  expect(input?.value).toBe("claude");
  expect(clearButton).not.toBeNull();

  act(() => {
    clearButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(input?.value).toBe("");
  expect(container.querySelector('button[aria-label="Clear filter"]')).toBeNull();
  expect(document.activeElement).toBe(input);
});

test("hides clear button when SearchInput is disabled or readOnly", () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root.render(
      createElement(SearchInput, {
        "aria-label": "Filter items",
        clearLabel: "Clear filter",
        value: "claude",
        readOnly: true,
        onValueChange: vi.fn(),
      }),
    );
  });
  expect(container.querySelector('button[aria-label="Clear filter"]')).toBeNull();

  act(() => {
    root.render(
      createElement(SearchInput, {
        "aria-label": "Filter items",
        clearLabel: "Clear filter",
        value: "claude",
        disabled: true,
        onValueChange: vi.fn(),
      }),
    );
  });
  expect(container.querySelector('button[aria-label="Clear filter"]')).toBeNull();
});
