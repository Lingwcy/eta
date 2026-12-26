import { expect, test } from "vite-plus/test";
import { visibleThreads } from "./visible-threads";

const threads = Array.from({ length: 8 }, (_, index) => ({ id: `t${index}` }));
const ids = (options: Parameters<typeof visibleThreads>[1]) =>
  visibleThreads(threads, options).map((thread) => thread.id);

test("a collapsed project keeps an older open chat visible without duplicating recent ones", () => {
  expect(ids({ expanded: false, threadId: null })).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  expect(ids({ expanded: false, threadId: "t2" })).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  expect(ids({ expanded: false, threadId: "t7" })).toEqual(["t0", "t1", "t2", "t3", "t4", "t7"]);
  expect(ids({ expanded: true, threadId: null })).toHaveLength(8);
});
