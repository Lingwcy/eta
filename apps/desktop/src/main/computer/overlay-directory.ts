import { app } from "electron";
import { join } from "node:path";

/** Holds the preview's host process and preload, and the native helpers, outside the asar archive. */
export const overlayDirectory = () =>
  typeof __dirname === "string"
    ? __dirname.replace(/app\.asar(?=[/\\])/, "app.asar.unpacked")
    : join(app.getAppPath(), "dist", "electron");
