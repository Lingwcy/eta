import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { OverlayActivity } from "../computer/overlay-activity.ts";
import type { BrowserManager } from "./manager.ts";
import { createBrowserPresentation } from "./presentation.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const shown: OverlayActivity[] = [];
  const stops: string[] = [];
  const interrupts = new Map<string, (() => void) | undefined>();
  const view = { active: "", focused: true, picture: "one", capturing: undefined as unknown };
  const page = (id: string) => ({
    state: () => ({ title: `Page ${id}` }),
    placement: () => ({
      bounds: { x: 100, y: 50, width: 800, height: 600 },
      focused: view.focused,
    }),
    captureFrame: async () => {
      await view.capturing;
      return () => `${id}:${view.picture}`;
    },
  });
  const pages = new Map(["a", "b"].map((id) => [id, page(id)]));
  const manager = {
    page: (id: string) => pages.get(id),
    isActive: (id: string) => view.active === id,
    control: (id: string, interrupt?: () => void) => void interrupts.set(id, interrupt),
  } as unknown as BrowserManager;
  const presentation = createBrowserPresentation({
    windows: () => [manager],
    overlay: { update: (event) => shown.push(event) },
    stop: (id) => void stops.push(id),
  });
  const take = () => shown.splice(0);
  return { presentation, view, pages, interrupts, stops, take };
}

test("the preview follows the page and repeats only new pictures", async () => {
  const { presentation, view, take, pages } = setup();
  presentation.update({ type: "tab", id: "run", tabId: "a" });
  await vi.advanceTimersByTimeAsync(0);
  expect(take()).toMatchObject([
    { type: "start", id: "run", surface: "browser" },
    { type: "target", target: { windowTitle: "Page a" } },
    { type: "frame", image: { data: "a:one" } },
  ]);
  await vi.advanceTimersByTimeAsync(3000);
  expect(take()).toEqual([]);
  view.picture = "two";
  await vi.advanceTimersByTimeAsync(1000);
  expect(take()).toMatchObject([{ type: "frame", image: { data: "a:two" } }]);

  // The on-screen pointer appears only over a tab the user is looking at.
  const point = { type: "pointer", id: "run", tabId: "a", point: { x: 5, y: 6 } } as const;
  presentation.update({ ...point, phase: "down" });
  view.active = "a";
  presentation.update({ ...point, phase: "up" });
  view.focused = false;
  presentation.update({ ...point, phase: "move" });
  const pointers = take();
  expect(pointers.map((event) => event.type === "pointer" && event.pointer.visible)).toEqual([
    false,
    true,
    false,
  ]);
  expect(pointers[0]).toMatchObject({ pointer: { point: { x: 105, y: 56 } } });

  pages.delete("a");
  await vi.advanceTimersByTimeAsync(3000);
  expect(take()).toEqual([{ type: "unavailable", id: "run" }]);
});

test("a picture that arrives after control ended is dropped, and another run takes over", async () => {
  const { presentation, view, interrupts, stops, take } = setup();
  let finish!: () => void;
  view.capturing = new Promise<void>((resolve) => (finish = resolve));
  presentation.update({ type: "tab", id: "first", tabId: "a" });
  presentation.update({ type: "tab", id: "second", tabId: "b" });
  interrupts.get("b")!();
  expect(stops).toEqual(["second"]);
  expect(take().map((event) => event.id)).toEqual(["first", "first"]);

  presentation.update({ type: "end", id: "first" });
  expect(interrupts.get("a")).toBeUndefined();
  expect(interrupts.get("b")).toBeDefined();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(take()).toMatchObject([
    { type: "end", id: "first" },
    { type: "start", id: "second" },
    { type: "target", id: "second" },
    { type: "frame", id: "second", image: { data: "b:one" } },
  ]);
  presentation.update({ type: "end", id: "second" });
  await vi.advanceTimersByTimeAsync(5000);
  expect(take()).toEqual([{ type: "end", id: "second" }]);
});
