import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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
  expect(sanitizeMarkdownFilename("..")).toBe("chat.md");
  expect(sanitizeMarkdownFilename(".hidden.")).toBe("hidden.md");
  expect(sanitizeMarkdownFilename("CON")).toBe("chat-CON.md");
  expect(sanitizeMarkdownFilename("nul.md")).toBe("chat-nul.md");
  expect(sanitizeMarkdownFilename("lpt1.notes")).toBe("chat-lpt1.notes.md");
  const emojiName = `${"a".repeat(119)}😀tail`;
  const sanitized = sanitizeMarkdownFilename(emojiName);
  expect(sanitized).toBe(`${"a".repeat(119)}.md`);
  expect(sanitized.isWellFormed()).toBe(true);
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
  expect(await readdir(tempDir)).toEqual(["exported-chat.md"]);

  // Overwriting an existing file replaces it atomically without leaving temp files.
  await writeFile(outputPath, "old content", "utf8");
  await saveMarkdownFileWithDialog({
    input: { defaultName: "My Chat", content: "new content" },
    title: "Export chat as Markdown",
    showSaveDialog: async () => ({ canceled: false, filePath: outputPath }),
  });
  expect(await readFile(outputPath, "utf8")).toBe("new content");
  expect(await readdir(tempDir)).toEqual(["exported-chat.md"]);

  // When renaming over a directory fails, the temporary file is cleaned up.
  const dirTarget = join(tempDir, "existing-dir");
  await mkdir(dirTarget);
  await expect(
    saveMarkdownFileWithDialog({
      input: { defaultName: "My Chat", content: "should clean up temp" },
      title: "Export chat as Markdown",
      showSaveDialog: async () => ({ canceled: false, filePath: dirTarget }),
    }),
  ).rejects.toThrow();
  expect((await readdir(tempDir)).sort()).toEqual(["existing-dir", "exported-chat.md"]);
});
