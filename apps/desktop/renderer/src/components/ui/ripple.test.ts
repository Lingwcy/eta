// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Button } from "./button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { SegmentedControl } from "./segmented-control";
import { Select } from "./select";
import { Switch } from "./switch";
import { Tabs, TabsList, TabsPanel, TabsTrigger } from "./tabs";

interface RecordedAnimation {
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  canceled: boolean;
  finish: () => void;
}

class FakeAnimation extends EventTarget {
  canceled = false;
  cancel() {
    if (this.canceled) return;
    this.canceled = true;
    this.dispatchEvent(new Event("cancel"));
  }
  finish() {
    this.dispatchEvent(new Event("finish"));
  }
}

let root: Root;
let container: HTMLDivElement;
let recorded: RecordedAnimation[];
let originalAnimateDescriptor: PropertyDescriptor | undefined;
let reducedMotion = false;

function installAnimationMock() {
  recorded = [];
  originalAnimateDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value(
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ) {
      const fake = new FakeAnimation();
      const record: RecordedAnimation = {
        keyframes: Array.isArray(keyframes) ? keyframes : [],
        options: typeof options === "number" ? { duration: options } : (options ?? {}),
        canceled: false,
        finish: () => fake.finish(),
      };
      const origCancel = fake.cancel.bind(fake);
      fake.cancel = () => {
        record.canceled = true;
        origCancel();
      };
      recorded.push(record);
      return fake as unknown as Animation;
    },
  });
}

function installMatchMediaMock() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function mockButtonRect(element: HTMLElement, width = 120, height = 36) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: 100,
    y: 50,
    left: 100,
    top: 50,
    right: 100 + width,
    bottom: 50 + height,
    width,
    height,
    toJSON: () => ({}),
  });
}

