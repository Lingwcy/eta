import { describe, expect, test } from "vite-plus/test";
import {
  detectComposerTrigger,
  parseMentionQuery,
  replaceTriggerRange,
  rewriteEmptyChineseSlash,
} from "./composer-triggers";

describe("detectComposerTrigger", () => {
  test("detects slash command at start of input and with leading whitespace", () => {
    expect(detectComposerTrigger("/", 1)).toEqual({
      kind: "slash",
      query: "",
      start: 0,
      end: 1,
    });
    expect(detectComposerTrigger("/compact", 8)).toEqual({
      kind: "slash",
      query: "compact",
      start: 0,
      end: 8,
    });
    expect(detectComposerTrigger("   /diff", 8)).toEqual({
      kind: "slash",
      query: "diff",
      start: 3,
      end: 8,
    });
  });

  test("rejects slash triggers after text, with whitespace, or containing path separators", () => {
    expect(detectComposerTrigger("hello /new", 10)).toBeNull();
    expect(detectComposerTrigger("/ ", 2)).toBeNull();
    expect(detectComposerTrigger("/new chat", 9)).toBeNull();
    expect(detectComposerTrigger("/usr/bin", 8)).toBeNull();
    expect(detectComposerTrigger("/usr/bin", 4)).toBeNull();
    expect(detectComposerTrigger("/foo\\bar", 8)).toBeNull();
    expect(detectComposerTrigger("/foo\\bar", 4)).toBeNull();
  });

  test("detects @ mentions at start, after whitespace, and with :line suffixes", () => {
    expect(detectComposerTrigger("@", 1)).toEqual({
      kind: "mention",
      query: "",
      start: 0,
      end: 1,
    });
    expect(detectComposerTrigger("inspect @src/app.ts", 19)).toEqual({
      kind: "mention",
      query: "src/app.ts",
      start: 8,
      end: 19,
    });
    expect(detectComposerTrigger("first line\n@src/app.ts:42", 25)).toEqual({
      kind: "mention",
      query: "src/app.ts:42",
      start: 11,
      end: 25,
    });
    expect(detectComposerTrigger("check @src/app.ts:10-25 please", 23)).toEqual({
      kind: "mention",
      query: "src/app.ts:10-25",
      start: 6,
      end: 23,
    });
  });

  test("does not trigger @ mentions on email addresses or mid-word @", () => {
    expect(detectComposerTrigger("user@domain.com", 15)).toBeNull();
    expect(detectComposerTrigger("contact user@domain.com", 16)).toBeNull();
    expect(detectComposerTrigger("foo@bar", 7)).toBeNull();
  });
});

describe("parseMentionQuery", () => {
  test("extracts path query and optional line or range suffix", () => {
    expect(parseMentionQuery("src/app.ts")).toEqual({ pathQuery: "src/app.ts" });
    expect(parseMentionQuery("src/app.ts:")).toEqual({ pathQuery: "src/app.ts" });
    expect(parseMentionQuery("src/app.ts:42")).toEqual({ pathQuery: "src/app.ts", line: 42 });
    expect(parseMentionQuery("src/app.ts:10-25")).toEqual({
      pathQuery: "src/app.ts",
      line: 10,
      endLine: 25,
    });
    expect(parseMentionQuery("src/app.ts:25-10")).toEqual({ pathQuery: "src/app.ts", line: 25 });
  });
});

describe("rewriteEmptyChineseSlash", () => {
  test("rewrites lone Chinese enumeration comma in empty input to slash", () => {
    expect(rewriteEmptyChineseSlash("", "、")).toBe("/");
    expect(rewriteEmptyChineseSlash("你好", "你好、")).toBe("你好、");
    expect(rewriteEmptyChineseSlash(" ", " 、")).toBe(" 、");
    expect(rewriteEmptyChineseSlash("", "/")).toBe("/");
  });
});

describe("replaceTriggerRange", () => {
  test("replaces range and computes resulting caret position", () => {
    expect(replaceTriggerRange("/sk", { start: 0, end: 3 }, "$better-readme ")).toEqual({
      value: "$better-readme ",
      caret: 15,
    });
    expect(replaceTriggerRange("fix @src/a.ts now", { start: 4, end: 13 }, "")).toEqual({
      value: "fix  now",
      caret: 4,
    });
    expect(replaceTriggerRange("@src", { start: 0, end: 4 }, "@src/components/")).toEqual({
      value: "@src/components/",
      caret: 16,
    });
  });
});
