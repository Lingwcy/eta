import { expect, test } from "vite-plus/test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { i18n } from "@/i18n";
import { serializeComposerPrompt } from "../../../../src/shared/composer-context.ts";
import { getActiveTurn, getChatTurns } from "./chat-turns";

test("navigation groups assistant tool rounds under their user turn", () => {
  const messages: Parameters<typeof getChatTurns>[0] = [
    { id: "first", message: { role: "user", content: "第一轮", timestamp: 1 } },
    { id: "answer", message: fauxAssistantMessage("先检查文件") },
    {
      id: "tools",
      message: fauxAssistantMessage({ type: "toolCall", id: "call", name: "bash", arguments: {} }),
    },
    { id: "result", message: fauxAssistantMessage("已完成修改") },
    { id: "second", message: { role: "user", content: "第二轮", timestamp: 2 } },
  ];
  expect(getChatTurns(messages)).toEqual([
    { id: "first", title: "第一轮", preview: "先检查文件\n已完成修改" },
    { id: "second", title: "第二轮", preview: "" },
  ]);
});

test("preview remains bounded while a long reply streams", () => {
  const turns = getChatTurns([
    { id: "user", message: { role: "user", content: "问题", timestamp: 1 } },
    { id: "reply", message: fauxAssistantMessage("a".repeat(1000)) },
  ]);
  expect(turns[0]?.preview).toHaveLength(500);
});

test("reading position selects the last turn above the viewport reading line", () => {
  const positions = [
    { id: "first", top: -100 },
    { id: "second", top: 200 },
  ];
  expect(getActiveTurn(positions, 48)).toBe("first");
  expect(getActiveTurn(positions, 240)).toBe("second");
  expect(getActiveTurn(positions, -200)).toBe("first");
  expect(getActiveTurn([], 48)).toBeUndefined();
});

test("turn previews use the same phase-aware text as the root and subagent transcripts", () => {
  const text = "已委托 subagent 计算，正在等待结果。";
  const message = fauxAssistantMessage(
    (["commentary", "final_answer"] as const).map((phase) => ({
      type: "text" as const,
      text,
      textSignature: JSON.stringify({ v: 1, id: `message-${phase}`, phase }),
    })),
  );
  expect(
    getChatTurns([
      { id: "user", message: { role: "user", content: "使用 subagent 计算 1+1", timestamp: 1 } },
      { id: "assistant", message },
    ])[0]?.preview,
  ).toBe(text);
});

test("turn titles strip serialized composer context markup and fall back to chip labels", () => {
  const withText = serializeComposerPrompt("Explain this module", [
    { kind: "file", label: "app.ts", path: "src/app.ts", content: "export const x = 1;" },
  ]);
  const attachmentOnly = serializeComposerPrompt("", [
    { kind: "file", label: "app.ts", path: "src/app.ts", content: "export const x = 1;" },
    { kind: "terminal", label: "@terminal", content: "npm test" },
  ]);
  expect(
    getChatTurns([
      { id: "t1", message: { role: "user", content: withText, timestamp: 1 } },
      { id: "t2", message: { role: "user", content: attachmentOnly, timestamp: 2 } },
    ]),
  ).toEqual([
    { id: "t1", title: "Explain this module", preview: "" },
    { id: "t2", title: "app.ts, @terminal", preview: "" },
  ]);
});

test("skips reading assistant text once a turn preview is saturated and respects locale for empty-text fallback", async () => {
  let laterReads = 0;
  const laterAssistant = fauxAssistantMessage("ignored");
  Object.defineProperty(laterAssistant, "content", {
    get() {
      laterReads++;
      return [{ type: "text", text: "ignored" }];
    },
  });
  const imageOnlyUser = {
    role: "user" as const,
    content: [{ type: "image" as const, data: "AA==", mimeType: "image/png" }],
    timestamp: 1,
  };
  await i18n.changeLanguage("en");
  const english = getChatTurns([
    { id: "u1", message: imageOnlyUser },
    { id: "a1", message: fauxAssistantMessage("x".repeat(520)) },
    { id: "a2", message: laterAssistant },
  ]);
  expect(english[0]?.title).toBe("Message with attachments");
  expect(english[0]?.preview).toHaveLength(500);
  expect(laterReads).toBe(0);

  await i18n.changeLanguage("zh-CN");
  const chinese = getChatTurns([{ id: "u1", message: imageOnlyUser }]);
  expect(chinese[0]?.title).not.toBe("Message with attachments");
  await i18n.changeLanguage("en");
});
