import { expect, test } from "vite-plus/test";
import { BrowserRefs, renderSnapshot, snapshotUpdate } from "../src/snapshot.ts";
import type { AxNode, SnapshotFrame } from "../src/snapshot.ts";

let id = 0;
type Tree = { role: string; name?: string; backend?: number; children?: Tree[]; ignored?: boolean };
function nodes(tree: Tree, parentId?: string): AxNode[] {
  const nodeId = String(++id);
  const children = (tree.children ?? []).map((child) => nodes(child, nodeId));
  return [
    {
      nodeId,
      ignored: tree.ignored ?? false,
      role: { value: tree.role },
      name: { value: tree.name },
      childIds: children.map((child) => child[0]!.nodeId),
      ...(parentId ? { parentId } : {}),
      ...(tree.backend === undefined ? {} : { backendDOMNodeId: tree.backend }),
    },
    ...children.flat(),
  ];
}
const page = (...children: Tree[]): SnapshotFrame[] => [
  { nodes: nodes({ role: "RootWebArea", children }) },
];

test("controls and clickable containers get refs; layout and repeated labels do not appear", () => {
  const { text } = renderSnapshot(
    page({
      role: "generic",
      children: [
        {
          role: "button",
          name: "Save",
          backend: 7,
          children: [{ role: "StaticText", name: "Save" }],
        },
        {
          role: "generic",
          backend: 8,
          ignored: true,
          children: [{ role: "StaticText", name: "Card" }],
        },
        { role: "generic", backend: 9, children: [{ role: "StaticText", name: "plain" }] },
      ],
    }).map((frame) => ({ ...frame, clickable: new Set([8]) })),
    new BrowserRefs(),
    { maxChars: 1000 },
  );
  expect(text).toBe('- button "Save" [e1]\n- clickable "Card" [e2]\n- text "plain"');
});

test("refs follow the element, and are never reused after a navigation", () => {
  const refs = new BrowserRefs();
  const button = (backend: number): Tree => ({ role: "button", name: `B${backend}`, backend });
  renderSnapshot(page(button(1), button(2)), refs, { maxChars: 1000 });
  expect(renderSnapshot(page(button(3), button(2)), refs, { maxChars: 1000 }).text).toBe(
    '- button "B3" [e3]\n- button "B2" [e2]',
  );
  refs.clear();
  expect(renderSnapshot(page(button(2)), refs, { maxChars: 1000 }).text).toContain("[e4]");
});

test("deep and oversized pages stay bounded and say so", () => {
  const deep = Array.from({ length: 20_000 }, (_, depth): AxNode => ({
    nodeId: String(depth),
    ignored: false,
    role: { value: "group" },
    name: { value: "g" },
    childIds: [String(depth + 1)],
    ...(depth ? { parentId: String(depth - 1) } : {}),
  }));
  const { text, truncated } = renderSnapshot([{ nodes: deep }], new BrowserRefs(), {
    maxChars: 5000,
  });
  expect(text.length).toBeLessThanOrEqual(5000);
  expect(truncated).toBe(true);
});

const rows = Array.from({ length: 30 }, (_, row) => `- button "Row ${row}" [e${row}]`);

test("an update names what changed and where", () => {
  const update = snapshotUpdate(
    rows.join("\n"),
    rows.toSpliced(3, 1, '- text "Saved"').join("\n"),
  )!;
  expect(update).toContain('- text "Saved"');
  expect(update).toContain('(after - button "Row 2" [e2])');
  expect(update).toContain('- button "Row 3" [e3]');
  expect(update).not.toContain("Row 9");
});

test("a reordered or rewritten page is sent whole", () => {
  expect(snapshotUpdate(rows.join("\n"), rows.toReversed().join("\n"))).toBeUndefined();
  expect(snapshotUpdate(rows.join("\n"), "- text other")).toBeUndefined();
});
