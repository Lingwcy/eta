import { fileURLToPath } from "node:url";

export interface AsyncClipboardItemLike {
  readonly types: readonly string[];
  getType(type: string): Promise<unknown>;
}

export interface ClipboardReader {
  read?(format?: string): string | Promise<readonly AsyncClipboardItemLike[]>;
  readBuffer?(format: string): Buffer;
}

const OS_CLIPBOARD_PREFIX = "electron application/osclipboard;format=";

function osClipboardMime(format: string): string {
  return `${OS_CLIPBOARD_PREFIX}"${format}"`;
}

function unescapeXml(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g, (match, entity: string) => {
    switch (entity) {
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "amp":
        return "&";
      default: {
        const codePoint = entity.startsWith("#x")
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        if (
          !Number.isInteger(codePoint) ||
          codePoint <= 0 ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
          return match;
        }
        return String.fromCodePoint(codePoint);
      }
    }
  });
}

/** Parses macOS `NSFilenamesPboardType` XML plist buffers into local file paths. */
export function parseMacFilenamesPlist(xml: string): string[] {
  if (!xml) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  const stringTag = /<string>([\s\S]*?)<\/string>/g;
  for (const match of xml.matchAll(stringTag)) {
    const raw = match[1];
    if (!raw) continue;
    const unescaped = unescapeXml(raw);
    if (!unescaped || !unescaped.isWellFormed() || unescaped.includes("\0") || seen.has(unescaped))
      continue;
    seen.add(unescaped);
    paths.push(unescaped);
  }
  return paths;
}

function decodeFileUrl(url: URL, platform: NodeJS.Platform): string | null {
  if (url.protocol !== "file:") return null;
  // Ignore non-local hostnames on all platforms (prevents remote Windows SMB/UNC paths from pasted URLs).
  if (url.hostname && url.hostname.toLowerCase() !== "localhost") {
    return null;
  }
  if (platform === "win32") {
    try {
      const localUrl = url.hostname ? new URL(`file://${url.pathname}`) : url;
      return fileURLToPath(localUrl, { windows: true });
    } catch {
      return null;
    }
  }
  try {
    return fileURLToPath(url, { windows: false });
  } catch {
    return null;
  }
}

/** Parses `text/uri-list` or `public.file-url` payloads into decoded local file paths. */
export function parseFileUriList(
  raw: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (!raw) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  const cleaned = raw.replace(/\0+$/g, "");
  for (const rawLine of cleaned.split(/\r\n|\n|\r/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    let parsed: URL;
    try {
      parsed = new URL(line);
    } catch {
      continue;
    }
    const decoded = decodeFileUrl(parsed, platform);
    if (!decoded || decoded.includes("\0") || seen.has(decoded)) continue;
    seen.add(decoded);
    paths.push(decoded);
  }
  return paths;
}

/** Parses Windows `FileNameW` UTF-16LE NUL-terminated clipboard buffers. */
export function parseWindowsFilenameBuffer(buffer: Buffer): string[] {
  if (buffer.length < 2) return [];
  const evenLength = buffer.length - (buffer.length % 2);
  const decoded = buffer.subarray(0, evenLength).toString("utf16le");
  const nulIndex = decoded.indexOf("\0");
  const first = nulIndex >= 0 ? decoded.slice(0, nulIndex) : decoded;
  return first && first.isWellFormed() ? [first] : [];
}

async function readItemBuffer(
  item: AsyncClipboardItemLike,
  type: string,
): Promise<Buffer | undefined> {
  if (!item.types.includes(type)) return undefined;
  const payload = await item.getType(type);
  if (
    payload &&
    typeof payload === "object" &&
    "arrayBuffer" in payload &&
    typeof payload.arrayBuffer === "function"
  ) {
    return Buffer.from(await (payload as Blob).arrayBuffer());
  }
  return undefined;
}

function appendUnique(target: string[], seen: Set<string>, items: readonly string[]) {
  for (const value of items) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    target.push(value);
  }
}

/**
 * Reads OS file-manager file paths from Electron's clipboard across macOS, Linux, and Windows.
 * Supports both Electron 44's async `clipboard.read()` (`ClipboardItem[]`) API and legacy
 * synchronous `clipboard.readBuffer()` / `clipboard.read(format)` APIs.
 */
export async function readClipboardFilePaths(
  clipboard: ClipboardReader,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  try {
    if (typeof clipboard.readBuffer === "function") {
      if (platform === "darwin") {
        const plistBuffer = clipboard.readBuffer("NSFilenamesPboardType");
        if (plistBuffer && plistBuffer.length > 0) {
          const plistPaths = parseMacFilenamesPlist(plistBuffer.toString("utf8"));
          if (plistPaths.length > 0) return plistPaths;
        }
        const fileUrl =
          typeof clipboard.read === "function" ? clipboard.read("public.file-url") : "";
        if (typeof fileUrl === "string" && fileUrl) {
          return parseFileUriList(fileUrl, "darwin");
        }
        return [];
      }

      if (platform === "win32") {
        const raw = clipboard.readBuffer("FileNameW");
        if (raw && raw.length > 0) {
          return parseWindowsFilenameBuffer(raw);
        }
        return [];
      }

      const uriBuffer = clipboard.readBuffer("text/uri-list");
      if (uriBuffer && uriBuffer.length > 0) {
        return parseFileUriList(uriBuffer.toString("utf8"), platform);
      }
      return [];
    }

    if (typeof clipboard.read === "function") {
      const items = await clipboard.read();
      if (!Array.isArray(items)) return [];

      const paths: string[] = [];
      const seen = new Set<string>();
      for (const item of items) {
        const beforeCount = paths.length;
        if (platform === "darwin") {
          for (const format of [
            osClipboardMime("NSFilenamesPboardType"),
            "NSFilenamesPboardType",
          ]) {
            const buf = await readItemBuffer(item, format);
            if (buf && buf.length > 0) {
              appendUnique(paths, seen, parseMacFilenamesPlist(buf.toString("utf8")));
            }
          }
          if (paths.length === beforeCount) {
            for (const format of [
              "text/uri-list",
              osClipboardMime("public.file-url"),
              "public.file-url",
            ]) {
              const buf = await readItemBuffer(item, format);
              if (buf && buf.length > 0) {
                appendUnique(paths, seen, parseFileUriList(buf.toString("utf8"), "darwin"));
              }
            }
          }
          continue;
        }

        if (platform === "win32") {
          const uriBuf = await readItemBuffer(item, "text/uri-list");
          if (uriBuf && uriBuf.length > 0) {
            appendUnique(paths, seen, parseFileUriList(uriBuf.toString("utf8"), "win32"));
          }
          if (paths.length === beforeCount) {
            for (const format of [osClipboardMime("FileNameW"), "FileNameW"]) {
              const buf = await readItemBuffer(item, format);
              if (buf && buf.length > 0) {
                appendUnique(paths, seen, parseWindowsFilenameBuffer(buf));
              }
            }
          }
          continue;
        }

        for (const format of ["text/uri-list", osClipboardMime("text/uri-list")]) {
          const buf = await readItemBuffer(item, format);
          if (buf && buf.length > 0) {
            appendUnique(paths, seen, parseFileUriList(buf.toString("utf8"), platform));
          }
        }
      }
      return paths;
    }

    return [];
  } catch {
    return [];
  }
}
