// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Button } from "./button";
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
} from "./menu";

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  vi.unstubAllGlobals();
});

test("Menu renders radio, checkbox, submenu and action items with interactive state updates", async () => {
  const onRefresh = vi.fn();
  const states: string[] = [];

  function Demo() {
    const [filter, setFilter] = useState("open");
    const [showDrafts, setShowDrafts] = useState(true);
    return createElement(
      Menu,
      null,
      createElement(MenuTrigger, {
        render: createElement(Button, { variant: "ghost", size: "compact" }, "Options"),
      }),
      createElement(
        MenuContent,
        { "aria-label": "Demo options" },
        createElement(
          MenuGroup,
          null,
          createElement(MenuGroupLabel, null, "Status"),
          createElement(
            MenuRadioGroup,
            {
              "aria-label": "Status filter",
              value: filter,
              onValueChange: (value: string) => {
                setFilter(value);
                states.push(value);
              },
            },
            createElement(MenuRadioItem, { value: "open" }, "Open"),
            createElement(MenuRadioItem, { value: "closed" }, "Closed"),
          ),
        ),
        createElement(MenuSeparator),
        createElement(
          MenuCheckboxItem,
          { checked: showDrafts, onCheckedChange: setShowDrafts },
          "Drafts",
        ),
        createElement(
          MenuSubmenu,
          null,
          createElement(MenuSubmenuTrigger, null, "Remote"),
          createElement(MenuContent, { submenu: true }, createElement(MenuItem, null, "origin")),
        ),
        createElement(MenuSeparator),
        createElement(MenuItem, { onClick: onRefresh }, "Refresh"),
      ),
    );
  }

  await act(async () => root.render(createElement(Demo)));
  const trigger = document.querySelector<HTMLButtonElement>("button")!;
  await act(async () => trigger.click());

  expect(document.querySelector('[role="menu"][aria-label="Demo options"]')).not.toBeNull();
  const drafts = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
  expect(drafts.getAttribute("aria-checked")).toBe("true");
  await act(async () => drafts.click());
  expect(drafts.getAttribute("aria-checked")).toBe("false");

  const closed = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (item) => item.textContent === "Closed",
  )!;
  await act(async () => closed.click());
  expect(states).toEqual(["closed"]);
  expect(closed.getAttribute("aria-checked")).toBe("true");
  // Radio items default to closeOnClick=false in Base UI, so the menu remains open.
  expect(trigger.getAttribute("aria-expanded")).toBe("true");

  const refresh = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "Refresh",
  )!;
  await act(async () => refresh.click());
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});
