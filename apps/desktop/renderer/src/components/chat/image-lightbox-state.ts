export interface LightboxImageItem {
  readonly src: string;
  readonly alt: string;
  readonly title?: string;
  readonly mimeType?: string;
}

export const LIGHTBOX_ZOOM_STEPS = [1, 1.5, 2, 3, 4] as const;

/** Wraps image gallery navigation across `[0, count - 1]`. */
export function stepLightboxIndex(index: number, count: number, delta: -1 | 1): number {
  if (count <= 0) return 0;
  const safeIndex = Math.max(0, Math.min(count - 1, Math.trunc(index)));
  return (safeIndex + delta + count) % count;
}

/** Steps zoom through discrete readable percentages, clamped to `[1, 4]`. */
export function stepLightboxZoom(current: number, delta: -1 | 1): number {
  if (!Number.isFinite(current)) return 1;
  if (delta > 0) {
    for (const step of LIGHTBOX_ZOOM_STEPS) {
      if (step > current + 0.01) return step;
    }
    return LIGHTBOX_ZOOM_STEPS[LIGHTBOX_ZOOM_STEPS.length - 1];
  }
  for (let i = LIGHTBOX_ZOOM_STEPS.length - 1; i >= 0; i--) {
    const step = LIGHTBOX_ZOOM_STEPS[i]!;
    if (step < current - 0.01) return step;
  }
  return LIGHTBOX_ZOOM_STEPS[0];
}

export function formatZoomPercent(zoom: number): string {
  const safe = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return `${Math.round(safe * 100)}%`;
}

export function extensionForImageMime(mimeType?: string): string {
  const normalized = mimeType?.split(";")[0]?.trim().toLowerCase();
  switch (normalized) {
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/svg+xml":
      return "svg";
    case "image/bmp":
      return "bmp";
    case "image/avif":
      return "avif";
    default:
      return "png";
  }
}

const WINDOWS_RESERVED_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp|gif|svg|bmp|avif)$/i;

/** Builds a filesystem-safe download filename preserving a matching image extension. */
export function buildImageDownloadName(
  title: string | undefined,
  mimeType: string | undefined,
  index: number,
): string {
  const ext = extensionForImageMime(mimeType);
  const withoutControls = Array.from((title ?? "").trim())
    .map((ch) => (ch.charCodeAt(0) < 32 ? "-" : ch))
    .join("");
  const base = withoutControls
    .replace(/^.*[/\\]/, "")
    .replace(/[<>:"/\\|?*]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "");
  const extMatch = IMAGE_EXTENSION_RE.exec(base);
  const rawStem = extMatch ? base.slice(0, -extMatch[0].length) : base;
  const cleanedStem = rawStem.replace(/^\.+|\.+$/g, "");
  if (!cleanedStem || /^-+$/.test(cleanedStem)) return `image-${index + 1}.${ext}`;
  const safeStem = WINDOWS_RESERVED_BASENAME.test(cleanedStem)
    ? `image-${cleanedStem}`
    : cleanedStem;
  return `${safeStem}${extMatch ? extMatch[0] : `.${ext}`}`;
}

/** Decodes an RFC 2397 `data:` URL (including optional MIME parameters) into a Blob without network fetch. */
export function dataUrlToBlob(src: string, fallbackMimeType?: string): Blob | null {
  const match = /^data:([^,]*),(.*)$/s.exec(src);
  if (!match) return null;
  const metaParts = (match[1] ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  const isBase64 =
    metaParts.length > 0 && metaParts[metaParts.length - 1]!.toLowerCase() === "base64";
  if (isBase64) metaParts.pop();
  const firstToken = metaParts[0];
  const mimeType =
    firstToken && firstToken.includes("/") && !firstToken.includes("=")
      ? firstToken.toLowerCase()
      : fallbackMimeType || "image/png";
  const payload = match[2] ?? "";
  try {
    if (!isBase64) {
      return new Blob([decodeURIComponent(payload)], { type: mimeType });
    }
    const binary = atob(payload.replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  } catch {
    return null;
  }
}

async function convertBlobToPng(blob: Blob): Promise<Blob | null> {
  if (blob.type === "image/png") return blob;
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return null;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Image decode failed"));
      element.src = objectUrl;
    });
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) return null;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0, width, height);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Copies the displayed image to the system clipboard, normalizing non-PNG inputs when supported. */
export async function copyImageToClipboard(item: LightboxImageItem): Promise<boolean> {
  const clipboard = navigator.clipboard;
  if (!clipboard || typeof clipboard.write !== "function" || typeof ClipboardItem !== "function") {
    return false;
  }
  const blob = dataUrlToBlob(item.src, item.mimeType);
  if (!blob) return false;
  const targetBlob = blob.type === "image/png" ? blob : ((await convertBlobToPng(blob)) ?? blob);
  try {
    await clipboard.write([new ClipboardItem({ [targetBlob.type || "image/png"]: targetBlob })]);
    return true;
  } catch {
    return false;
  }
}

function isSafeDownloadUrl(src: string): boolean {
  try {
    const parsed = new URL(src);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "blob:"
    );
  } catch {
    return false;
  }
}

/** Triggers a browser download for the displayed image and cleans up temporary object URLs. */
export function downloadLightboxImage(item: LightboxImageItem, index: number): boolean {
  if (typeof document === "undefined") return false;
  const blob = dataUrlToBlob(item.src, item.mimeType);
  const filename = buildImageDownloadName(
    item.title ?? item.alt,
    blob?.type ?? item.mimeType,
    index,
  );
  let objectUrl: string | undefined;
  let href: string;
  if (blob && typeof URL.createObjectURL === "function") {
    objectUrl = URL.createObjectURL(blob);
    href = objectUrl;
  } else if (isSafeDownloadUrl(item.src)) {
    href = item.src;
  } else {
    return false;
  }
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.rel = "noopener";
  document.body.append(link);
  try {
    link.click();
    return true;
  } finally {
    link.remove();
    if (objectUrl && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
