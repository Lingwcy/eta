import { constants } from "node:fs";
import { type FileHandle, lstat, open, opendir, readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import type { ModelImageResizeOptions } from "@earendil-works/pi-ai";
import {
  NATIVE_MEDIA_MAX_RAW_BYTES,
  hasGifMagic,
  hasMp4Magic,
  type ImageProcessor,
} from "@eta/core/images/types";
import { containsDirectory } from "@eta/core/service/git/workspace-access";
import type {
  PrepareAttachmentInput,
  PreparedAttachmentResult,
} from "../../shared/composer-context.ts";
import { languageForFileName } from "../../shared/workspace-files.ts";
import { resolveWorkspaceFilePath } from "./workspace-file.ts";

export const ATTACHMENT_IMAGE_MAX_BYTES = 32 * 1024 * 1024;
export const ATTACHMENT_VIDEO_MAX_BYTES = NATIVE_MEDIA_MAX_RAW_BYTES;
export const ATTACHMENT_PDF_MAX_BYTES = 15 * 1024 * 1024;
export const ATTACHMENT_PDF_MAX_PAGES = 50;
export const ATTACHMENT_TEXT_MAX_RAW_BYTES = 2 * 1024 * 1024;
export const ATTACHMENT_TEXT_MAX_INLINE_BYTES = 64 * 1024;
export const ATTACHMENT_TEXT_MAX_INLINE_LINES = 1500;
export const ATTACHMENT_FOLDER_MAX_DEPTH = 3;
export const ATTACHMENT_FOLDER_MAX_ENTRIES = 120;

const BINARY_PROBE_BYTES = 8192;

const FOLDER_SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".venv", "__pycache__"]);

const RASTER_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "avif",
  "heic",
  "heif",
  "tif",
  "tiff",
]);

const RASTER_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/x-ms-bmp",
  "image/avif",
  "image/heic",
  "image/heif",
  "image/tiff",
]);

const ISOBMFF_IMAGE_BRANDS = new Set([
  "avif",
  "avis",
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "mif1",
  "msf1",
]);

function errnoCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function fileExtension(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0 || dot === lower.length - 1) return "";
  return lower.slice(dot + 1);
}

function normalizeMimeType(mimeType?: string): string {
  if (!mimeType) return "";
  return mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function isSvgFile(name: string, mimeType?: string): boolean {
  return fileExtension(name) === "svg" || normalizeMimeType(mimeType) === "image/svg+xml";
}

function hasPdfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

function isPdfFile(name: string, mimeType: string | undefined, probe: Uint8Array): boolean {
  return (
    hasPdfMagic(probe) ||
    fileExtension(name) === "pdf" ||
    normalizeMimeType(mimeType) === "application/pdf"
  );
}

function hasRasterImageMagic(bytes: Uint8Array): boolean {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return true;
  }
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  // GIF87a / GIF89a
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  // BMP: 'BM' + 4 reserved zero bytes at offset 6..9 (avoids matching plain text starting with "BM")
  if (
    bytes.length >= 14 &&
    bytes[0] === 0x42 &&
    bytes[1] === 0x4d &&
    bytes[6] === 0x00 &&
    bytes[7] === 0x00 &&
    bytes[8] === 0x00 &&
    bytes[9] === 0x00
  ) {
    return true;
  }
  // TIFF (little-endian II*\0 or big-endian MM\0*)
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return true;
  }
  // AVIF / HEIC / HEIF (ISO BMFF ftyp box)
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
    if (ISOBMFF_IMAGE_BRANDS.has(brand)) return true;
  }
  return false;
}

function isRasterImage(name: string, mimeType: string | undefined, probe: Uint8Array): boolean {
  if (isSvgFile(name, mimeType)) return false;
  if (hasRasterImageMagic(probe)) return true;
  const ext = fileExtension(name);
  if (ext && RASTER_IMAGE_EXTENSIONS.has(ext)) return true;
  const mime = normalizeMimeType(mimeType);
  if (mime && RASTER_IMAGE_MIMES.has(mime)) return true;
  return false;
}

function isMp4Video(name: string, mimeType: string | undefined, probe: Uint8Array): boolean {
  if (isSvgFile(name, mimeType) || hasRasterImageMagic(probe)) return false;
  if (hasMp4Magic(probe)) return true;
  return fileExtension(name) === "mp4" || normalizeMimeType(mimeType) === "video/mp4";
}

