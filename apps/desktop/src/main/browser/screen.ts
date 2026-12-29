import type { BrowserScreen } from "@eta/browser-use/protocol";
import type { BrowserBounds } from "../../browser/protocol.ts";

/** Room for the device's edge and some space around it. */
const MARGIN = 24;

/** Centers a device in the panel, smaller than its real size when it would not fit. */
export function fitScreen(area: BrowserBounds, screen: BrowserScreen) {
  const room = (length: number) => Math.max(1, length - 2 * MARGIN);
  const scale = Math.min(1, room(area.width) / screen.width, room(area.height) / screen.height);
  const width = Math.max(1, Math.round(screen.width * scale));
  const height = Math.max(1, Math.round(screen.height * scale));
  return {
    scale,
    radius: Math.round((screen.mobile ? 36 : 8) * scale),
    bounds: {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
    },
  };
}
