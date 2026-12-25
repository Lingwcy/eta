import type { Season } from "../../../../src/appearance.ts";

export interface Pixel {
  x: number;
  y: number;
  /** Palette entry, resolved by the stylesheet for each season and theme. */
  tone: Tone;
}
export interface Sprite {
  width: number;
  height: number;
  pixels: readonly Pixel[];
}

const tones = {
  a: "main",
  b: "shade",
  c: "accent",
  d: "warm",
  e: "ink",
  f: "wood",
  g: "fur",
  h: "hat",
} as const;
type Tone = (typeof tones)[keyof typeof tones];

/** One character per pixel; anything outside the palette stays transparent. */
function sprite(...rows: string[]): Sprite {
  return {
    width: Math.max(...rows.map((row) => row.length)),
    height: rows.length,
    pixels: rows.flatMap((row, y) =>
      Array.from(row).flatMap((key, x) =>
        key in tones ? [{ x, y, tone: tones[key as keyof typeof tones] }] : [],
      ),
    ),
  };
}

const snowman = sprite(
  "....hhhhhh......",
  "....hhhhhh......",
  "....cccccc......",
  "..hhhhhhhhhh....",
  "....aaaaaa......",
  "...aaaaaaab.....",
  "...aaeaaeab.....",
  "...aaaaddddd....",
  "...aaaaaaab.....",
  "f...aaaabb....f.",
  ".f.cccccccc..f..",
  "..faacccaaabf...",
  "..aaaaccaaab....",
  "..aaaaaeaaab....",
  "..aaaaaaaaab....",
  "..aaaaaeaabb....",
  "...aaaaaabb.....",
  "....bbbbbb......",
);
const rabbit = sprite(
  ".......gg.gg...",
  ".......gc.gc...",
  ".......gc.gc...",
  ".......gc.gc...",
  ".......gggggg..",
  "......gggggggg.",
  "......ggeggegg.",
  "..gggggggccggg.",
  ".ggggggggggggg.",
  "gggggggggggggg.",
  "ggggggggggggg..",
  "gggggggggggg...",
  ".ggg.ggg.ggg...",
);
const frog = sprite(
  "..aaa....aaa..",
  ".aggga..aggga.",
  ".agega..agega.",
  ".aaaaaaaaaaaa.",
  "aaaaaaaaaaaaaa",
  "acaeaaaaaaeaca",
  "aaaaeeeeeeaaaa",
  "aaaddddddddaaa",
  "bbaddddddddabb",
  "bbbddddddddbbb",
  "bbb.bb..bb.bbb",
);
const hedgehog = sprite(
  "....f..f..f.......",
  "..f.fffffff.f.....",
  "...fffbfffbff.....",
  ".fffbfffbfffff....",
  "..fffffbffffggg...",
  ".ffbffffffbfgggg..",
  "ffffffbffffggeggg.",
  "ffbffffffffgggggge",
  ".ffffbfffffgcggge.",
  "..ffffffffggggg...",
  "...gg..gg..gg.....",
);

const penguin = sprite(
  "..hhhhh..",
  ".hhhhhhh.",
  ".hgehegh.",
  ".hggdggh.",
  "hhggggghh",
  "hhggggghh",
  "h.ggggg.h",
  "..ggggg..",
  "..dd.dd..",
);
const chick = sprite(
  "...dd....",
  "..dddd...",
  ".ddeddd..",
  "ccdddddd.",
  ".ddddddd.",
  ".dddddddd",
  "..dddddd.",
  "...c..c..",
);
const snail = sprite(
  "......e.e.",
  "..ccc.g.g.",
  ".ccccc.gg.",
  "ccdddccggg",
  "ccdccccgeg",
  "ccddddcggg",
  ".ccccc.gg.",
  "ggggggggg.",
);
const mushroom = sprite(
  "...cccc...",
  ".ccggcccc.",
  "cccggccgcc",
  "cgcccccccc",
  "cccccggccc",
  "...gggg...",
  "...gege...",
  "...gggg...",
);

