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
  if (!base) return `image-${index + 1}.${ext}`;
  if (/\.(png|jpe?g|webp|gif|svg|bmp|avif)$/i.test(base)) return base;
  return `${base}.${ext}`;
}

/** Decodes a base64 `data:` URL into a Blob without invoking network fetch. */
export function dataUrlToBlob(src: string, fallbackMimeType?: string): Blob | null {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(src);
  if (!match) return null;
  const mimeType = match[1]?.trim() || fallbackMimeType || "image/png";
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? "";
  try {
    if (!isBase64) {
      return new Blob([decodeURIComponent(payload)], { type: mimeType });
    }
    const binary = atob(payload);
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

/** Triggers a browser download for the displayed image and cleans up temporary object URLs. */
export function downloadLightboxImage(item: LightboxImageItem, index: number): boolean {
  if (typeof document === "undefined") return false;
  const blob = dataUrlToBlob(item.src, item.mimeType);
  const filename = buildImageDownloadName(
    item.title ?? item.alt,
    blob?.type ?? item.mimeType,
    index,
  );
  const link = document.createElement("a");
  let objectUrl: string | undefined;
  if (blob && typeof URL.createObjectURL === "function") {
    objectUrl = URL.createObjectURL(blob);
    link.href = objectUrl;
  } else {
    link.href = item.src;
  }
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