function containsNulByte(bytes: Uint8Array): boolean {
  const probeLength = Math.min(bytes.length, BINARY_PROBE_BYTES);
  for (let i = 0; i < probeLength; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

/** Slices a UTF-8 string to at most `maxBytes` without splitting multi-byte characters. */
function truncateUtf8ToBytes(
  value: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const buf = Buffer.from(value, "utf8");
  if (buf.length <= maxBytes) return { text: value, truncated: false };
  let end = maxBytes;
  // Walk back over any UTF-8 continuation bytes (10xxxxxx) to land on a valid codepoint start.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end--;
  }
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

async function readPositionalRange(
  handle: FileHandle,
  startOffset: number,
  maxBytes: number,
): Promise<Buffer> {
  if (maxBytes <= 0) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let position = startOffset;
  let remaining = maxBytes;
  const chunkSize = Math.min(maxBytes, 64 * 1024);

  while (remaining > 0) {
    const toRead = Math.min(remaining, chunkSize);
    const chunk = Buffer.allocUnsafe(toRead);
    const { bytesRead } = await handle.read(chunk, 0, toRead, position);
    if (bytesRead === 0) break;
    chunks.push(bytesRead === toRead ? chunk : chunk.subarray(0, bytesRead));
    position += bytesRead;
    remaining -= bytesRead;
  }

  if (chunks.length === 0) return Buffer.alloc(0);
  if (chunks.length === 1) return chunks[0]!;
  return Buffer.concat(chunks);
}

async function readRemainingUpTo(
  handle: FileHandle,
  probe: Buffer,
  maxBytes: number,
): Promise<Buffer | "too-large"> {
  if (probe.length > maxBytes) return "too-large";
  // Read up to (maxBytes - probe.length) + 1 so concurrent appends over maxBytes are detected.
  const restMax = maxBytes - probe.length + 1;
  const rest = await readPositionalRange(handle, probe.length, restMax);
  const totalLength = probe.length + rest.length;
  if (totalLength > maxBytes) return "too-large";
  if (rest.length === 0) return probe;
  return Buffer.concat([probe, rest], totalLength);
}

async function describeWorkspaceLocation(resolved: string, workspaceCwd?: string) {
  if (!workspaceCwd) {
    return { displayPath: resolved, insideWorkspace: false };
  }
  const canonicalWorkspace = await realpath(workspaceCwd).catch(() => resolve(workspaceCwd));
  const canonicalTarget = await realpath(resolved).catch(() => resolved);
  const insideWorkspace = containsDirectory(canonicalWorkspace, canonicalTarget);
  if (!insideWorkspace) {
    return { displayPath: resolved, insideWorkspace: false };
  }
  const rel = relative(canonicalWorkspace, canonicalTarget).split(sep).join("/");
  return {
    displayPath: rel || basename(canonicalTarget) || resolved,
    insideWorkspace: true,
  };
}

async function hasAnyVisibleChild(dirPath: string): Promise<boolean> {
  let dir;
  try {
    dir = await opendir(dirPath);
    for await (const entry of dir) {
      if (entry.isDirectory() && FOLDER_SKIP_DIRS.has(entry.name)) continue;
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    await dir?.close().catch(() => {});
  }
}

async function buildFolderTree(rootPath: string): Promise<{
  readonly tree: string;
  readonly entryCount: number;
  readonly truncated: boolean;
}> {
  const lines: string[] = [];
  let entryCount = 0;
  let entriesTruncated = false;
  let depthTruncated = false;

  const visit = async (dirPath: string, depth: number): Promise<void> => {
    if (entriesTruncated) return;
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    const filtered = entries
      .filter((entry) => !(entry.isDirectory() && FOLDER_SKIP_DIRS.has(entry.name)))
      .sort((a, b) => {
        const aDir = a.isDirectory() ? 0 : 1;
        const bDir = b.isDirectory() ? 0 : 1;
        if (aDir !== bDir) return aDir - bDir;
        if (a.name < b.name) return -1;
        if (a.name > b.name) return 1;
        return 0;
      });

    const indent = "  ".repeat(depth - 1);
    for (const entry of filtered) {
      if (entryCount >= ATTACHMENT_FOLDER_MAX_ENTRIES) {
        entriesTruncated = true;
        return;
      }
      const isDir = entry.isDirectory() && !entry.isSymbolicLink();
      lines.push(`${indent}${entry.name}${isDir ? "/" : ""}`);
      entryCount++;

      if (isDir) {
        const childPath = join(dirPath, entry.name);
        if (depth >= ATTACHMENT_FOLDER_MAX_DEPTH) {
          if (await hasAnyVisibleChild(childPath)) depthTruncated = true;
        } else {
          await visit(childPath, depth + 1);
          if (entriesTruncated) return;
        }
      }
    }
  };

  await visit(rootPath, 1);
  return { tree: lines.join("\n"), entryCount, truncated: entriesTruncated || depthTruncated };
}

async function extractPdfAttachment(
  bytes: Uint8Array,
  name: string,
  location?: { readonly path: string; readonly displayPath: string },
): Promise<PreparedAttachmentResult> {
  if (bytes.length > ATTACHMENT_PDF_MAX_BYTES) {
    return { status: "error", reason: "too-large", name };
  }
  try {
    const { getDocumentProxy, extractText } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    try {
      const totalPages = pdf.numPages;
      const pagesToRead = Math.min(totalPages, ATTACHMENT_PDF_MAX_PAGES);
      const pageNumbers = Array.from({ length: pagesToRead }, (_, i) => i + 1);
      const extracted = await extractText(pdf, { mergePages: false, pages: pageNumbers });
      const pageTexts = Array.isArray(extracted.text) ? extracted.text : [extracted.text];

      const formattedPages: string[] = [];
      for (let i = 0; i < pageTexts.length; i++) {
        const cleaned = (pageTexts[i] ?? "").replace(/\r\n?/g, "\n").trim();
        if (!cleaned) continue;
        formattedPages.push(`[Page ${i + 1}]\n${cleaned}`);
      }

      if (formattedPages.length === 0) {
        return { status: "error", reason: "pdf-no-text", name };
      }

      const joined = formattedPages.join("\n\n");
      const bounded = truncateUtf8ToBytes(joined, ATTACHMENT_TEXT_MAX_INLINE_BYTES);
      return {
        status: "ready",
        kind: "pdf",
        name,
        ...(location ? { path: location.path, displayPath: location.displayPath } : {}),
        content: bounded.text,
        pages: totalPages,
        truncated: totalPages > ATTACHMENT_PDF_MAX_PAGES || bounded.truncated,
        size: bytes.length,
      };
    } finally {
      await pdf.loadingTask.destroy().catch(() => {});
    }
  } catch (error) {
    return {
      status: "error",
      reason: "unreadable",
      name,
      ...(error instanceof Error && error.message ? { message: error.message } : {}),
    };
  }
}

function prepareTextAttachment(
  bytes: Uint8Array,
  name: string,
  location?: { readonly path: string; readonly displayPath: string },
): PreparedAttachmentResult {
  if (bytes.length > ATTACHMENT_TEXT_MAX_RAW_BYTES) {
    return { status: "error", reason: "too-large", name };
  }
  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/\r\n?/g, "\n");
  const allLines = decoded === "" ? [] : decoded.split("\n");
  const totalLines = allLines.length;

  let truncated = false;
  let content = decoded;
  if (allLines.length > ATTACHMENT_TEXT_MAX_INLINE_LINES) {
    content = allLines.slice(0, ATTACHMENT_TEXT_MAX_INLINE_LINES).join("\n");
    truncated = true;
  }

  const byteBounded = truncateUtf8ToBytes(content, ATTACHMENT_TEXT_MAX_INLINE_BYTES);
  if (byteBounded.truncated) {
    truncated = true;
    const lastNewline = byteBounded.text.lastIndexOf("\n");
    content = lastNewline > 0 ? byteBounded.text.slice(0, lastNewline) : byteBounded.text;
  }

  const language = languageForFileName(name);
  return {
    status: "ready",
    kind: "text",
    name,
    ...(location ? { path: location.path, displayPath: location.displayPath } : {}),
    ...(language ? { language } : {}),
    content,
    truncated,
    totalLines,
    size: bytes.length,
  };
}

async function prepareImageAttachment(
  bytes: Uint8Array,
  name: string,
  processImage: ImageProcessor | undefined,
  imageResize: ModelImageResizeOptions | undefined,
  preserveNativeMedia?: boolean,
): Promise<PreparedAttachmentResult> {
  const maxBytes =
    preserveNativeMedia && hasGifMagic(bytes)
      ? NATIVE_MEDIA_MAX_RAW_BYTES
      : ATTACHMENT_IMAGE_MAX_BYTES;
  if (bytes.length > maxBytes) {
    return { status: "error", reason: "too-large", name };
  }
  if (!processImage) {
    return {
      status: "error",
      reason: "unreadable",
      name,
      message: "Image processing is unavailable",
    };
  }
  try {
    const attachment = await processImage(bytes, name, {
      ...imageResize,
      ...(preserveNativeMedia ? { preserveNativeMedia: true } : {}),
    });
    return {
      status: "ready",
      kind: "image",
      name,
      size: bytes.length,
      attachment,
    };
  } catch (error) {
    return {
      status: "error",
      reason: "unreadable",
      name,
      ...(error instanceof Error && error.message ? { message: error.message } : {}),
    };
  }
}

function prepareVideoAttachment(bytes: Uint8Array, name: string): PreparedAttachmentResult {
  if (bytes.length > ATTACHMENT_VIDEO_MAX_BYTES) {
    return { status: "error", reason: "too-large", name };
  }
  if (!hasMp4Magic(bytes)) {
    return { status: "error", reason: "unreadable", name };
  }
  return {
    status: "ready",
    kind: "video",
    name,
    size: bytes.length,
    attachment: {
      type: "image",
      name,
      data: Buffer.from(bytes).toString("base64"),
      mimeType: "video/mp4",
    },
  };
}

export interface PrepareComposerAttachmentOptions extends PrepareAttachmentInput {
  readonly processImage?: ImageProcessor;
  readonly imageResize?: ModelImageResizeOptions;
  readonly preserveNativeMedia?: boolean;
  readonly workspaceCwd?: string;
}

/**
 * Classifies and prepares a local file/directory or base64 renderer attachment into a
 * bounded composer representation (image, native video, text, PDF excerpt, folder tree, or workspace file-ref).
 */
export async function prepareComposerAttachment(
  input: PrepareComposerAttachmentOptions,
): Promise<PreparedAttachmentResult> {
  const { source, processImage, imageResize, preserveNativeMedia } = input;
  const workspaceCwd = input.workspaceCwd ?? input.cwd;

  if (!("path" in source)) {
    const name = source.name;
    // Reject absurdly oversized base64 strings before allocating the decoded buffer.
    const estimatedBytes = Math.ceil((source.data.length * 3) / 4);
    if (estimatedBytes > ATTACHMENT_IMAGE_MAX_BYTES + 1024) {
      return { status: "error", reason: "too-large", name };
    }
    const bytes = Buffer.from(source.data, "base64");
    const probe = bytes.subarray(0, Math.min(bytes.length, BINARY_PROBE_BYTES));

    if (isSvgFile(name, source.mimeType)) {
      if (containsNulByte(probe)) {
        return { status: "error", reason: "unsupported-binary", name };
      }
      return prepareTextAttachment(bytes, name);
    }
    if (isRasterImage(name, source.mimeType, probe)) {
      return prepareImageAttachment(bytes, name, processImage, imageResize, preserveNativeMedia);
    }
    if (preserveNativeMedia && isMp4Video(name, source.mimeType, probe)) {
      return prepareVideoAttachment(bytes, name);
    }
    if (isPdfFile(name, source.mimeType, probe)) {
      return extractPdfAttachment(bytes, name);
    }
    if (containsNulByte(probe)) {
      return { status: "error", reason: "unsupported-binary", name };
    }
    return prepareTextAttachment(bytes, name);
  }

  const rawPath = source.path;
  const fallbackName = basename(rawPath.trim()) || rawPath;
  if (!rawPath.trim() || rawPath.includes("\0")) {
    return { status: "error", reason: "missing", name: fallbackName };
  }

  let resolved: string;
  try {
    resolved = resolveWorkspaceFilePath(rawPath, workspaceCwd);
  } catch {
    return { status: "error", reason: "missing", name: fallbackName };
  }

  const name = basename(resolved) || fallbackName;
  let info;
  try {
    const linkInfo = await lstat(resolved);
    info = linkInfo.isSymbolicLink() ? await stat(resolved) : linkInfo;
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
      return { status: "error", reason: "missing", name };
    }
    return { status: "error", reason: "unreadable", name };
  }

  const { displayPath, insideWorkspace } = await describeWorkspaceLocation(resolved, workspaceCwd);

  if (info.isDirectory()) {
    const { tree, entryCount, truncated } = await buildFolderTree(resolved);
    return {
      status: "ready",
      kind: "folder",
      name,
      path: resolved,
      displayPath,
      tree,
      entryCount,
      truncated,
    };
  }

  if (!info.isFile()) {
    return { status: "error", reason: "unreadable", name };
  }

  const openFlags =
    constants.O_RDONLY | (process.platform === "win32" ? 0 : (constants.O_NONBLOCK ?? 0));
  let handle: FileHandle;
  try {
    handle = await open(resolved, openFlags);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { status: "error", reason: "missing", name };
    }
    return { status: "error", reason: "unreadable", name };
  }

  try {
    const fdInfo = await handle.stat();
    if (!fdInfo.isFile()) {
      return { status: "error", reason: "unreadable", name };
    }

    const probe = await readPositionalRange(handle, 0, BINARY_PROBE_BYTES);
    const location = { path: resolved, displayPath };

    if (isSvgFile(name, undefined)) {
      if (containsNulByte(probe)) {
        return insideWorkspace
          ? {
              status: "ready",
              kind: "file-ref",
              name,
              path: resolved,
              displayPath,
              size: fdInfo.size,
            }
          : { status: "error", reason: "unsupported-binary", name };
      }
      if (fdInfo.size > ATTACHMENT_TEXT_MAX_RAW_BYTES) {
        return { status: "error", reason: "too-large", name };
      }
      const full = await readRemainingUpTo(handle, probe, ATTACHMENT_TEXT_MAX_RAW_BYTES);
      if (full === "too-large") return { status: "error", reason: "too-large", name };
      return prepareTextAttachment(full, name, location);
    }

    if (isRasterImage(name, undefined, probe)) {
      const maxBytes =
        preserveNativeMedia && hasGifMagic(probe)
          ? NATIVE_MEDIA_MAX_RAW_BYTES
          : ATTACHMENT_IMAGE_MAX_BYTES;
      if (fdInfo.size > maxBytes) {
        return { status: "error", reason: "too-large", name };
      }
      const full = await readRemainingUpTo(handle, probe, maxBytes);
      if (full === "too-large") return { status: "error", reason: "too-large", name };
      return prepareImageAttachment(full, name, processImage, imageResize, preserveNativeMedia);
    }

    if (preserveNativeMedia && isMp4Video(name, undefined, probe)) {
      if (fdInfo.size > ATTACHMENT_VIDEO_MAX_BYTES) {
        return { status: "error", reason: "too-large", name };
      }
      const full = await readRemainingUpTo(handle, probe, ATTACHMENT_VIDEO_MAX_BYTES);
      if (full === "too-large") return { status: "error", reason: "too-large", name };
      return prepareVideoAttachment(full, name);
    }

    if (isPdfFile(name, undefined, probe)) {
      if (fdInfo.size > ATTACHMENT_PDF_MAX_BYTES) {
        return { status: "error", reason: "too-large", name };
      }
      const full = await readRemainingUpTo(handle, probe, ATTACHMENT_PDF_MAX_BYTES);
      if (full === "too-large") return { status: "error", reason: "too-large", name };
      return extractPdfAttachment(full, name, location);
    }

    if (containsNulByte(probe)) {
      return insideWorkspace
        ? {
            status: "ready",
            kind: "file-ref",
            name,
            path: resolved,
            displayPath,
            size: fdInfo.size,
          }
        : { status: "error", reason: "unsupported-binary", name };
    }

    if (fdInfo.size > ATTACHMENT_TEXT_MAX_RAW_BYTES) {
      return { status: "error", reason: "too-large", name };
    }
    const full = await readRemainingUpTo(handle, probe, ATTACHMENT_TEXT_MAX_RAW_BYTES);
    if (full === "too-large") return { status: "error", reason: "too-large", name };
    return prepareTextAttachment(full, name, location);
  } catch (error) {
    return {
      status: "error",
      reason: "unreadable",
      name,
      ...(error instanceof Error && error.message ? { message: error.message } : {}),
    };
  } finally {
    await handle.close().catch(() => {});
  }
}
