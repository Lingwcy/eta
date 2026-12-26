import type { FocusEventHandler, KeyboardEventHandler, PointerEventHandler } from "react";

export type RippleTone = "default" | "solid" | "subtle" | "none";

export interface RippleEventProps<E extends HTMLElement = HTMLElement> {
  onPointerDown?: PointerEventHandler<E>;
  onPointerUp?: PointerEventHandler<E>;
  onPointerLeave?: PointerEventHandler<E>;
  onPointerCancel?: PointerEventHandler<E>;
  onKeyDown?: KeyboardEventHandler<E>;
  onKeyUp?: KeyboardEventHandler<E>;
  onBlur?: FocusEventHandler<E>;
}

interface ActiveWave {
  node: HTMLSpanElement;
  startedAt: number;
  peakOpacity: number;
  reducedMotion: boolean;
  released: boolean;
  releaseTimer?: number;
  animations: Animation[];
  cleanupWindow?: () => void;
}

interface RippleController {
  layer: HTMLSpanElement;
  waves: ActiveWave[];
  heldPointerWave?: ActiveWave;
  heldKeyWave?: ActiveWave;
}

const MAX_CONCURRENT_WAVES = 4;
const MIN_DWELL_MS = 115;
const FADE_IN_MS = 95;
const FADE_OUT_MS = 340;
const REDUCED_FADE_IN_MS = 80;
const REDUCED_FADE_OUT_MS = 140;
const EMPHASIZED_DECELERATE = "cubic-bezier(0.05, 0.7, 0.1, 1)";
const STANDARD_EASE = "cubic-bezier(0.2, 0, 0, 1)";

const DEFAULT_OPACITY: Record<Exclude<RippleTone, "none">, number> = {
  default: 0.11,
  solid: 0.22,
  subtle: 0.075,
};

const OPACITY_VAR: Record<Exclude<RippleTone, "none">, string> = {
  default: "--eta-ripple-opacity",
  solid: "--eta-ripple-opacity-solid",
  subtle: "--eta-ripple-opacity-subtle",
};

const controllers = new WeakMap<HTMLElement, RippleController>();

function isControlDisabled(host: HTMLElement): boolean {
  return (
    host.hasAttribute("disabled") ||
    host.getAttribute("aria-disabled") === "true" ||
    host.hasAttribute("data-disabled")
  );
}

function prefersReducedMotion(host: HTMLElement): boolean {
  return (
    host.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ??
    false
  );
}

