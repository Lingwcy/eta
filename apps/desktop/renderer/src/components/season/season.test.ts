// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { resolveSeason, seasonOf } from "./season";
import { SeasonLedge, SeasonSky } from "./season-scene";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("seasons turn on the first of March, June, September and December, reversed in the south", () => {
  const months = (timeZone: string) =>
    Array.from({ length: 12 }, (_, month) => seasonOf(new Date(2026, month, 1), timeZone));
  const [winter, spring, summer, autumn] = ["winter", "spring", "summer", "autumn"];
  const north = [winter, winter, spring, spring, spring, summer, summer, summer, autumn, autumn];
  expect(months("Asia/Shanghai")).toEqual([...north, autumn, winter]);
  expect(months("Australia/Sydney").slice(0, 3)).toEqual([summer, summer, autumn]);
  expect(seasonOf(new Date(2026, 11, 25), "America/Sao_Paulo")).toBe("summer");
});

test("a fixed season wins over the calendar, and off or unknown preferences show nothing", () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 25) });
  expect(resolveSeason("spring", true)).toBe("spring");
  expect(resolveSeason("off", true)).toBeUndefined();
  // A scene must not flash before a saved "off" is known.
  expect(resolveSeason(undefined, false)).toBeUndefined();
  expect(resolveSeason(undefined, true)).toBe(resolveSeason("auto", true));
});

const mount = () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  return container;
};
const ended = (element: Element, type: string) =>
  act(async () => {
    element.dispatchEvent(new Event(type, { bubbles: true }));
    // React listens for the prefixed name where jsdom has no unprefixed animation style.
    if (type === "animationend")
      element.dispatchEvent(new Event("webkitAnimationEnd", { bubbles: true }));
  });
const click = (element: Element, init: MouseEventInit = {}) =>
  act(async () =>
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init })),
  );

test("particles leave with the first message, never show in a conversation, and hold in the background", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = mount();
  const render = (calm: boolean, active = true) =>
    act(async () => root!.render(createElement(SeasonSky, { season: "winter", calm, active })));
  const sky = () => container.querySelector<HTMLElement>(".eta-season-sky");
  await render(true);
  expect(sky()).toBeNull();
  await render(false);
  await act(async () => window.dispatchEvent(new Event("blur")));
  expect(sky()!.dataset.paused).toBe("true");
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(sky()!.dataset.paused).toBe("false");

  // The fade comes first; then nothing is left to animate behind the text.
  await render(true);
  expect(sky()).not.toBeNull();
  await ended(sky()!, "transitionend");
  expect(sky()).toBeNull();

  // Switching tabs mid-fade must not leave invisible particles running on return.
  await render(false);
  await render(true);
  await render(true, false);
  await render(true);
  expect(sky()).toBeNull();
  focus.mockRestore();
});

test("clicking a particle pops it, while clicking a control never does", async () => {
  const container = mount();
  await act(async () =>
    root!.render(
      createElement(
        "section",
        null,
        createElement(SeasonSky, { season: "winter", calm: false, active: true }),
        createElement("p", null, "text"),
        createElement("button", null, "Send"),
      ),
    ),
  );
  const [first] = container.querySelectorAll<HTMLElement>(".eta-season-particle");
  for (const particle of container.querySelectorAll<HTMLElement>(".eta-season-particle"))
    particle.getBoundingClientRect = () => new DOMRect(particle === first ? 100 : 900, 100, 3, 3);
  const popped = () => container.querySelectorAll("[data-popped]").length;
  await click(container.querySelector("button")!, { clientX: 100, clientY: 100 });
  await click(container.querySelector("p")!, { clientX: 300, clientY: 300 });
  expect(popped()).toBe(0);
  await click(container.querySelector("p")!, { clientX: 104, clientY: 97 });
  expect(popped()).toBe(1);
  expect(container.querySelectorAll(".eta-season-burst")).toHaveLength(1);
  await ended(first!, "animationiteration");
  expect(popped()).toBe(0);
});

test("a companion finishes one trick before the next, varies them, and falls apart on the fifth", async () => {
  const container = mount();
  await act(async () =>
    root!.render(createElement(SeasonLedge, { season: "winter", calm: true, cheering: false })),
  );
  const companion = container.querySelector<SVGElement>(".eta-season-companion")!;
  const seen: (string | undefined)[] = [];
  for (let index = 0; index < 6; index++) {
    await click(companion);
    seen.push(companion.dataset.trick);
    await click(companion);
    // Its pixels settle earlier than the trick itself.
    await ended(companion.querySelector("rect")!, "animationend");
    expect(companion.dataset.trick).toBe(seen.at(-1));
    await ended(companion, "animationend");
    expect(companion.dataset.trick).toBeUndefined();
  }
  expect(seen).toEqual(["tip", "shake", "tip", "shake", "collapse", "tip"]);
});

test("rummaging in the left patch brings a visitor out once, without taking the caret", async () => {
  const container = mount();
  await act(async () =>
    root!.render(createElement(SeasonLedge, { season: "spring", calm: true, cheering: false })),
  );
  const [patch] = container.querySelectorAll(".eta-season-ground");
  const visitor = () => container.querySelector(".eta-season-visitor");
  await click(patch!);
  await click(patch!);
  expect(visitor()).toBeNull();
  await click(patch!);
  expect(visitor()).not.toBeNull();
  await click(patch!);
  await ended(visitor()!, "animationend");
  expect(visitor()).toBeNull();
  const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  patch!.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
});

test("reduced motion leaves the scene still when clicked", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const container = mount();
  await act(async () =>
    root!.render(createElement(SeasonLedge, { season: "winter", calm: true, cheering: false })),
  );
  const companion = container.querySelector<SVGElement>(".eta-season-companion")!;
  await click(companion);
  await click(container.querySelector(".eta-season-ground")!);
  expect(companion.dataset.trick).toBeUndefined();
  expect(container.querySelector(".eta-season-burst")).toBeNull();
});
