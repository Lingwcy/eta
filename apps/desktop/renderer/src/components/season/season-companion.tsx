import { useState, type CSSProperties } from "react";
import type { Season } from "../../../../src/appearance.ts";
import { seasonArt, type Sprite } from "./pixel-art";
import { prefersStillness, spread } from "./season-burst";

type Trick = "scatter" | "collapse" | "tip" | "shake" | "hop" | "ears" | "tongue" | "leap" | "roll";

/** Clicks alternate between these; every fifth one takes the companion apart. */
const tricks: Record<Season, readonly [Trick, Trick]> = {
  winter: ["tip", "shake"],
  spring: ["hop", "ears"],
  summer: ["tongue", "leap"],
  autumn: ["roll", "shake"],
};
/** The rows a hat, a pair of ears or a pair of eyes takes up. */
const headRows = 4;

export const spriteSize = ({ width, height }: Sprite): CSSProperties => ({
  width: `calc(${width} * var(--season-pixel))`,
  height: `calc(${height} * var(--season-pixel))`,
});

/** Built from separate pixels: they drift in to form it, and its tricks move them about. */
export function Companion({
  season,
  cheering,
  onShake,
}: {
  season: Season;
  cheering: boolean;
  /** Whatever sat on the companion comes off. */
  onShake: (target: Element) => void;
}) {
  const { companion: sprite, rise } = seasonArt[season];
  const [trick, setTrick] = useState<Trick | undefined>(cheering ? "scatter" : undefined);
  const [clicks, setClicks] = useState(0);
  const [cheered, setCheered] = useState(cheering);
  if (cheering !== cheered) {
    setCheered(cheering);
    if (cheering) setTrick("scatter");
  }
  return (
    <svg
      viewBox={`0 0 ${sprite.width} ${sprite.height}`}
      style={
        { ...spriteSize(sprite), bottom: `calc(${rise} * var(--season-pixel))` } as CSSProperties
      }
      shapeRendering="crispEdges"
      focusable="false"
      className="eta-season-companion"
      data-trick={trick}
      onClick={(event) => {
        if (trick || prefersStillness()) return;
        const count = clicks + 1;
        const next = count % 5 === 0 ? "collapse" : tricks[season][((count - 1) % 5) % 2]!;
        setClicks(count);
        setTrick(next);
        if (next === "shake") onShake(event.currentTarget);
      }}
      onAnimationEnd={(event) => {
        // The figure itself always runs for the whole trick; its pixels end earlier.
        if (event.target === event.currentTarget) setTrick(undefined);
      }}
    >
      {trick === "tongue" && (
        <g>
          <rect className="eta-season-tongue" x={-8} y={5} width={13} height={1} />
          <rect className="eta-season-prey" x={-9} y={5} width={1} height={1} />
        </g>
      )}
      {sprite.pixels.map(({ x, y, tone }, index) => {
        const away = spread(index + 1, 0.618);
        return (
          <rect
            key={index}
            className={y < headRows ? "eta-season-pixel eta-season-head" : "eta-season-pixel"}
            x={x}
            y={y}
            width={1}
            height={1}
            fill={`var(--season-${tone})`}
            style={
              {
                // The lowest rows settle first, so it is built from the ground up.
                "--eta-season-wait": `${Math.round((sprite.height - y) * 26 + away * 90)}ms`,
                "--eta-season-from-x": `${Math.round((away - 0.5) * 26)}px`,
                "--eta-season-from-y": `${-Math.round(6 + spread(index, 0.445) * 16)}px`,
                "--eta-season-out-x": `${Math.round((x - sprite.width / 2) * (0.25 + away * 0.6))}px`,
                "--eta-season-out-y": `${Math.round((y - sprite.height) * (0.1 + away * 0.45))}px`,
                "--eta-season-ground": `${sprite.height - 1 - y}px`,
              } as CSSProperties
            }
          />
        );
      })}
    </svg>
  );
}
