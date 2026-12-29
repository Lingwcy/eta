import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ImageProcessor } from "@eta/core/images/types";
import { processImage as realProcessImage } from "@eta/core/node/images";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  ATTACHMENT_FOLDER_MAX_ENTRIES,
  ATTACHMENT_PDF_MAX_BYTES,
  ATTACHMENT_TEXT_MAX_INLINE_BYTES,
  ATTACHMENT_TEXT_MAX_INLINE_LINES,
  ATTACHMENT_TEXT_MAX_RAW_BYTES,
  ATTACHMENT_VIDEO_MAX_BYTES,
  prepareComposerAttachment,
} from "./attachments.ts";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix = "eta-attach-") {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMinimalPdf(pageTexts: readonly string[]): Buffer {
  const objects: string[] = [];
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push("");
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  const kidRefs: string[] = [];
  for (const text of pageTexts) {
    const contentObjNum = objects.length + 1;
    const escaped = text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
    const streamBody = text ? `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n` : "";
    objects.push(
      `${contentObjNum} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, "latin1")} >>\nstream\n${streamBody}endstream\nendobj\n`,
    );
    const pageObjNum = objects.length + 1;
    objects.push(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`,
    );
    kidRefs.push(`${pageObjNum} 0 R`);
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${kidRefs.join(" ")}] /Count ${kidRefs.length} >>\nendobj\n`;

  const header = "%PDF-1.4\n";
  const parts: Buffer[] = [Buffer.from(header, "latin1")];
  const offsets: number[] = [0];
  let cursor = Buffer.byteLength(header, "latin1");
  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(obj, "latin1");
    parts.push(buf);
    cursor += buf.length;
  }
  const xrefOffset = cursor;
  const xrefLines = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
    ...offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n `),
    "trailer",
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  ];
  parts.push(Buffer.from(xrefLines.join("\n"), "latin1"));
  return Buffer.concat(parts);
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==",
  "base64",
);

const mockImageProcessor: ImageProcessor = async (bytes, name) => ({
  type: "image",
  name,
  mimeType: "image/png",
  data: Buffer.from(bytes).toString("base64"),
});

test("always classifies SVG files and image/svg+xml blobs as UTF-8 text, never raster images", async () => {
  const root = await makeTempDir();
  const svgContent = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>\n';
  const svgPath = join(root, "icon.svg");
  await writeFile(svgPath, svgContent, "utf8");

  const processImage = vi.fn(mockImageProcessor);
  const diskResult = await prepareComposerAttachment({
    source: { path: "icon.svg" },
    workspaceCwd: root,
    processImage,
  });
  expect(diskResult).toMatchObject({
    status: "ready",
    kind: "text",
    name: "icon.svg",
    displayPath: "icon.svg",
    language: "xml",
    content: svgContent,
    truncated: false,
    totalLines: 2,
  });

  const blobResult = await prepareComposerAttachment({
    source: {
      data: Buffer.from(svgContent, "utf8").toString("base64"),
      name: "vector.xml",
      mimeType: "image/svg+xml; charset=utf-8",
    },
    processImage,
  });
  expect(blobResult).toMatchObject({
    status: "ready",
    kind: "text",
    name: "vector.xml",
    content: svgContent,
  });
  expect(processImage).not.toHaveBeenCalled();
});

test("classifies raster images by magic bytes or MIME and does not misclassify text starting with BM", async () => {
  const root = await makeTempDir();
  const pngPath = join(root, "photo.png");
  await writeFile(pngPath, PNG_1X1);

  const processImage = vi.fn(mockImageProcessor);
  const pngResult = await prepareComposerAttachment({
    source: { path: pngPath },
    workspaceCwd: root,
    processImage,
  });
  expect(pngResult).toMatchObject({
    status: "ready",
    kind: "image",
    name: "photo.png",
    size: PNG_1X1.length,
    attachment: { type: "image", name: "photo.png", mimeType: "image/png" },
  });
  expect(processImage).toHaveBeenCalledTimes(1);

  // Base64 image blob without extension relies on magic bytes.
  const blobImg = await prepareComposerAttachment({
    source: { data: PNG_1X1.toString("base64"), name: "pasted" },
    processImage,
  });
  expect(blobImg).toMatchObject({ status: "ready", kind: "image", name: "pasted" });
  expect(processImage).toHaveBeenCalledTimes(2);

  // Plain UTF-8 text starting with "BM" must NOT trigger BMP image magic.
  const bmTextPath = join(root, "notes.md");
  await writeFile(bmTextPath, "BM25 ranking algorithm notes\n", "utf8");
  const bmResult = await prepareComposerAttachment({
    source: { path: bmTextPath },
    workspaceCwd: root,
    processImage,
  });
  expect(bmResult).toMatchObject({
    status: "ready",
    kind: "text",
    name: "notes.md",
    language: "markdown",
    content: "BM25 ranking algorithm notes\n",
  });
  expect(processImage).toHaveBeenCalledTimes(2);
});

test("prepares UTF-8 text/code files with line/byte excerpt limits and 2 MiB hard raw size cap", async () => {
  const root = await makeTempDir();

  // Normal file with CRLF normalization + language detection + relative displayPath.
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "app.ts"), "const a = 1;\r\nconst b = 2;\r\n", "utf8");
  const normal = await prepareComposerAttachment({
    source: { path: "src/app.ts" },
    workspaceCwd: root,
  });
  expect(normal).toMatchObject({
    status: "ready",
    kind: "text",
    name: "app.ts",
    displayPath: "src/app.ts",
    language: "typescript",
    content: "const a = 1;\nconst b = 2;\n",
    truncated: false,
    totalLines: 3,
  });

  // Exceeding 1500 lines truncates inline excerpt while keeping accurate totalLines.
  const manyLines = Array.from(
    { length: ATTACHMENT_TEXT_MAX_INLINE_LINES + 25 },
    (_, i) => `line-${i + 1}`,
  ).join("\n");
  await writeFile(join(root, "many.log"), manyLines, "utf8");
  const lineCapped = await prepareComposerAttachment({
    source: { path: "many.log" },
    workspaceCwd: root,
  });
  expect(lineCapped).toMatchObject({
    status: "ready",
    kind: "text",
    truncated: true,
    totalLines: ATTACHMENT_TEXT_MAX_INLINE_LINES + 25,
  });
  if (lineCapped.status === "ready" && lineCapped.kind === "text") {
    expect(lineCapped.content.split("\n")).toHaveLength(ATTACHMENT_TEXT_MAX_INLINE_LINES);
  }

  // Exceeding 64 KiB inline cap (but <= 2 MiB raw) truncates cleanly on UTF-8 boundary.
  const line100 = "中".repeat(33) + "\n"; // 100 bytes per line
  const over64k = line100.repeat(Math.ceil(ATTACHMENT_TEXT_MAX_INLINE_BYTES / 100) + 50);
  await writeFile(join(root, "wide.txt"), over64k, "utf8");
  const byteCapped = await prepareComposerAttachment({
    source: { path: "wide.txt" },
    workspaceCwd: root,
  });
  expect(byteCapped.status).toBe("ready");
  if (byteCapped.status === "ready" && byteCapped.kind === "text") {
    expect(byteCapped.truncated).toBe(true);
    expect(Buffer.byteLength(byteCapped.content, "utf8")).toBeLessThanOrEqual(
      ATTACHMENT_TEXT_MAX_INLINE_BYTES,
    );
    expect(byteCapped.content.includes("\uFFFD")).toBe(false);
  }

  // Exceeding 2 MiB raw cap returns too-large.
  await writeFile(join(root, "huge.txt"), Buffer.alloc(ATTACHMENT_TEXT_MAX_RAW_BYTES + 16, 0x61));
  expect(
    await prepareComposerAttachment({ source: { path: "huge.txt" }, workspaceCwd: root }),
  ).toEqual({
    status: "error",
    reason: "too-large",
    name: "huge.txt",
  });
});

test("extracts PDF pages via unpdf with [Page N] markers, 50-page cap, pdf-no-text, and 15 MiB limit", async () => {
  const root = await makeTempDir();

  // Multi-page PDF.
  const twoPage = createMinimalPdf(["Hello Page One", "Second Page Content"]);
  const pdfPath = join(root, "spec.pdf");
  await writeFile(pdfPath, twoPage);

  const extracted = await prepareComposerAttachment({
    source: { path: "spec.pdf" },
    workspaceCwd: root,
  });
  expect(extracted).toMatchObject({
    status: "ready",
    kind: "pdf",
    name: "spec.pdf",
    displayPath: "spec.pdf",
    pages: 2,
    truncated: false,
    size: twoPage.length,
  });
  if (extracted.status === "ready" && extracted.kind === "pdf") {
    expect(extracted.content).toContain("[Page 1]");
    expect(extracted.content).toContain("Hello Page One");
    expect(extracted.content).toContain("[Page 2]");
    expect(extracted.content).toContain("Second Page Content");
  }

  // Blank / scanned PDF with no extractable text -> pdf-no-text.
  const emptyPdf = createMinimalPdf([""]);
  const noText = await prepareComposerAttachment({
    source: {
      data: emptyPdf.toString("base64"),
      name: "scanned.pdf",
      mimeType: "application/pdf",
    },
  });
  expect(noText).toEqual({
    status: "error",
    reason: "pdf-no-text",
    name: "scanned.pdf",
  });

  // > 50 pages caps at 50 and sets truncated: true.
  const fiftyTwoPages = createMinimalPdf(Array.from({ length: 52 }, (_, i) => `Body ${i + 1}`));
  const cappedPdf = await prepareComposerAttachment({
    source: { data: fiftyTwoPages.toString("base64"), name: "long.pdf" },
  });
  expect(cappedPdf).toMatchObject({
    status: "ready",
    kind: "pdf",
    name: "long.pdf",
    pages: 52,
    truncated: true,
  });
  if (cappedPdf.status === "ready" && cappedPdf.kind === "pdf") {
    expect(cappedPdf.content).toContain("[Page 50]");
    expect(cappedPdf.content).not.toContain("[Page 51]");
  }

  // Oversized PDF (> 15 MiB) returns too-large without invoking parser.
  const oversizedHeader = Buffer.alloc(ATTACHMENT_PDF_MAX_BYTES + 10);
  oversizedHeader.write("%PDF-1.4\n", 0, "latin1");
  const hugePdfPath = join(root, "huge.pdf");
  await writeFile(hugePdfPath, oversizedHeader);
  expect(
    await prepareComposerAttachment({ source: { path: hugePdfPath }, workspaceCwd: root }),
  ).toEqual({
    status: "error",
    reason: "too-large",
    name: "huge.pdf",
  });
});

test("builds bounded folder tree summaries and handles binary files inside vs outside workspace", async () => {
  const workspace = await makeTempDir("eta-attach-ws-");
  const outside = await makeTempDir("eta-attach-out-");

  // Directory with skipped folders and nested levels.
  const targetDir = join(workspace, "pkg");
  await mkdir(join(targetDir, "a", "b", "c", "d"), { recursive: true });
  await mkdir(join(targetDir, "node_modules", "dep"), { recursive: true });
  await mkdir(join(targetDir, ".git"), { recursive: true });
  await writeFile(join(targetDir, "index.ts"), "export {};", "utf8");
  await writeFile(join(targetDir, "a", "b", "c", "d", "deep.ts"), "", "utf8");
  await writeFile(join(targetDir, "node_modules", "dep", "x.js"), "", "utf8");

  const folderResult = await prepareComposerAttachment({
    source: { path: "pkg" },
    workspaceCwd: workspace,
  });
  expect(folderResult).toMatchObject({
    status: "ready",
    kind: "folder",
    name: "pkg",
    displayPath: "pkg",
    truncated: true,
  });
  if (folderResult.status === "ready" && folderResult.kind === "folder") {
    expect(folderResult.tree).toContain("a/");
    expect(folderResult.tree).toContain("index.ts");
    expect(folderResult.tree).not.toContain("node_modules");
    expect(folderResult.tree).not.toContain(".git");
    expect(folderResult.tree).not.toContain("deep.ts");
  }

  // Folder with > 120 entries caps at 120.
  const manyDir = join(workspace, "many-files");
  await mkdir(manyDir, { recursive: true });
  await Promise.all(
    Array.from({ length: ATTACHMENT_FOLDER_MAX_ENTRIES + 15 }, (_, i) =>
      writeFile(join(manyDir, `f-${String(i).padStart(3, "0")}.txt`), "", "utf8"),
    ),
  );
  const cappedFolder = await prepareComposerAttachment({
    source: { path: "many-files" },
    workspaceCwd: workspace,
  });
  expect(cappedFolder).toMatchObject({
    status: "ready",
    kind: "folder",
    entryCount: ATTACHMENT_FOLDER_MAX_ENTRIES,
    truncated: true,
  });

  // Binary file inside workspace -> file-ref; outside workspace -> unsupported-binary.
  const binBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02]);
  const wsBin = join(workspace, "archive.zip");
  const extBin = join(outside, "archive.zip");
  await writeFile(wsBin, binBytes);
  await writeFile(extBin, binBytes);

  expect(
    await prepareComposerAttachment({ source: { path: wsBin }, workspaceCwd: workspace }),
  ).toEqual({
    status: "ready",
    kind: "file-ref",
    name: "archive.zip",
    path: wsBin,
    displayPath: "archive.zip",
    size: binBytes.length,
  });

  expect(
    await prepareComposerAttachment({ source: { path: extBin }, workspaceCwd: workspace }),
  ).toEqual({
    status: "error",
    reason: "unsupported-binary",
    name: "archive.zip",
  });

  // Symlink to regular file works; missing file returns missing.
  const targetFile = join(workspace, "real.txt");
  const linkFile = join(workspace, "link.txt");
  await writeFile(targetFile, "via symlink", "utf8");
  await symlink(targetFile, linkFile);
  expect(
    await prepareComposerAttachment({ source: { path: "link.txt" }, workspaceCwd: workspace }),
  ).toMatchObject({
    status: "ready",
    kind: "text",
    name: "link.txt",
    content: "via symlink",
  });

  expect(
    await prepareComposerAttachment({ source: { path: "nope.txt" }, workspaceCwd: workspace }),
  ).toEqual({
    status: "error",
    reason: "missing",
    name: "nope.txt",
  });
});

test.skipIf(process.platform === "win32")(
  "rejects FIFOs/named pipes immediately without blocking",
  async () => {
    const root = await makeTempDir("eta-attach-fifo-");
    const fifoPath = join(root, "pipe.fifo");
    await execFileAsync("mkfifo", [fifoPath]);

    const result = await prepareComposerAttachment({
      source: { path: fifoPath },
      workspaceCwd: root,
    });
    expect(result).toEqual({
      status: "error",
      reason: "unreadable",
      name: "pipe.fifo",
    });
  },
);

test("preserves native GIF and MP4 when preserveNativeMedia is enabled and keeps default behavior otherwise", async () => {
  const workspace = await makeTempDir("eta-attach-media-ws-");
  const outside = await makeTempDir("eta-attach-media-out-");
  const gifBytes = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "base64",
  );
  const mp4Bytes = Buffer.from("000000186674797069736f6d0000020069736f6d6d703431", "hex");

  const gifPath = join(workspace, "anim.gif");
  const wsMp4Path = join(workspace, "clip.mp4");
  const extMp4Path = join(outside, "demo.mp4");
  const corruptMp4Path = join(workspace, "corrupt.mp4");
  await writeFile(gifPath, gifBytes);
  await writeFile(wsMp4Path, mp4Bytes);
  await writeFile(extMp4Path, mp4Bytes);
  await writeFile(corruptMp4Path, Buffer.from("not an mp4 file\x00\x01", "binary"));

  // Default (non-Antigravity): GIF converts to PNG, workspace MP4 becomes file-ref, external MP4 fails.
  const defaultGif = await prepareComposerAttachment({
    source: { path: gifPath },
    workspaceCwd: workspace,
    processImage: realProcessImage,
  });
  expect(defaultGif).toMatchObject({
    status: "ready",
    kind: "image",
    attachment: { mimeType: "image/png" },
  });
  expect(
    await prepareComposerAttachment({
      source: { path: wsMp4Path },
      workspaceCwd: workspace,
      processImage: realProcessImage,
    }),
  ).toMatchObject({ status: "ready", kind: "file-ref", name: "clip.mp4" });
  expect(
    await prepareComposerAttachment({
      source: { path: extMp4Path },
      workspaceCwd: workspace,
      processImage: realProcessImage,
    }),
  ).toEqual({ status: "error", reason: "unsupported-binary", name: "demo.mp4" });

  // Antigravity ACP (preserveNativeMedia: true): GIF stays raw image/gif, MP4 becomes native video/mp4.
  const nativeGif = await prepareComposerAttachment({
    source: { path: gifPath },
    workspaceCwd: workspace,
    processImage: realProcessImage,
    preserveNativeMedia: true,
  });
  expect(nativeGif).toEqual({
    status: "ready",
    kind: "image",
    name: "anim.gif",
    size: gifBytes.length,
    attachment: {
      type: "image",
      name: "anim.gif",
      mimeType: "image/gif",
      data: gifBytes.toString("base64"),
    },
  });

  const nativeMp4 = await prepareComposerAttachment({
    source: { path: extMp4Path },
    workspaceCwd: workspace,
    processImage: realProcessImage,
    preserveNativeMedia: true,
  });
  expect(nativeMp4).toEqual({
    status: "ready",
    kind: "video",
    name: "demo.mp4",
    size: mp4Bytes.length,
    attachment: {
      type: "image",
      name: "demo.mp4",
      mimeType: "video/mp4",
      data: mp4Bytes.toString("base64"),
    },
  });

  const blobMp4 = await prepareComposerAttachment({
    source: { data: mp4Bytes.toString("base64"), name: "pasted.mp4", mimeType: "video/mp4" },
    processImage: realProcessImage,
    preserveNativeMedia: true,
  });
  expect(blobMp4).toMatchObject({
    status: "ready",
    kind: "video",
    name: "pasted.mp4",
    attachment: { mimeType: "video/mp4", data: mp4Bytes.toString("base64") },
  });

  expect(
    await prepareComposerAttachment({
      source: { path: corruptMp4Path },
      workspaceCwd: workspace,
      processImage: realProcessImage,
      preserveNativeMedia: true,
    }),
  ).toEqual({ status: "error", reason: "unreadable", name: "corrupt.mp4" });

  const hugeMp4 = Buffer.alloc(ATTACHMENT_VIDEO_MAX_BYTES + 16);
  mp4Bytes.copy(hugeMp4, 0);
  const hugeMp4Path = join(workspace, "huge.mp4");
  await writeFile(hugeMp4Path, hugeMp4);
  expect(
    await prepareComposerAttachment({
      source: { path: hugeMp4Path },
      workspaceCwd: workspace,
      processImage: realProcessImage,
      preserveNativeMedia: true,
    }),
  ).toEqual({ status: "error", reason: "too-large", name: "huge.mp4" });
});