function readPeakOpacity(host: HTMLElement, tone: Exclude<RippleTone, "none">): number {
  const view = host.ownerDocument.defaultView;
  const raw = view?.getComputedStyle?.(host).getPropertyValue(OPACITY_VAR[tone]).trim();
  const parsed = raw ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1 ? parsed : DEFAULT_OPACITY[tone];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function ensureController(host: HTMLElement): RippleController {
  const existing = controllers.get(host);
  if (existing && existing.layer.isConnected && existing.layer.parentElement === host) {
    return existing;
  }
  const layer = host.ownerDocument.createElement("span");
  layer.className = "eta-ripple-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.setAttribute("data-eta-ripple-layer", "");
  host.append(layer);
  const controller: RippleController = { layer, waves: [] };
  controllers.set(host, controller);
  return controller;
}

function removeWave(host: HTMLElement, controller: RippleController, wave: ActiveWave): void {
  const view = host.ownerDocument.defaultView;
  if (wave.releaseTimer !== undefined) {
    view?.clearTimeout(wave.releaseTimer);
    wave.releaseTimer = undefined;
  }
  wave.cleanupWindow?.();
  wave.cleanupWindow = undefined;
  for (const animation of wave.animations) {
    try {
      animation.cancel();
    } catch {
      // Ignore already-settled animations during rapid eviction.
    }
  }
  wave.animations.length = 0;
  wave.node.remove();
  const index = controller.waves.indexOf(wave);
  if (index >= 0) controller.waves.splice(index, 1);
  if (controller.heldPointerWave === wave) controller.heldPointerWave = undefined;
  if (controller.heldKeyWave === wave) controller.heldKeyWave = undefined;
  if (controller.waves.length === 0) {
    controller.layer.remove();
    if (controllers.get(host) === controller) controllers.delete(host);
  }
}

function dissolveWave(host: HTMLElement, controller: RippleController, wave: ActiveWave): void {
  if (wave.released) return;
  wave.released = true;
  wave.cleanupWindow?.();
  wave.cleanupWindow = undefined;

  if (!wave.node.isConnected) {
    removeWave(host, controller, wave);
    return;
  }

  const view = host.ownerDocument.defaultView;
  const elapsed = (view?.performance?.now?.() ?? Date.now()) - wave.startedAt;
  const minDwell = wave.reducedMotion ? REDUCED_FADE_IN_MS : MIN_DWELL_MS;
  const delay = Math.max(0, Math.round(minDwell - elapsed));

  const startFadeOut = () => {
    wave.releaseTimer = undefined;
    if (!wave.node.isConnected) {
      removeWave(host, controller, wave);
      return;
    }
    wave.node.dataset.etaRippleState = "fading";
    if (typeof wave.node.animate !== "function") {
      removeWave(host, controller, wave);
      return;
    }
    const fadeOut = wave.node.animate([{ opacity: wave.peakOpacity }, { opacity: 0 }], {
      duration: wave.reducedMotion ? REDUCED_FADE_OUT_MS : FADE_OUT_MS,
      easing: STANDARD_EASE,
      fill: "forwards",
    });
    wave.animations.push(fadeOut);
    const cleanup = () => removeWave(host, controller, wave);
    fadeOut.addEventListener("finish", cleanup, { once: true });
    fadeOut.addEventListener("cancel", cleanup, { once: true });
  };

  if (delay > 0 && view) {
    wave.releaseTimer = view.setTimeout(startFadeOut, delay);
  } else {
    startFadeOut();
  }
}

/** Triggers a feathered Material 3 ink ripple originating from pointer coordinates or center. */
export function startRipple(
  host: HTMLElement,
  options: {
    tone: RippleTone;
    source: "pointer" | "keyboard";
    clientX?: number;
    clientY?: number;
  },
): void {
  if (options.tone === "none" || isControlDisabled(host)) return;

  const controller = ensureController(host);
  while (controller.waves.length >= MAX_CONCURRENT_WAVES) {
    const oldest = controller.waves[0];
    if (!oldest) break;
    removeWave(host, controller, oldest);
  }

  const view = host.ownerDocument.defaultView;
  const reducedMotion = prefersReducedMotion(host);
  const peakOpacity = readPeakOpacity(host, options.tone);
  const rect = host.getBoundingClientRect();
  const width = rect.width;
  const height = rect.height;

  const node = host.ownerDocument.createElement("span");
  node.className = "eta-ripple-wave";
  node.setAttribute("data-eta-ripple-wave", "");
  node.dataset.etaRippleState = "active";
  node.dataset.etaRippleTone = options.tone;
  if (reducedMotion) node.dataset.reducedMotion = "true";

  const animations: Animation[] = [];

  if (reducedMotion) {
    node.style.opacity = String(peakOpacity);
    if (typeof node.animate === "function") {
      animations.push(
        node.animate([{ opacity: 0 }, { opacity: peakOpacity }], {
          duration: REDUCED_FADE_IN_MS,
          easing: STANDARD_EASE,
          fill: "forwards",
        }),
      );
    }
  } else {
    const hasPoint =
      options.source === "pointer" &&
      typeof options.clientX === "number" &&
      typeof options.clientY === "number" &&
      width > 0 &&
      height > 0;
    const originX = hasPoint ? clamp(options.clientX! - rect.left, 0, width) : width / 2;
    const originY = hasPoint ? clamp(options.clientY! - rect.top, 0, height) : height / 2;

    // Glide softly toward center while expanding so edge clicks fill the surface organically.
    const endCenterX = originX + (width / 2 - originX) * 0.6;
    const endCenterY = originY + (height / 2 - originY) * 0.6;
    const endRadius =
      Math.hypot(
        Math.max(endCenterX, width - endCenterX),
        Math.max(endCenterY, height - endCenterY),
      ) * 1.18;
    const diameter = Math.max(endRadius * 2, 28);
    const initialScale = clamp(18 / diameter, 0.12, 0.24);
    const expandDuration = clamp(Math.round(230 + endRadius * 0.65), 300, 480);

    const startX = originX - diameter / 2;
    const startY = originY - diameter / 2;
    const endX = endCenterX - diameter / 2;
    const endY = endCenterY - diameter / 2;

    node.style.width = `${diameter}px`;
    node.style.height = `${diameter}px`;
    node.style.opacity = String(peakOpacity);
    node.style.transform = `translate(${endX}px, ${endY}px) scale(1)`;
    node.dataset.etaRippleOrigin = `${Math.round(originX)},${Math.round(originY)}`;

    if (typeof node.animate === "function") {
      animations.push(
        node.animate(
          [
            { transform: `translate(${startX}px, ${startY}px) scale(${initialScale})` },
            { transform: `translate(${endX}px, ${endY}px) scale(1)` },
          ],
          {
            duration: expandDuration,
            easing: EMPHASIZED_DECELERATE,
            fill: "forwards",
          },
        ),
        node.animate([{ opacity: 0 }, { opacity: peakOpacity }], {
          duration: FADE_IN_MS,
          easing: STANDARD_EASE,
          fill: "forwards",
        }),
      );
    }
  }

  controller.layer.append(node);
  const wave: ActiveWave = {
    node,
    startedAt: view?.performance?.now?.() ?? Date.now(),
    peakOpacity,
    reducedMotion,
    released: false,
    animations,
  };
  controller.waves.push(wave);

  if (options.source === "pointer") {
    if (controller.heldPointerWave) {
      dissolveWave(host, controller, controller.heldPointerWave);
    }
    controller.heldPointerWave = wave;
    if (view) {
      const onGlobalRelease = () => dissolveWave(host, controller, wave);
      view.addEventListener("pointerup", onGlobalRelease, { once: true, capture: true });
      view.addEventListener("pointercancel", onGlobalRelease, { once: true, capture: true });
      wave.cleanupWindow = () => {
        view.removeEventListener("pointerup", onGlobalRelease, true);
        view.removeEventListener("pointercancel", onGlobalRelease, true);
      };
    }
  } else {
    if (controller.heldKeyWave) {
      dissolveWave(host, controller, controller.heldKeyWave);
    }
    controller.heldKeyWave = wave;
    if (view) {
      const onGlobalKeyUp = () => dissolveWave(host, controller, wave);
      view.addEventListener("keyup", onGlobalKeyUp, { once: true, capture: true });
      wave.cleanupWindow = () => {
        view.removeEventListener("keyup", onGlobalKeyUp, true);
      };
    }
  }
}

/** Releases any active pointer or keyboard ripple on the host so it dissolves smoothly. */
export function releaseRipple(host: HTMLElement, source: "pointer" | "keyboard" | "all"): void {
  const controller = controllers.get(host);
  if (!controller) return;
  if ((source === "pointer" || source === "all") && controller.heldPointerWave) {
    const wave = controller.heldPointerWave;
    controller.heldPointerWave = undefined;
    dissolveWave(host, controller, wave);
  }
  if ((source === "keyboard" || source === "all") && controller.heldKeyWave) {
    const wave = controller.heldKeyWave;
    controller.heldKeyWave = undefined;
    dissolveWave(host, controller, wave);
  }
}

/** Composes Material 3 ripple lifecycle handlers with a component's existing event props. */
export function withRippleHandlers<E extends HTMLElement>(
  tone: RippleTone,
  handlers: RippleEventProps<E>,
): RippleEventProps<E> {
  if (tone === "none") return handlers;
  return {
    onPointerDown: (event) => {
      handlers.onPointerDown?.(event);
      if (event.button > 0) return;
      startRipple(event.currentTarget, {
        tone,
        source: "pointer",
        clientX: event.clientX,
        clientY: event.clientY,
      });
    },
    onPointerUp: (event) => {
      handlers.onPointerUp?.(event);
      releaseRipple(event.currentTarget, "pointer");
    },
    onPointerLeave: (event) => {
      handlers.onPointerLeave?.(event);
      releaseRipple(event.currentTarget, "pointer");
    },
    onPointerCancel: (event) => {
      handlers.onPointerCancel?.(event);
      releaseRipple(event.currentTarget, "pointer");
    },
    onKeyDown: (event) => {
      handlers.onKeyDown?.(event);
      if (event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
      startRipple(event.currentTarget, { tone, source: "keyboard" });
    },
    onKeyUp: (event) => {
      handlers.onKeyUp?.(event);
      if (event.key !== "Enter" && event.key !== " ") return;
      releaseRipple(event.currentTarget, "keyboard");
    },
    onBlur: (event) => {
      handlers.onBlur?.(event);
      releaseRipple(event.currentTarget, "all");
    },
  };
}