function dispatchPointer(
  target: EventTarget,
  type: string,
  init: { clientX?: number; clientY?: number; button?: number } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  });
  target.dispatchEvent(event);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reducedMotion = false;
  installAnimationMock();
  installMatchMediaMock();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  if (originalAnimateDescriptor) {
    Object.defineProperty(HTMLElement.prototype, "animate", originalAnimateDescriptor);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("Button spawns an origin-aware Material ripple on fast click, honors minimum bloom dwell, and leaves zero resting DOM", async () => {
  const onPointerDown = vi.fn();
  await act(async () => root.render(createElement(Button, { onPointerDown }, "Save")));
  const button = container.querySelector<HTMLButtonElement>("button")!;
  mockButtonRect(button);

  // Resting button has zero ripple DOM overhead.
  expect(button.querySelector("[data-eta-ripple-layer]")).toBeNull();

  await act(async () => dispatchPointer(button, "pointerdown", { clientX: 120, clientY: 68 }));
  expect(onPointerDown).toHaveBeenCalledTimes(1);

  const wave = button.querySelector<HTMLSpanElement>("[data-eta-ripple-wave]")!;
  expect(wave).not.toBeNull();
  expect(wave.dataset.etaRippleOrigin).toBe("20,18");
  expect(wave.dataset.etaRippleTone).toBe("solid");
  expect(wave.dataset.etaRippleState).toBe("active");

  // Spatial transform uses emphasized decelerate; opacity uses standard non-overshooting ease.
  expect(recorded).toHaveLength(2);
  expect(recorded[0]!.options.easing).toBe("cubic-bezier(0.05, 0.7, 0.1, 1)");
  expect(recorded[0]!.keyframes[0]).toHaveProperty("transform");
  expect(recorded[1]!.options.easing).toBe("cubic-bezier(0.2, 0, 0, 1)");
  expect(recorded[1]!.keyframes[0]).toEqual({ opacity: 0 });

  // Fast release (30ms) keeps the wave blooming until the minimum dwell floor elapses.
  vi.advanceTimersByTime(30);
  await act(async () => dispatchPointer(button, "pointerup"));
  expect(wave.dataset.etaRippleState).toBe("active");
  expect(recorded).toHaveLength(2);

  // After the minimum dwell floor, the wave dissolves smoothly to opacity 0.
  vi.advanceTimersByTime(100);
  expect(wave.dataset.etaRippleState).toBe("fading");
  expect(recorded).toHaveLength(3);
  expect(recorded[2]!.keyframes[1]).toEqual({ opacity: 0 });

  // Once fade-out finishes, both the wave and layer unmount completely.
  recorded[2]!.finish();
  expect(button.querySelector("[data-eta-ripple-wave]")).toBeNull();
  expect(button.querySelector("[data-eta-ripple-layer]")).toBeNull();
});

test("Press-and-hold keeps ripple softly held until released even outside the button", async () => {
  await act(async () => root.render(createElement(Button, { variant: "outline" }, "Hold")));
  const button = container.querySelector<HTMLButtonElement>("button")!;
  mockButtonRect(button);

  await act(async () => dispatchPointer(button, "pointerdown", { clientX: 160, clientY: 68 }));
  const wave = button.querySelector<HTMLSpanElement>("[data-eta-ripple-wave]")!;
  expect(wave.dataset.etaRippleTone).toBe("default");

  vi.advanceTimersByTime(350);
  expect(wave.dataset.etaRippleState).toBe("active");

  // Releasing anywhere on the window dissolves the held wave immediately (dwell already satisfied).
  await act(async () => dispatchPointer(window, "pointerup"));
  expect(wave.dataset.etaRippleState).toBe("fading");
  recorded.at(-1)!.finish();
  expect(button.querySelector("[data-eta-ripple-layer]")).toBeNull();
});

test("Ignores right-clicks, disabled buttons, and non-ripple variants", async () => {
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement(Button, { disabled: true }, "Disabled"),
        createElement(Button, { variant: "link" }, "Link"),
        createElement(Button, { variant: "timeline", size: "tick" }, "Tick"),
        createElement(Button, { variant: "ghost" }, "Ghost"),
      ),
    ),
  );
  const [disabledBtn, linkBtn, tickBtn, ghostBtn] = Array.from(
    container.querySelectorAll<HTMLButtonElement>("button"),
  );

  await act(async () => {
    dispatchPointer(disabledBtn!, "pointerdown", { button: 0 });
    dispatchPointer(linkBtn!, "pointerdown", { button: 0 });
    dispatchPointer(tickBtn!, "pointerdown", { button: 0 });
    dispatchPointer(ghostBtn!, "pointerdown", { button: 2 });
  });

  expect(container.querySelectorAll("[data-eta-ripple-wave]")).toHaveLength(0);
});

test("Rapid clicks cap concurrent waves and clean up evicted animations", async () => {
  await act(async () => root.render(createElement(Button, { variant: "secondary" }, "Rapid")));
  const button = container.querySelector<HTMLButtonElement>("button")!;
  mockButtonRect(button);

  for (let i = 0; i < 6; i++) {
    await act(async () =>
      dispatchPointer(button, "pointerdown", { clientX: 110 + i * 10, clientY: 68 }),
    );
  }

  expect(button.querySelectorAll("[data-eta-ripple-wave]")).toHaveLength(4);
  expect(recorded[0]!.canceled).toBe(true);
});

test("Keyboard activation triggers centered ripple and reduced motion omits spatial expansion", async () => {
  reducedMotion = true;
  await act(async () =>
    root.render(createElement(Button, { variant: "ghost", size: "row" }, "Sidebar Item")),
  );
  const button = container.querySelector<HTMLButtonElement>("button")!;
  mockButtonRect(button, 220, 28);

  await act(async () => {
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }),
    );
  });

  const waves = button.querySelectorAll<HTMLSpanElement>("[data-eta-ripple-wave]");
  expect(waves).toHaveLength(1);
  expect(waves[0]!.dataset.reducedMotion).toBe("true");
  expect(waves[0]!.dataset.etaRippleTone).toBe("subtle");
  // Reduced motion uses opacity only — no spatial transform animation.
  expect(recorded).toHaveLength(1);
  expect(recorded[0]!.keyframes[0]).toEqual({ opacity: 0 });

  vi.advanceTimersByTime(100);
  await act(async () => {
    button.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });
  expect(waves[0]!.dataset.etaRippleState).toBe("fading");
  recorded.at(-1)!.finish();
  expect(button.querySelector("[data-eta-ripple-layer]")).toBeNull();
});

