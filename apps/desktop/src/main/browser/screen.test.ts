import { expect, test } from "vite-plus/test";
import { fitScreen } from "./screen.ts";

const phone = { width: 390, height: 844, mobile: true };

test("a device is centered, and shrinks only when the panel is too small", () => {
  expect(fitScreen({ x: 200, y: 80, width: 1000, height: 1000 }, phone)).toMatchObject({
    scale: 1,
    bounds: { x: 505, y: 158, width: 390, height: 844 },
  });
  const { scale, bounds } = fitScreen({ x: 0, y: 80, width: 1000, height: 700 }, phone);
  expect(scale).toBeCloseTo(652 / 844);
  expect(bounds).toMatchObject({ y: 104, height: 652 });
  expect(bounds.x * 2 + bounds.width).toBeCloseTo(1000, -1);
  expect(fitScreen({ x: 0, y: 0, width: 1, height: 1 }, phone).bounds).toMatchObject({
    width: 1,
    height: 1,
  });
});
