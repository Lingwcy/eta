import { writeFile as fsWriteFile } from "node:fs/promises";
import { CoreError } from "@eta/core/service/errors";

export const MAX_MARKDOWN_FILENAME_LENGTH = 255;
export const MAX_MARKDOWN_CONTENT_BYTES = 20 * 1024 * 1024;

export interface SaveMarkdownFileInput {
  readonly defaultName: string;
  readonly content: string;
}

export interface SaveMarkdownFileResult {
  readonly saved: boolean;
  readonly filePath?: string;
}

/** Strips path segments, control bytes, and invalid filename chars, ensuring a `.md` extension. */
export function sanitizeMarkdownFilename(raw: string): string {
  const withoutControls = Array.from(raw.trim())
    .map((ch) => (ch.charCodeAt(0) < 32 ? "-" : ch))
    .join("");
  const withoutExt = withoutControls.replace(/^.*[/\\]/, "").replace(/\.md$/i, "");
  const base = withoutExt
    .replace(/[<>:"/\\|?*\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return base ? `${base}.md` : "chat.md";
}

export function validateSaveMarkdownInput(raw: unknown): SaveMarkdownFileInput {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CoreError({ code: "InvalidInput", message: "请求参数无效" });
  }
  const record = raw as Record<string, unknown>;
  if (
    typeof record.defaultName !== "string" ||
    record.defaultName.length === 0 ||
    record.defaultName.length > MAX_MARKDOWN_FILENAME_LENGTH ||
    typeof record.content !== "string" ||
    Buffer.byteLength(record.content, "utf8") > MAX_MARKDOWN_CONTENT_BYTES
  ) {
    throw new CoreError({ code: "InvalidInput", message: "请求参数无效" });
  }
  return { defaultName: record.defaultName, content: record.content };
}

export async function saveMarkdownFileWithDialog({
  input,
  title,
  showSaveDialog,
  writeFile = (filePath, content) => fsWriteFile(filePath, content, "utf8"),
}: {
  readonly input: SaveMarkdownFileInput;
  readonly title: string;
  readonly showSaveDialog: (options: {
    title: string;
    defaultPath: string;
    filters: Array<{ name: string; extensions: string[] }>;
  }) => Promise<{ canceled: boolean; filePath?: string }>;
  readonly writeFile?: (filePath: string, content: string) => Promise<void>;
}): Promise<SaveMarkdownFileResult> {
  const defaultPath = sanitizeMarkdownFilename(input.defaultName);
  const result = await showSaveDialog({
    title,
    defaultPath,
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (result.canceled || !result.filePath) {
    return { saved: false };
  }
  await writeFile(result.filePath, input.content);
  return { saved: true, filePath: result.filePath };
}
