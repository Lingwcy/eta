import { expect, test } from "vite-plus/test";
import {
  parseFileUriList,
  parseMacFilenamesPlist,
  parseWindowsFilenameBuffer,
  readClipboardFilePaths,
  type AsyncClipboardItemLike,
  type ClipboardReader,
} from "./clipboard-files.ts";

function makeAsyncItem(entries: Record<string, Buffer | string>): AsyncClipboardItemLike {
  return {
    types: Object.keys(entries),
    async getType(type: string) {
      const value = entries[type];
      if (value === undefined) throw new Error(`Missing type ${type}`);
      const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : value;
      return new Blob([new Uint8Array(bytes)]);
    },
  };
}

test("parseMacFilenamesPlist decodes multiple paths, Unicode, and XML entities safely", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<array>
  <string>/Users/alice/Documents/R&amp;D &lt;2026&gt;/note &quot;final&quot; &apos;v1&apos;.md</string>
  <string>/Users/alice/中文目录/a&amp;lt;b&#39;c&#x26;d.txt</string>
  <string>/Users/alice/Documents/R&amp;D &lt;2026&gt;/note &quot;final&quot; &apos;v1&apos;.md</string>
</array>
</plist>`;

  expect(parseMacFilenamesPlist(xml)).toEqual([
    `/Users/alice/Documents/R&D <2026>/note "final" 'v1'.md`,
    `/Users/alice/中文目录/a&lt;b'c&d.txt`,
  ]);
  expect(parseMacFilenamesPlist("")).toEqual([]);
  expect(parseMacFilenamesPlist("<plist><array></array></plist>")).toEqual([]);
  // Lone UTF-16 surrogate and NUL XML entities must not produce ill-formed UTF-16 or NUL bytes.
  const withSurrogate = parseMacFilenamesPlist(
    "<plist><array><string>/tmp/&#xD800;&#57343;&#0;.txt</string></array></plist>",
  );
  expect(withSurrogate).toEqual(["/tmp/&#xD800;&#57343;&#0;.txt"]);
  expect(withSurrogate[0]?.isWellFormed()).toBe(true);
});

test("parseFileUriList decodes file:// URIs, skips comments/blank/non-file lines, and handles Windows paths", () => {
  const linuxRaw = [
    "# Copied from file manager",
    "",
    "file:///home/alice/my%20project/src/app.ts",
    "file://localhost/home/alice/%E4%B8%AD%E6%96%87/readme.md",
    "https://example.com/not-a-file",
    "file://remote-host/share/ignored.txt",
    "file:///home/alice/my%20project/src/app.ts",
  ].join("\r\n");

  expect(parseFileUriList(linuxRaw, "linux")).toEqual([
    "/home/alice/my project/src/app.ts",
    "/home/alice/中文/readme.md",
  ]);

  expect(parseFileUriList("file:///C:/Users/Alice/My%20Docs/a.pdf\n", "win32")).toEqual([
    "C:\\Users\\Alice\\My Docs\\a.pdf",
  ]);
  expect(
    parseFileUriList(
      ["file://attacker.example/share/evil.txt", "file://localhost/C:/Users/Alice/local.pdf"].join(
        "\r\n",
      ),
      "win32",
    ),
  ).toEqual(["C:\\Users\\Alice\\local.pdf"]);
});

test("parseWindowsFilenameBuffer decodes UTF-16LE NUL-terminated paths and ignores trailing garbage", () => {
  const path = "C:\\Users\\Alice\\工作\\spec.pdf";
  const buf = Buffer.concat([
    Buffer.from(`${path}\0ignored-trailing`, "utf16le"),
    Buffer.from([0xff]), // odd trailing byte
  ]);
  expect(parseWindowsFilenameBuffer(buf)).toEqual([path]);
  expect(parseWindowsFilenameBuffer(Buffer.alloc(0))).toEqual([]);
  expect(parseWindowsFilenameBuffer(Buffer.from("\0\0", "utf16le"))).toEqual([]);
  // Reject lone UTF-16 surrogates from malformed clipboard buffers.
  expect(parseWindowsFilenameBuffer(Buffer.from([0x00, 0xd8, 0x00, 0x00]))).toEqual([]);
});

