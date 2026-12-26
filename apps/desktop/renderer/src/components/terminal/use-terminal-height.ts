import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

const STORAGE_KEY = "eta.terminal-height.v1";
const DEFAULT_HEIGHT = 260;
const MIN_HEIGHT = 140;

function readHeight(storageKey: string) {
  try {
    const saved = Number(localStorage.getItem(storageKey));
    if (Number.isFinite(saved) && saved > 0) return saved;
  } catch {
    /* Resizing must work without storage. */
  }
  return undefined;
}

function saveHeight(storageKey: string, height: number) {
  try {
    localStorage.setItem(storageKey, String(height));
  } catch {
    /* A preference cannot block input. */
  }
}

function heightBounds(containerHeight: number) {
  const max = Math.max(220, Math.floor(containerHeight * 0.65));
  return { min: Math.min(MIN_HEIGHT, max), max };
}

function clamp(height: number, bounds: { min: number; max: number }) {
  return Math.min(bounds.max, Math.max(bounds.min, height));
}

interface Drag {
  pointerId: number;
  target: HTMLDivElement;
  startY: number;
  startHeight: number;
  preference: number | undefined;
  next: number;
  changed: boolean;
  userSelect: string;
  cursor: string;
  onBlur: () => void;
}

/** Persist completed vertical drawer drags separately from defaults and viewport clamps. */
export function useTerminalHeight<T extends HTMLElement = HTMLElement>(
  open: boolean,
  {
    defaultHeight = DEFAULT_HEIGHT,
    storageKey = STORAGE_KEY,
  }: {
    defaultHeight?: number;
    storageKey?: string;
  } = {},
) {
  const ref = useRef<T>(null);
  const [preferred, setPreferred] = useState<number | undefined>(() => readHeight(storageKey));
  const preference = useRef(preferred);
  preference.current = preferred;

  const [available, setAvailable] = useState(() => window.innerHeight);
  const bounds = heightBounds(available);
  const limits = useRef(bounds);
  limits.current = bounds;

  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);
  const frame = useRef<number | null>(null);
  const height = clamp(preferred ?? defaultHeight, bounds);

  const finish = (commit: boolean, mounted = true) => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    const accept = commit && current.changed;
    const next = accept ? current.next : current.preference;
    preference.current = next;
    if (mounted) {
      setPreferred(next);
      setDragging(false);
    }
    if (accept) saveHeight(storageKey, current.next);
    if (document.body.style.userSelect === "none") {
      document.body.style.userSelect = current.userSelect;
    }
    if (document.body.style.cursor === "row-resize") {
      document.body.style.cursor = current.cursor;
    }
    window.removeEventListener("blur", current.onBlur);
    if (current.target.hasPointerCapture?.(current.pointerId)) {
      current.target.releasePointerCapture(current.pointerId);
    }
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useEffect(() => {
    const parent = ref.current?.parentElement;
    let previousAnchor: number | undefined;
    const measure = () => {
      const rect = parent?.getBoundingClientRect();
      const containerHeight = rect?.height || window.innerHeight;
      const anchor = rect?.bottom ?? containerHeight;
      const geometryChanged = previousAnchor !== undefined && previousAnchor !== anchor;
      previousAnchor = anchor;
      setAvailable(containerHeight);
      if (geometryChanged) finishRef.current(false);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    if (parent) observer?.observe(parent);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      finishRef.current(false, false);
    };
  }, []);

  useEffect(() => {
    if (!open) finishRef.current(false);
  }, [open]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!open || drag.current || event.button !== 0 || event.isPrimary === false) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const onBlur = () => finishRef.current(false);
    const startHeight = clamp(preference.current ?? defaultHeight, limits.current);
    drag.current = {
      pointerId: event.pointerId,
      target: event.currentTarget,
      startY: event.clientY,
      startHeight,
      preference: preference.current,
      next: startHeight,
      changed: false,
      userSelect: document.body.style.userSelect,
      cursor: document.body.style.cursor,
      onBlur,
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";
    window.addEventListener("blur", onBlur);
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.next = clamp(current.startHeight + current.startY - event.clientY, limits.current);
    current.changed ||= current.next !== current.startHeight;
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (drag.current === current) {
        preference.current = current.next;
        setPreferred(current.next);
      }
    });
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.next = clamp(current.startHeight + current.startY - event.clientY, limits.current);
    current.changed ||= current.next !== current.startHeight;
    finish(true);
  };

  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === event.pointerId) finish(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open || drag.current) return;
    const current = clamp(preference.current ?? defaultHeight, limits.current);
    const next =
      event.key === "ArrowUp"
        ? current + 16
        : event.key === "ArrowDown"
          ? current - 16
          : event.key === "Home"
            ? limits.current.min
            : event.key === "End"
              ? limits.current.max
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    const result = clamp(next, limits.current);
    preference.current = result;
    setPreferred(result);
    saveHeight(storageKey, result);
  };

  return {
    ref,
    height,
    min: bounds.min,
    max: bounds.max,
    dragging,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture: onPointerCancel,
    onKeyDown,
  };
}
