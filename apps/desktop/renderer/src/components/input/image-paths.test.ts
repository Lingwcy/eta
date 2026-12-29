import { expect, test } from "vite-plus/test";
import { extractImagePaths } from "./image-paths";

test("explicit image references support relative paths, home paths and quoted spaces", () => {
  expect(
    extractImagePaths("Describe @./shot.png @\"~/Pictures/my shot.webp\" @'/tmp/my image.jpg'"),
  ).toEqual({
    prompt: "Describe",
    paths: ["./shot.png", "~/Pictures/my shot.webp", "/tmp/my image.jpg"],
  });
  expect(extractImagePaths("mail me@sample.png and @source.ts")).toEqual({
    prompt: "mail me@sample.png and @source.ts",
    paths: [],
  });
  expect(extractImagePaths("@/tmp/image.gif")).toEqual({ prompt: "", paths: ["/tmp/image.gif"] });
  expect(extractImagePaths("Check @/tmp/demo.mp4")).toEqual({
    prompt: "Check @/tmp/demo.mp4",
    paths: [],
  });
  expect(extractImagePaths("Check @/tmp/demo.mp4", { allowVideo: true })).toEqual({
    prompt: "Check",
    paths: ["/tmp/demo.mp4"],
  });
});
