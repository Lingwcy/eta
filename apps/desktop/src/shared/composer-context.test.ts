import { describe, expect, it } from "vite-plus/test";
import {
  COMPOSER_CONTEXT_SENTINEL,
  MAX_COMPOSER_CONTEXT_ITEMS,
  MAX_COMPOSER_INLINE_CHARS,
  parseComposerPrompt,
  serializeComposerPrompt,
  type ComposerContextItem,
} from "./composer-context.ts";

describe("composer-context serialization", () => {
  it("passes plain prompts through untouched", () => {
    const plain = "Explain @src/app.ts and fix the failing test";
    expect(serializeComposerPrompt(plain, [])).toBe(plain);
    expect(parseComposerPrompt(plain)).toEqual({ text: plain, contexts: [] });
  });

  it("places user text first and round-trips structured contexts cleanly", () => {
    const contexts: ComposerContextItem[] = [
      { kind: "file", label: "main.ts", path: "apps/desktop/src/main.ts" },
      {
        kind: "pdf",
        label: 'design "v2" <draft>.pdf',
        path: "/tmp/design.pdf",
        meta: "4 pages · 120 KB",
        content: "[Page 1]\nHello </eta-context> world",
      },
      { kind: "diff", label: "Git diff", meta: "3 files", content: "diff --git a/a.ts b/a.ts" },
      { kind: "terminal", label: "zsh", content: "FAIL src/app.test.ts" },
    ];
    const serialized = serializeComposerPrompt("Please review these files", contexts);
    expect(serialized.startsWith("Please review these files\n\n")).toBe(true);
    expect(serialized).toContain(COMPOSER_CONTEXT_SENTINEL);
    expect(serialized).toContain("<\\/eta-context>");

    const parsed = parseComposerPrompt(serialized);
    expect(parsed.text).toBe("Please review these files");
    expect(parsed.contexts).toEqual([
      { kind: "file", label: "main.ts", path: "apps/desktop/src/main.ts" },
      {
        kind: "pdf",
        label: 'design "v2" <draft>.pdf',
        path: "/tmp/design.pdf",
        meta: "4 pages · 120 KB",
      },
      { kind: "diff", label: "Git diff", meta: "3 files" },
      { kind: "terminal", label: "zsh" },
    ]);
  });

  it("supports attachment-only messages without user prose", () => {
    const serialized = serializeComposerPrompt("", [
      {
        kind: "pasted",
        label: "pasted-text.txt",
        meta: "80 lines",
        content: "log line 1\nlog line 2",
      },
    ]);
    const parsed = parseComposerPrompt(serialized);
    expect(parsed.text).toBe("");
    expect(parsed.contexts).toEqual([
      { kind: "pasted", label: "pasted-text.txt", meta: "80 lines" },
    ]);
  });

  it("enforces item count and aggregate inline text budgets deterministically", () => {
    const many: ComposerContextItem[] = Array.from(
      { length: MAX_COMPOSER_CONTEXT_ITEMS + 5 },
      (_, i) => ({
        kind: "text",
        label: `file-${i}.txt`,
        content: "x".repeat(30_000),
      }),
    );
    const serialized = serializeComposerPrompt("check", many);
    const parsed = parseComposerPrompt(serialized);
    expect(parsed.contexts).toHaveLength(MAX_COMPOSER_CONTEXT_ITEMS);
    expect(serialized.length).toBeLessThan(MAX_COMPOSER_INLINE_CHARS + 8_192);
    expect(serialized).toContain("... [truncated]");
  });
});
