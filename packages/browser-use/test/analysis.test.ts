import { expect, test } from "vite-plus/test";
import { analyzeCpu, analyzeTrace, HeapSnapshot } from "../src/analysis.ts";

test("a trace is summed by event, and only long tasks block", () => {
  const task = (ms: number) => ({ ph: "X", name: "RunTask", dur: ms * 1000 });
  expect(
    analyzeTrace([task(120), task(10), { ph: "X", name: "Layout", dur: 5000 }, { ph: "I" }], 1),
  ).toMatchObject({
    recordedEvents: 4,
    longTasks: 1,
    longestTaskMs: 120,
    blockingMs: 70,
    events: [{ name: "RunTask", count: 2, totalMs: 130 }],
  });
});

test("CPU samples add up to self time", () => {
  const node = (id: number, functionName: string) => ({
    id,
    callFrame: { functionName, url: "a.js", lineNumber: 4 },
  });
  const profile = {
    startTime: 0,
    endTime: 9000,
    nodes: [node(1, "idle"), node(2, "busy"), node(3, "")],
    samples: [2, 3, 2],
    timeDeltas: [4000, 1000, 3000],
  };
  expect(analyzeCpu(profile, 10)).toMatchObject({
    durationMs: 9,
    functions: [
      { name: "busy", line: 5, selfMs: 7 },
      { name: "(anonymous)", selfMs: 1 },
    ],
  });
});

/** Objects as [name, id, size, ...edges to node indexes]. */
function heap(...objects: [string, number, number, ...number[]][]) {
  const strings = objects.map(([name]) => name);
  return new HeapSnapshot({
    snapshot: {
      meta: {
        node_fields: ["type", "name", "id", "self_size", "edge_count"],
        node_types: [["object"]],
        edge_fields: ["type", "name_or_index", "to_node"],
        edge_types: [["element"]],
      },
    },
    strings,
    nodes: objects.flatMap(([, id, size, ...to], index) => [0, index, id, size, to.length]),
    edges: objects.flatMap(([, , , ...to]) => to.flatMap((index) => [0, 7, index * 5])),
  });
}

test("heap growth, search and links", () => {
  const before = heap(["Window", 1, 10]);
  const after = heap(["Window", 1, 10, 1, 2], ["Leak", 3, 40], ["Leak", 5, 60, 1]);
  expect(after.since(before, 5)).toMatchObject({
    bytesDelta: 100,
    classes: [{ name: "Leak", countDelta: 2, bytesDelta: 100 }],
  });
  expect(after.query("leak", 1)).toMatchObject({ total: 2, objects: [{ id: 5 }] });
  const { references, retainers } = after.object(3, 5);
  expect(references).toEqual([]);
  expect(retainers.map(({ object }) => object.name)).toEqual(["Window", "Leak"]);
  expect(() => after.object(99, 5)).toThrow();
  expect(() => new HeapSnapshot({} as never)).toThrow();
});