test("readClipboardFilePaths supports legacy sync buffer clipboard across macOS, Linux, and Windows", async () => {
  const macPlist: ClipboardReader = {
    read: () => "",
    readBuffer: (format) =>
      format === "NSFilenamesPboardType"
        ? Buffer.from("<plist><array><string>/tmp/one.ts</string></array></plist>", "utf8")
        : Buffer.alloc(0),
  };
  await expect(readClipboardFilePaths(macPlist, "darwin")).resolves.toEqual(["/tmp/one.ts"]);

  const macFallback: ClipboardReader = {
    read: (format) => (format === "public.file-url" ? "file:///tmp/two%20file.png\0" : ""),
    readBuffer: () => Buffer.alloc(0),
  };
  await expect(readClipboardFilePaths(macFallback, "darwin")).resolves.toEqual([
    "/tmp/two file.png",
  ]);

  const linuxReader: ClipboardReader = {
    read: () => "",
    readBuffer: (format) =>
      format === "text/uri-list"
        ? Buffer.from("# comment\nfile:///tmp/linux%20doc.pdf\n", "utf8")
        : Buffer.alloc(0),
  };
  await expect(readClipboardFilePaths(linuxReader, "linux")).resolves.toEqual([
    "/tmp/linux doc.pdf",
  ]);

  const winReader: ClipboardReader = {
    read: () => "",
    readBuffer: (format) =>
      format === "FileNameW" ? Buffer.from("C:\\work\\file.ts\0", "utf16le") : Buffer.alloc(0),
  };
  await expect(readClipboardFilePaths(winReader, "win32")).resolves.toEqual(["C:\\work\\file.ts"]);

  const brokenReader: ClipboardReader = {
    read: () => {
      throw new Error("clipboard unavailable");
    },
    readBuffer: () => {
      throw new Error("clipboard unavailable");
    },
  };
  await expect(readClipboardFilePaths(brokenReader, "darwin")).resolves.toEqual([]);
});

test("readClipboardFilePaths supports Electron 44 async ClipboardItem[] API across platforms", async () => {
  const macAsyncPlist: ClipboardReader = {
    read: async () => [
      makeAsyncItem({
        'electron application/osclipboard;format="NSFilenamesPboardType"':
          "<plist><array><string>/Users/alice/a.ts</string><string>/Users/alice/b.pdf</string></array></plist>",
      }),
    ],
  };
  await expect(readClipboardFilePaths(macAsyncPlist, "darwin")).resolves.toEqual([
    "/Users/alice/a.ts",
    "/Users/alice/b.pdf",
  ]);

  const macAsyncFallback: ClipboardReader = {
    read: async () => [
      makeAsyncItem({
        'electron application/osclipboard;format="public.file-url"':
          "file:///Users/alice/my%20doc.md\0",
      }),
      makeAsyncItem({
        'electron application/osclipboard;format="public.file-url"':
          "file:///Users/alice/second.ts\0",
      }),
    ],
  };
  await expect(readClipboardFilePaths(macAsyncFallback, "darwin")).resolves.toEqual([
    "/Users/alice/my doc.md",
    "/Users/alice/second.ts",
  ]);

  const linuxAsyncUriList: ClipboardReader = {
    read: async () => [
      makeAsyncItem({
        "text/uri-list": "# comment\r\nfile:///home/alice/readme.md\r\n",
      }),
    ],
  };
  await expect(readClipboardFilePaths(linuxAsyncUriList, "linux")).resolves.toEqual([
    "/home/alice/readme.md",
  ]);

  const winAsyncFileNameW: ClipboardReader = {
    read: async () => [
      makeAsyncItem({
        'electron application/osclipboard;format="FileNameW"': Buffer.from(
          "C:\\repo\\src\\main.ts\0",
          "utf16le",
        ),
      }),
    ],
  };
  await expect(readClipboardFilePaths(winAsyncFileNameW, "win32")).resolves.toEqual([
    "C:\\repo\\src\\main.ts",
  ]);

  const rejectingAsync: ClipboardReader = {
    read: async () => {
      throw new Error("permission denied");
    },
  };
  await expect(readClipboardFilePaths(rejectingAsync, "darwin")).resolves.toEqual([]);
});