const noise = (x: number, y: number) => ((x * 73 + y * 151 + x * y * 17) % 97) / 97;

/** Columns grown from the ground up; `tone` picks each pixel by its distance from the top. */
function ground(
  heights: readonly number[],
  tone: (x: number, depth: number, height: number) => Tone,
): Sprite {
  const height = Math.max(...heights);
  return {
    width: heights.length,
    height,
    pixels: heights.flatMap((column, x) =>
      Array.from({ length: column }, (_, depth) => ({
        x,
        y: height - column + depth,
        tone: tone(x, depth, column),
      })),
    ),
  };
}

/** Soft hills: each entry is a peak at `x`, `reach` columns wide. */
const hills = (width: number, peaks: readonly { x: number; top: number; reach: number }[]) =>
  Array.from({ length: width }, (_, x) =>
    Math.max(
      0,
      ...peaks.map(({ x: peak, top, reach }) =>
        Math.round(top * Math.cos(Math.min(1, Math.abs(x - peak) / reach) * (Math.PI / 2))),
      ),
    ),
  );
const snow = (heights: readonly number[]) =>
  ground(heights, (x, depth) =>
    depth > 2 || (depth === 2 && (x + depth) % 2 === 0) ? "shade" : "main",
  );
const leafTones = ["main", "accent", "warm", "shade"] as const;
const leaves = (heights: readonly number[]) =>
  ground(
    heights.map((height, x) => (height && noise(x, 3) > 0.7 ? height + 1 : height)),
    (x, depth) => leafTones[Math.floor(noise(x >> 1, depth) * leafTones.length)]!,
  );
/** Tufts of three blades, with an optional flower standing between them. */
const meadow = (width: number, tufts: readonly number[], flowers: readonly number[] = []) => {
  const heights = Array.from({ length: width }, () => 0);
  for (const x of tufts) [2, 4, 1, 3].forEach((height, index) => (heights[x + index] = height));
  for (const x of flowers) heights[x] = 3;
  const grass = ground(heights, (x) => (x % 2 ? "main" : "shade"));
  const bloom = (x: number): Pixel[] => [
    { x, y: 0, tone: "accent" },
    { x: x - 1, y: 1, tone: "accent" },
    { x, y: 1, tone: "warm" },
    { x: x + 1, y: 1, tone: "accent" },
    { x, y: 2, tone: "accent" },
  ];
  return { ...grass, pixels: [...grass.pixels, ...flowers.flatMap(bloom)] };
};

export const seasonArt: Record<
  Season,
  {
    left: Sprite;
    right: Sprite;
    companion: Sprite;
    visitor: Sprite;
    /** Pixels above the composer. */ rise: number;
  }
> = {
  winter: {
    left: snow(
      hills(48, [
        { x: 13, top: 3, reach: 13 },
        { x: 29, top: 6, reach: 18 },
      ]),
    ),
    right: snow(
      hills(64, [
        { x: 16, top: 3, reach: 16 },
        { x: 42, top: 6, reach: 21 },
      ]),
    ),
    companion: snowman,
    visitor: penguin,
    rise: 4,
  },
  spring: {
    left: meadow(48, [2, 16, 21, 40], [11, 30]),
    right: meadow(64, [2, 14, 28, 53, 58], [9, 22]),
    companion: rabbit,
    visitor: chick,
    rise: 0,
  },
  summer: {
    left: meadow(48, [2, 7, 22, 38, 43]),
    right: meadow(64, [3, 16, 21, 52, 58]),
    companion: frog,
    visitor: snail,
    rise: 0,
  },
  autumn: {
    left: leaves(hills(48, [{ x: 24, top: 3, reach: 24 }])),
    right: leaves(
      hills(64, [
        { x: 40, top: 3, reach: 25 },
        { x: 14, top: 2, reach: 14 },
      ]),
    ),
    companion: hedgehog,
    visitor: mushroom,
    rise: 2,
  },
};
