import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import type { Season } from "../../../../src/appearance.ts";
import { seasonArt, type Sprite } from "./pixel-art";
import { spread, useBursts } from "./season-burst";
import { Companion, spriteSize } from "./season-companion";
import "./season.css";

const particles = Array.from({ length: 34 }, (_, offset) => {
  const index = offset + 1;
  const duration = 16 + spread(index, 0.7548) * 14;
  return {
    left: `round(${(spread(index, 0.618) * 100).toFixed(2)}%, 3px)`,
    "--eta-season-y": `${(12 + spread(index, 0.445) * 74).toFixed(1)}cqh`,
    "--eta-season-sway": `${(1 + Math.floor(spread(index, 0.3247) * 4)) * (index % 2 ? 3 : -3)}px`,
    "--eta-season-duration": `${duration.toFixed(1)}s`,
    "--eta-season-delay": `${(-spread(index, 0.8192) * duration).toFixed(1)}s`,
  } as CSSProperties;
});
/** How far from a drifting particle a click still catches it. */
const reach = 16;

/** A window in the background has nobody watching; hold the scene instead of animating it. */
function useWindowFocus() {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const update = () => setFocused(document.hasFocus());
    const blur = () => setFocused(false);
    window.addEventListener("focus", update);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", blur);
    };
  }, []);
  return focused;
}

/** Drifts behind a new chat only: a conversation is for reading, so it clears on the first message. */
export function SeasonSky({
  season,
  calm,
  active,
}: {
  season: Season;
  calm: boolean;
  active: boolean;
}) {
  const focused = useWindowFocus();
  const [cleared, setCleared] = useState(calm);
  // A hidden tab never finishes the fade, so it clears at once.
  if (cleared ? !calm : calm && !active) setCleared(!cleared);
  if (!active || cleared) return null;
  return <Sky season={season} calm={calm} paused={!focused} onCleared={() => setCleared(true)} />;
}

function Sky({
  season,
  calm,
  paused,
  onCleared,
}: {
  season: Season;
  calm: boolean;
  paused: boolean;
  onCleared: () => void;
}) {
  const sky = useRef<HTMLDivElement>(null);
  const [bursts, burst] = useBursts();
  useEffect(() => {
    // Particles stay behind the text, so the panel around them hears the click instead.
    const element = sky.current;
    const panel = element?.parentElement;
    if (!element || !panel || calm) return;
    const pop = (event: globalThis.MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("button, a, input, textarea"))
        return;
      for (const particle of element.querySelectorAll<HTMLElement>(".eta-season-particle")) {
        const box = particle.getBoundingClientRect();
        if (Math.hypot(box.x - event.clientX, box.y - event.clientY) > reach) continue;
        const origin = element.getBoundingClientRect();
        burst(box.x - origin.x, box.y - origin.y);
        // It is gone until its loop brings a new one in from the top.
        particle.dataset.popped = "";
        particle.addEventListener("animationiteration", () => delete particle.dataset.popped, {
          once: true,
        });
        return;
      }
    };
    panel.addEventListener("click", pop);
    return () => panel.removeEventListener("click", pop);
  }, [burst, calm]);
  return (
    <div
      ref={sky}
      aria-hidden="true"
      className="eta-season eta-season-sky"
      data-season={season}
      data-calm={calm}
      data-paused={paused}
      onTransitionEnd={(event) => {
        if (calm && event.target === event.currentTarget) onCleared();
      }}
    >
      {particles.map((style, index) => (
        <span key={index} className="eta-season-particle" style={style}>
          <i />
        </span>
      ))}
      {bursts}
    </div>
  );
}

function Art({ sprite }: { sprite: Sprite }) {
  const tones = Map.groupBy(sprite.pixels, ({ tone }) => tone);
  return (
    <svg
      viewBox={`0 0 ${sprite.width} ${sprite.height}`}
      style={spriteSize(sprite)}
      shapeRendering="crispEdges"
      focusable="false"
    >
      {[...tones].map(([tone, pixels]) => (
        <path
          key={tone}
          fill={`var(--season-${tone})`}
          d={pixels.map(({ x, y }) => `M${x} ${y}h1v1h-1z`).join("")}
        />
      ))}
    </svg>
  );
}

/** Rummaging this often in the left patch brings out whoever lives there. */
const knocks = 3;

/**
 * What the season left on top of the composer. Clicking it is only ever a joke: nothing here
 * carries information or an action, so it stays out of the accessibility tree.
 */
export function SeasonLedge({
  season,
  calm,
  cheering,
}: {
  season: Season;
  calm: boolean;
  cheering: boolean;
}) {
  const { left, right, visitor } = seasonArt[season];
  const ledge = useRef<HTMLDivElement>(null);
  const [bursts, burst] = useBursts();
  const [rummaged, setRummaged] = useState(0);
  const visiting = rummaged === knocks;
  const puff = (event: MouseEvent) => {
    const origin = ledge.current!.getBoundingClientRect();
    burst(event.clientX - origin.x, event.clientY - origin.y);
  };
  return (
    <div
      ref={ledge}
      aria-hidden="true"
      className="eta-season eta-season-ledge"
      data-season={season}
      data-calm={calm}
      // Playing with the scene must not take the caret out of the composer.
      onMouseDown={(event) => event.preventDefault()}
    >
      <div
        className="eta-season-ground absolute bottom-0 left-6"
        onClick={(event) => {
          puff(event);
          if (!visiting) setRummaged(rummaged + 1);
        }}
      >
        {visiting && (
          <div className="eta-season-burrow">
            <div key={season} className="eta-season-visitor" onAnimationEnd={() => setRummaged(0)}>
              <Art sprite={visitor} />
            </div>
          </div>
        )}
        <Art sprite={left} />
      </div>
      <div className="absolute right-6 bottom-0">
        <div className="eta-season-ground" onClick={puff}>
          <Art sprite={right} />
        </div>
        <Companion
          key={season}
          season={season}
          cheering={cheering}
          onShake={(target) => {
            const origin = ledge.current!.getBoundingClientRect();
            const box = target.getBoundingClientRect();
            burst(box.x + box.width / 2 - origin.x, box.y + box.height / 3 - origin.y);
          }}
        />
      </div>
      {bursts}
    </div>
  );
}
