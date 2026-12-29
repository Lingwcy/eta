import type { BrowserPoint } from "./protocol.ts";

/**
 * What a run is doing, for showing it to the user. `id` names one run's control of the browser and
 * is what `BrowserService.stop` takes, so a late stop cannot reach a later run.
 */
export type BrowserActivity =
  /** The run now works in this tab. Tabs it used before stay under its control. */
  | { type: "tab"; id: string; tabId: string }
  /** In CSS pixels of the tab's viewport. */
  | {
      type: "pointer";
      id: string;
      tabId: string;
      point: BrowserPoint;
      phase: "move" | "down" | "up";
    }
  | { type: "end"; id: string };
