import { BrowserWindow, ipcMain, screen, systemPreferences } from "electron";
import { join } from "node:path";
import type { OverlayActivity, OverlayImage, OverlayPointer } from "./overlay-activity.ts";
import type { DisplayLayout } from "@eta/computer-use/protocol";
import { t } from "../i18n.ts";
import {
  computerOverlayDocument,
  POINTER_GLIDE_MS,
  POINTER_INSET,
  POINTER_REST_MS,
} from "./overlay-document.ts";

const PREVIEW = { width: 360, height: 244, margin: 20 };
/** A drag lasts at most ten seconds; this only bounds a release that never arrives. */
const POINTER_HELD_MS = 12_000;

export type ComputerOverlayState = {
  id: string;
  title: string;
  waiting: string;
  stopLabel: string;
  image?: OverlayImage;
  imageVersion: number;
  windowId?: number;
  bounds?: DisplayLayout["bounds"];
  pointer?: OverlayPointer;
  pointerSequence: number;
};

/** Non-activating presentation windows belong to one native admission, never to a thread ID. */
export function createComputerOverlay(directory: string, stop: (id: string) => Promise<void>) {
  let state: ComputerOverlayState | undefined;
  let preview: BrowserWindow | undefined;
  let cursor: BrowserWindow | undefined;
  let pointerVisible = false;
  let pointerTimer: ReturnType<typeof setTimeout> | undefined;
  let pointerHeld = false;
  let glide: { x: number; y: number; timer?: ReturnType<typeof setInterval> } | undefined;
  let registered = false;
  let label: "computerOverlay" | "browserOverlay" = "computerOverlay";
  const owns = (window: BrowserWindow, id: string) =>
    state?.id === id && (window === preview || window === cursor) && !window.isDestroyed();
  const send = (window: BrowserWindow | undefined, image = false) => {
    if (window && state && !window.isDestroyed())
      window.webContents.send("eta:computer-overlay-state", {
        ...state,
        image: image ? state.image : undefined,
      });
  };
  const hidePointer = () => {
    pointerVisible = false;
    pointerHeld = false;
    clearInterval(glide?.timer);
    glide = undefined;
    if (cursor && !cursor.isDestroyed()) cursor.hide();
  };
  /** Travel to a new target instead of jumping, but follow a held drag exactly. */
  const movePointer = (window: BrowserWindow, x: number, y: number, direct: boolean) => {
    if (glide?.x === x && glide.y === y) return;
    const from = glide && window.getBounds();
    clearInterval(glide?.timer);
    glide = { x, y };
    if (
      !from ||
      direct ||
      Math.hypot(x - from.x, y - from.y) < 8 ||
      systemPreferences.getAnimationSettings().prefersReducedMotion
    ) {
      window.setPosition(x, y, false);
      return;
    }
    const started = performance.now();
    const timer = setInterval(() => {
      const progress = Math.min(1, (performance.now() - started) / POINTER_GLIDE_MS);
      const eased = 1 - (1 - progress) ** 3;
      if (progress === 1 || window.isDestroyed()) clearInterval(timer);
      if (!window.isDestroyed())
        window.setPosition(
          Math.round(from.x + (x - from.x) * eased),
          Math.round(from.y + (y - from.y) * eased),
          false,
        );
    }, 16);
    glide.timer = timer;
  };
  const clear = () => {
    state = undefined;
    clearInterval(glide?.timer);
    glide = undefined;
    pointerHeld = false;
    pointerVisible = false;
    clearTimeout(pointerTimer);
    const windows = [preview, cursor];
    preview = cursor = undefined;
    for (const window of windows) if (window && !window.isDestroyed()) window.destroy();
    if (registered) {
      ipcMain.removeListener("eta:computer-overlay-ready", ready);
      ipcMain.removeListener("eta:computer-overlay-stop", stopRequest);
      screen.removeListener("display-removed", displayChanged);
      screen.removeListener("display-metrics-changed", displayChanged);
      registered = false;
    }
  };
  const stopOwned = (id: string) => {
    if (state?.id !== id) return;
    clear();
    void stop(id).catch((error) => console.error("Computer overlay cleanup failed", error));
  };
  function ready(event: Electron.IpcMainEvent) {
    for (const window of [preview, cursor]) {
      if (
        window &&
        event.sender === window.webContents &&
        event.senderFrame === window.webContents.mainFrame
      )
        send(window, window === preview);
    }
  }
  function stopRequest(event: Electron.IpcMainEvent, id: unknown) {
    if (
      typeof id === "string" &&
      preview &&
      event.sender === preview.webContents &&
      event.senderFrame === preview.webContents.mainFrame
    )
      stopOwned(id);
  }
  function displayChanged() {
    hidePointer();
    if (preview && !preview.isDestroyed()) {
      const b = preview.getBounds(),
        area = screen.getDisplayMatching(b).workArea;
      preview.setPosition(
        Math.max(area.x, Math.min(b.x, area.x + area.width - b.width)),
        Math.max(area.y, Math.min(b.y, area.y + area.height - b.height)),
        false,
      );
    }
  }
  function create(kind: "preview" | "pointer", id: string) {
    const area = screen.getPrimaryDisplay().workArea;
    const window = new BrowserWindow({
      ...(kind === "preview"
        ? {
            width: PREVIEW.width,
            height: PREVIEW.height,
            x: area.x + area.width - PREVIEW.width - PREVIEW.margin,
            y: area.y + area.height - PREVIEW.height - PREVIEW.margin,
            // The window never becomes key, so the material must not follow window activity.
            vibrancy: "fullscreen-ui" as const,
            visualEffectState: "active" as const,
            hasShadow: true,
          }
        : { width: 72, height: 72, transparent: true, hasShadow: false }),
      show: false,
      frame: false,
      backgroundColor: "#00000000",
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      type: "panel",
      title: "Eta Computer use",
      webPreferences: {
        preload: join(directory, "computer-overlay-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    window.setAlwaysOnTop(true, "floating");
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    window.setContentProtection(true);
    if (kind === "pointer") window.setIgnoreMouseEvents(true);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.once("render-process-gone", () => {
      if (owns(window, id)) stopOwned(id);
    });
    window.on("closed", () => {
      if (state?.id === id && (window === preview || window === cursor)) stopOwned(id);
    });
    void window
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(computerOverlayDocument(kind))}`)
      .then(
        () => {
          if (!owns(window, id)) return;
          send(window, kind === "preview");
          if (kind === "preview" || pointerVisible) window.showInactive();
        },
        () => {
          if (owns(window, id)) stopOwned(id);
        },
      );
    return window;
  }
  const update = (event: OverlayActivity) => {
    try {
      if (event.type === "start") {
        clear();
        label = event.surface === "browser" ? "browserOverlay" : "computerOverlay";
        state = {
          id: event.id,
          title: t(`native:${label}.active`),
          waiting: t(`native:${label}.waiting`),
          stopLabel: t(`native:${label}.stop`),
          imageVersion: 0,
          pointerSequence: 0,
        };
        ipcMain.on("eta:computer-overlay-ready", ready);
        ipcMain.on("eta:computer-overlay-stop", stopRequest);
        screen.on("display-removed", displayChanged);
        screen.on("display-metrics-changed", displayChanged);
        registered = true;
        preview = create("preview", event.id);
        return;
      }
      if (!state || state.id !== event.id) return;
      if (event.type === "end") {
        clear();
        return;
      }
      if (event.type === "target") {
        const changed =
          state.windowId !== event.target.windowId ||
          JSON.stringify(state.bounds) !== JSON.stringify(event.target.bounds);
        state = {
          ...state,
          windowId: event.target.windowId,
          bounds: event.target.bounds,
          title: `${t(`native:${label}.active`)} · ${event.target.windowTitle || event.target.app}`,
          waiting: t(`native:${label}.waiting`),
          ...(changed
            ? { image: undefined, imageVersion: state.imageVersion + 1, pointer: undefined }
            : {}),
        };
        if (changed) hidePointer();
      } else if (event.type === "frame") {
        state = { ...state, image: event.image, imageVersion: state.imageVersion + 1 };
      } else if (event.type === "unavailable") {
        state = {
          ...state,
          image: undefined,
          imageVersion: state.imageVersion + 1,
          waiting: t(`native:${label}.unavailable`),
        };
      } else {
        state = { ...state, pointer: event.pointer, pointerSequence: state.pointerSequence + 1 };
        pointerVisible = event.pointer.visible;
        clearTimeout(pointerTimer);
        if (pointerVisible) {
          cursor ??= create("pointer", state.id);
          const { phase, point } = event.pointer;
          movePointer(
            cursor,
            Math.round(point.x) - POINTER_INSET,
            Math.round(point.y) - POINTER_INSET,
            pointerHeld && phase === "move",
          );
          pointerHeld = phase === "down" || (pointerHeld && phase === "move");
          send(cursor);
          // First load shows only after the renderer is ready; later updates never activate it.
          if (!cursor.webContents.isLoading()) cursor.showInactive();
          const admitted = state.id,
            window = cursor;
          pointerTimer = setTimeout(
            () => {
              if (owns(window, admitted)) hidePointer();
            },
            pointerHeld ? POINTER_HELD_MS : POINTER_REST_MS,
          );
        } else hidePointer();
      }
      send(preview, event.type !== "pointer");
    } catch (error) {
      console.error("Computer overlay unavailable", error);
      stopOwned(event.id);
    }
  };
  return { update, dispose: clear };
}