test("Interactive Base UI primitives integrate ripple and state changes cleanly", async () => {
  function Harness() {
    const [tab, setTab] = useState("a");
    const [segment, setSegment] = useState("one");
    const [checked, setChecked] = useState(false);
    const [selected, setSelected] = useState("alpha");
    return createElement(
      "div",
      null,
      createElement(
        Popover,
        null,
        createElement(PopoverTrigger, {
          render: createElement(Button, { variant: "ghost" }, "Open menu"),
        }),
        createElement(PopoverContent, { variant: "menu" }, "Popover body"),
      ),
      createElement(
        Collapsible,
        { defaultOpen: false },
        createElement(CollapsibleTrigger, null, "Toggle group"),
        createElement(CollapsibleContent, null, "Group body"),
      ),
      createElement(
        Tabs,
        { value: tab, onValueChange: (next) => setTab(String(next)) },
        createElement(
          TabsList,
          { variant: "sidebar" },
          createElement(TabsTrigger, { value: "a", variant: "sidebar" }, "Tab A"),
          createElement(TabsTrigger, { value: "b", variant: "sidebar" }, "Tab B"),
        ),
        createElement(TabsPanel, { value: "a" }, "Panel A"),
        createElement(TabsPanel, { value: "b" }, "Panel B"),
      ),
      createElement(SegmentedControl, {
        "aria-label": "Mode",
        value: segment,
        options: [
          { value: "one", label: "One" },
          { value: "two", label: "Two" },
        ],
        onValueChange: setSegment,
      }),
      createElement(Switch, {
        "aria-label": "Feature toggle",
        checked,
        onCheckedChange: setChecked,
      }),
      createElement(Select, {
        label: "Choice",
        value: selected,
        options: [
          { value: "alpha", label: "Alpha" },
          { value: "beta", label: "Beta" },
        ],
        onValueChange: setSelected,
      }),
    );
  }

  await act(async () => root.render(createElement(Harness)));

  const popoverBtn = Array.from(container.querySelectorAll("button")).find(
    (el) => el.textContent === "Open menu",
  )!;
  await act(async () => {
    dispatchPointer(popoverBtn, "pointerdown");
    popoverBtn.click();
  });
  expect(document.body.textContent).toContain("Popover body");
  expect(popoverBtn.querySelector("[data-eta-ripple-wave]")).not.toBeNull();

  const toggleBtn = Array.from(container.querySelectorAll("button")).find(
    (el) => el.textContent === "Toggle group",
  )!;
  await act(async () => toggleBtn.click());
  expect(container.textContent).toContain("Group body");

  const tabB = Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(
    (el) => el.textContent === "Tab B",
  )!;
  await act(async () => {
    dispatchPointer(tabB, "pointerdown");
    tabB.click();
  });
  expect(container.textContent).toContain("Panel B");

  const radioTwo = Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]')).find(
    (el) => el.textContent === "Two",
  )!;
  await act(async () => {
    dispatchPointer(radioTwo, "pointerdown");
    radioTwo.click();
  });
  expect(radioTwo.getAttribute("aria-checked")).toBe("true");

  const toggleSwitch = container.querySelector<HTMLElement>('[role="switch"]')!;
  await act(async () => toggleSwitch.click());
  expect(toggleSwitch.getAttribute("aria-checked")).toBe("true");

  const selectTrigger = container.querySelector<HTMLElement>('[aria-label="Choice"]')!;
  await act(async () => {
    dispatchPointer(selectTrigger, "pointerdown");
    selectTrigger.click();
  });
  const betaOption = Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="option"]'),
  ).find((el) => el.textContent?.includes("Beta"))!;
  expect(betaOption).not.toBeNull();
  await act(async () => betaOption.click());
  expect(selectTrigger.textContent).toContain("Beta");
});
