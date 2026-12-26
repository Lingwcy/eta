import { useCallback, useRef, useState, type CSSProperties } from "react";

/** Spread evenly without randomness, so a remount never reshuffles the scene. */
export const spread = (index: number, step: number) => (index * step) % 1;

export const prefersStillness = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;

interface Burst {
  id: number;
  x: number;
  y: number;
}
/** Rapid clicking replaces the oldest burst rather than piling up animations. */
const limit = 5;
const tones = ["particle", "main", "accent", "warm"] as const;

const specks = Array.from({ length: 12 }, (_, index) => {
  const side = spread(index + 1, 0.618) - 0.5;
  return {
    background: `var(--season-${tones[index % 3 ? 0 : (index / 3) % tones.length]}, var(--season-particle))`,
    "--eta-season-x": Math.round(side * 26),
    "--eta-season-up": -Math.round(4 + spread(index + 1, 0.445) * 11),
    "--eta-season-down": Math.round(1 + spread(index + 1, 0.7548) * 4),
  } as CSSProperties;
});

/** Pixels thrown up from a click, positioned inside the nearest positioned ancestor. */
export function useBursts() {
  const [bursts, setBursts] = useState<readonly Burst[]>([]);
  const next = useRef(0);
  const burst = useCallback((x: number, y: number) => {
    if (prefersStillness()) return;
    const id = next.current++;
    setBursts((current) => [...current.slice(1 - limit), { id, x, y }]);
  }, []);
  const view = bursts.map(({ id, x, y }) => (
    <span
      key={id}
      className="eta-season-burst"
      style={{ left: x, top: y }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget)
          setBursts((current) => current.filter((entry) => entry.id !== id));
      }}
    >
      {specks.map((style, index) => (
        <i key={index} style={style} />
      ))}
    </span>
  ));
  return [view, burst] as const;
}
