import type { BrowserActivity } from "@eta/browser-use/presentation";
import type { OverlayActivity } from "../computer/overlay-activity.ts";
import type { BrowserManager } from "./manager.ts";

const FRAME_INTERVAL_MS = 1000;
/** Long enough for the page to paint what a click changed. */
const FRAME_AFTER_INPUT_MS = 150;
const FRAME_WIDTH = 720;
const FRAME_QUALITY = 70;

type Control = { tabs: Set<string>; current: string };

/**
 * Shows the user what agents do in the built-in browser: every controlled tab offers a stop, and
 * the floating preview follows one run at a time. It never affects the run itself.
 */
export function createBrowserPresentation(options: {
  windows(): readonly BrowserManager[];
  /** Absent where the floating preview is not supported. */
  overlay?: { update(event: OverlayActivity): void };
  stop(id: string): void;
}) {
  const { overlay } = options;
  const controls = new Map<string, Control>();
  /** Numbers tabs, because the preview identifies its target by a window number. */
  const targets = new Map<string, number>();
  let shown: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let target = "";
  let picture: string | undefined;
  const manager = (tabId: string) => options.windows().find((value) => value.page(tabId));

  const placement = (tabId: string) => {
    const owner = manager(tabId);
    const page = owner?.page(tabId);
    if (!owner || !page) return undefined;
    const { bounds, focused } = page.placement();
    return { page, bounds, visible: focused && owner.isActive(tabId) };
  };

  /** Keep the preview's target in step with the tab's title, size and position. */
  const aim = (id: string, tabId: string) => {
    const place = placement(tabId);
    if (!place) return undefined;
    if (!targets.has(tabId)) targets.set(tabId, targets.size + 1);
    const next = {
      app: "Eta",
      windowTitle: place.page.state().title,
      windowId: targets.get(tabId)!,
      bounds: place.bounds,
    };
    const key = JSON.stringify(next);
    if (key !== target) {
      target = key;
      picture = undefined;
      overlay?.update({ type: "target", id, target: next });
    }
    return place;
  };

  const schedule = (delay: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), delay);
    timer.unref();
  };

  const refresh = async () => {
    const id = shown;
    const tabId = id && controls.get(id)?.current;
    if (!id || !tabId) return;
    const current = () => shown === id && controls.get(id)?.current === tabId;
    const place = aim(id, tabId);
    const encode = await place?.page.captureFrame().catch(() => undefined);
    if (!current()) return;
    if (!place) {
      if (picture !== "") overlay?.update({ type: "unavailable", id });
      picture = "";
      target = "";
    } else if (encode) {
      const data = encode({ width: FRAME_WIDTH, quality: FRAME_QUALITY });
      if (data !== picture)
        overlay?.update({ type: "frame", id, image: { data, mimeType: "image/jpeg" } });
      picture = data;
    }
    schedule(FRAME_INTERVAL_MS);
  };

  const show = (id: string | undefined) => {
    clearTimeout(timer);
    target = "";
    picture = undefined;
    shown = id;
    if (id === undefined || !overlay) return;
    overlay.update({ type: "start", id, surface: "browser" });
    void refresh();
  };

  return {
    update(event: BrowserActivity) {
      if (event.type === "end") {
        const control = controls.get(event.id);
        controls.delete(event.id);
        for (const tabId of control?.tabs ?? []) {
          targets.delete(tabId);
          manager(tabId)?.control(tabId, undefined);
        }
        if (shown !== event.id) return;
        overlay?.update({ type: "end", id: event.id });
        show(controls.keys().next().value);
        return;
      }
      if (event.type === "tab") {
        const control = controls.get(event.id) ?? { tabs: new Set(), current: event.tabId };
        const switched = control.current !== event.tabId;
        control.current = event.tabId;
        if (!control.tabs.has(event.tabId)) {
          control.tabs.add(event.tabId);
          manager(event.tabId)?.control(event.tabId, () => options.stop(event.id));
        }
        controls.set(event.id, control);
        if (shown === undefined) show(event.id);
        else if (shown === event.id && switched && overlay) void refresh();
        return;
      }
      if (!overlay || shown !== event.id) return;
      const place = aim(event.id, event.tabId);
      if (!place) return;
      const { bounds, visible } = place;
      overlay.update({
        type: "pointer",
        id: event.id,
        pointer: {
          point: { x: bounds.x + event.point.x, y: bounds.y + event.point.y },
          bounds,
          phase: event.phase,
          visible,
        },
      });
      if (event.phase === "up") schedule(FRAME_AFTER_INPUT_MS);
    },
  };
}
