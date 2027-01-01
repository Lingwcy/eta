import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  MAX_MARKDOWN_CONTENT_BYTES,
  sanitizeMarkdownFilename,
  saveMarkdownFileWithDialog,
  validateSaveMarkdownInput,
} from "./save-markdown.ts";

let tempDir: string | undefined;

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

test("sanitizeMarkdownFilename strips paths, invalid chars, and enforces .md extension", () => {
  expect(sanitizeMarkdownFilename("nested/dir/Design: Review?.md")).toBe("Design-Review.md");
  expect(sanitizeMarkdownFilename("Release Notes\u0007 v2")).toBe("Release-Notes-v2.md");
  expect(sanitizeMarkdownFilename("   ")).toBe("chat.md");
});

test("validateSaveMarkdownInput rejects malformed payloads and oversized content", () => {
  expect(() => validateSaveMarkdownInput(null)).toThrow();
  expect(() => validateSaveMarkdownInput({ defaultName: "", content: "ok" })).toThrow();
  expect(() => validateSaveMarkdownInput({ defaultName: "a.md", content: 123 })).toThrow();
  expect(() =>
    validateSaveMarkdownInput({
      defaultName: "big.md",
      content: "a".repeat(MAX_MARKDOWN_CONTENT_BYTES + 1),
    }),
  ).toThrow();
  expect(validateSaveMarkdownInput({ defaultName: "notes.md", content: "# Hello\n" })).toEqual({
    defaultName: "notes.md",
    content: "# Hello\n",
  });
});

test("saveMarkdownFileWithDialog skips writes on cancel and writes UTF-8 content on confirm", async () => {
  tempDir = await mkdtemp(join(tmpdir(), "eta-save-md-"));
  const outputPath = join(tempDir, "exported-chat.md");

  const canceledWrite = vi.fn(async () => {});
  const canceled = await saveMarkdownFileWithDialog({
    input: { defaultName: "My Chat", content: "# Chat\n" },
    title: "Export chat as Markdown",
    showSaveDialog: async (options) => {
      expect(options.defaultPath).toBe("My-Chat.md");
      expect(options.filters).toEqual([{ name: "Markdown", extensions: ["md"] }]);
      return { canceled: true };
    },
    writeFile: canceledWrite,
  });
  expect(canceled).toEqual({ saved: false });
  expect(canceledWrite).not.toHaveBeenCalled();

  const saved = await saveMarkdownFileWithDialog({
    input: { defaultName: "My Chat", content: "# 对话记录\n\n## User\n\n你好\n" },
    title: "Export chat as Markdown",
    showSaveDialog: async () => ({ canceled: false, filePath: outputPath }),
  });
  expect(saved).toEqual({ saved: true, filePath: outputPath });
  expect(await readFile(outputPath, "utf8")).toBe("# 对话记录\n\n## User\n\n你好\n");
});
