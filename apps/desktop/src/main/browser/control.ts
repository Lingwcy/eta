import type { BrowserHost } from "@eta/browser-use/protocol";
import { BrowserService } from "@eta/browser-use/service";
import { overlayDirectory } from "../computer/overlay-directory.ts";
import { createComputerOverlayProcess } from "../computer/overlay-process.ts";
import type { BrowserManager } from "./manager.ts";
import { createBrowserPresentation } from "./presentation.ts";

/** Browser Use for the tabs of Eta's windows, together with what the user sees of it. */
export function createElectronBrowser(host: BrowserHost, windows: () => readonly BrowserManager[]) {
  const stop = (id: string) =>
    service.stop(id).catch((error: unknown) => console.error("Browser stop failed", error));
  // The preview's panel windows are macOS only. The tab itself shows control everywhere.
  const overlay =
    process.platform === "darwin"
      ? createComputerOverlayProcess(overlayDirectory(), async (id, reason) => {
          // Losing the preview does not end the work: the tab still offers a stop.
          if (reason === "user") await stop(id);
        })
      : undefined;
  const presentation = createBrowserPresentation({
    windows,
    overlay,
    stop: (id) => void stop(id),
  });
  const service: BrowserService = new BrowserService(host, {
    activity: (event) => presentation.update(event),
  });
  return service;
}
