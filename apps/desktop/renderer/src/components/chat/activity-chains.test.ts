import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { SnapshotTool } from "@eta/core/agent/protocol";
import { expect, test } from "vite-plus/test";
import { foldActivity, sameActivityView } from "./activity-chains";
import type { getChatMessages } from "./chat-messages";

type Entry = ReturnType<typeof getChatMessages>[number];
type Tool = Partial<SnapshotTool> & { id: string };

let clock = 0;
const entry = (id: string, message: Entry["message"]) =>
  ({ id, sourceId: id, message, streaming: false }) as Entry;
const user = (id: string) => entry(id, { role: "user", content: "Go on", timestamp: ++clock });
const round = (id: string, calls: readonly string[], text?: string, thinking?: string) =>
  entry(
    id,
    fauxAssistantMessage(
      [
        ...(thinking ? [{ type: "thinking" as const, thinking }] : []),
        ...(text ? [{ type: "text" as const, text }] : []),
        ...calls.map((call) => fauxToolCall("read", {}, { id: call })),
      ],
      { timestamp: ++clock },
    ),
  );

function fold(
  entries: readonly Entry[],
  overrides: readonly Tool[] = [],
  { open = [], expanded = [] }: { open?: string[]; expanded?: string[] } = {},
) {
  const special = new Map(overrides.map(({ id, ...tool }) => [id, tool]));
  const result = foldActivity(
    entries,
    ({ message }) =>
      message.role === "assistant"
        ? message.content.flatMap((part) =>
            part.type === "toolCall"
              ? [
                  {
                    toolCallId: part.id,
                    toolName: part.name,
                    args: {},
                    status: "settled" as const,
                    ...special.get(part.id),
                  },
                ]
              : [],
          )
        : [],
    { openChains: new Set(open), isExpanded: (_id, step) => expanded.includes(step) },
  );
  return {
    ids: result.entries.map(({ id }) => id),
    hidden: [...result.views.values()].flatMap(({ hidden }) => [...hidden]),
    view: (id: string) => result.views.get(id),
  };
}
const rounds = (count: number, from = 1) =>
  Array.from({ length: count }, (_, index) => round(`a${from + index}`, [`t${from + index}`]));

test("the newest chain keeps its last steps, and folding never trades one row for one row", () => {
  expect(fold([user("u"), ...rounds(5)]).hidden).toEqual([]);
  const live = fold([user("u"), ...rounds(7)]);
  expect(live.hidden).toEqual(["t1", "t2", "t3"]);
  // The first round stays as the summary's row; the other folded rounds leave the list.
  expect(live.ids).toEqual(["u", "a1", "a4", "a5", "a6", "a7"]);
  expect(live.view("a1")?.before).toMatchObject({ id: "a1:before", steps: 7, open: false });
});

test("prose or a new user message closes a chain down to its summary", () => {
  const answered = fold([user("u"), ...rounds(4), round("answer", [], "Done", "Wrap up")]);
  expect(answered.ids).toEqual(["u", "a1", "answer"]);
  // Thinking ahead of the answer belongs to the chain, so the answer starts as plain prose.
  expect(answered.view("a1")?.before?.steps).toBe(5);
  expect(answered.hidden).toContain("thinking");
  expect(answered.view("answer")?.startsWithActivity).toBe(false);
  expect(fold([user("u"), ...rounds(4), user("u2")]).ids).toEqual(["u", "a1", "u2"]);
  // Short chains stay readable.
  expect(fold([user("u"), ...rounds(3), round("answer", [], "Done")]).hidden).toEqual([]);
});

test("calls below a message's text start their own chain under that text", () => {
  const result = fold([
    round("intro", ["i1", "i2"], "Let me look"),
    ...rounds(3),
    round("answer", [], "Done"),
  ]);
  expect(result.ids).toEqual(["intro", "answer"]);
  expect(result.view("intro")).toMatchObject({
    after: { id: "intro:after", steps: 5 },
    startsWithActivity: false,
    endsWithActivity: true,
  });
});

test("running work, approvals, schedules, images and opened details are never folded", () => {
  const image = { content: [{ type: "image" as const, data: "AA==", mimeType: "image/png" }] };
  const result = fold(
    rounds(12),
    [
      { id: "t1", status: "running" },
      { id: "t2", status: "waiting" },
      { id: "t3", toolName: "schedule" },
      { id: "t4", toolName: "computer", result: image },
    ],
    { expanded: ["t5"] },
  );
  expect(result.hidden).toEqual(["t6", "t7", "t8"]);
});

test("the summary counts failures and tools, and reopening restores every step", () => {
  const entries = [...rounds(6), round("answer", [], "Done")];
  const tools: Tool[] = [
    { id: "t2", isError: true },
    { id: "t3", toolName: "bash" },
  ];
  expect(fold(entries, tools).view("a1")?.before).toMatchObject({
    failed: 1,
    kinds: [
      { name: "read", count: 5 },
      { name: "bash", count: 1 },
    ],
  });
  const reopened = fold(entries, tools, { open: ["a1:before"] });
  expect(reopened.hidden).toEqual([]);
  expect(reopened.ids).toHaveLength(7);
  expect(reopened.view("a1")?.before?.open).toBe(true);
});

test("folds a long chain linearly and detects structural ActivityView equality", () => {
  const longEntries = [user("u"), ...rounds(400), round("answer", [], "Done")];
  const first = fold(longEntries);
  const second = fold(longEntries);
  expect(first.ids).toEqual(["u", "a1", "answer"]);
  expect(first.hidden).toHaveLength(400);
  expect(first.view("a1")?.before).toMatchObject({ id: "a1:before", steps: 400, open: false });

  expect(sameActivityView(first.view("a1"), second.view("a1"))).toBe(true);
  const reopened = fold(longEntries, [], { open: ["a1:before"] });
  expect(reopened.ids).toHaveLength(402);
  expect(sameActivityView(first.view("a1"), reopened.view("a1"))).toBe(false);
});
