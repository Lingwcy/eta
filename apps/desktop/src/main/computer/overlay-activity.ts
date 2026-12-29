import type { ComputerActivity } from "@eta/computer-use/presentation";
import type { DisplayLayout, Point } from "@eta/computer-use/protocol";

/** The part of an activity that the floating preview shows. Browser Use shares the preview. */
export type OverlayActivity =
  | Exclude<ComputerActivity, { type: "start" }>
  | { type: "start"; id: string; surface?: "browser" }
  | {
      type: "target";
      id: string;
      target: Pick<
        Extract<ComputerActivity, { type: "target" }>["target"],
        "app" | "windowTitle" | "windowId" | "bounds"
      >;
    }
  | { type: "frame"; id: string; image: OverlayImage }
  | { type: "pointer"; id: string; pointer: OverlayPointer };

export type OverlayImage = { type?: "image"; data: string; mimeType: string };

export type OverlayPointer =
  | Extract<ComputerActivity, { type: "pointer" }>["pointer"]
  | {
      /** In the coordinates of the target's bounds. */
      point: Point;
      bounds: DisplayLayout["bounds"];
      phase: "move" | "down" | "up";
      /** Also show the pointer on the screen, not only in the preview. */
      visible: boolean;
    };
