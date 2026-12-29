import type { ImageContent, ModelImageResizeOptions } from "@earendil-works/pi-ai";

/** Prepared once before admission; the image itself remains an independent content block. */
export interface ImageAttachment extends ImageContent {
  name?: string;
  note?: string;
}
export type ImageSource = { path: string } | { data: string; name: string };
export interface ImageProcessOptions extends ModelImageResizeOptions {
  /** Keep native animated GIF and MP4 payloads intact for providers that support them over ACP. */
  readonly preserveNativeMedia?: boolean;
}
export type ImageProcessor = (
  bytes: Uint8Array,
  name: string,
  options?: ImageProcessOptions,
) => Promise<ImageAttachment>;
export const DEFAULT_IMAGE_LIMITS = {
  maxWidth: 2000,
  maxHeight: 2000,
  maxBytes: 4.5 * 1024 * 1024,
};
export const NATIVE_MEDIA_MAX_RAW_BYTES = 20 * 1024 * 1024;
export const NATIVE_MEDIA_MAX_BASE64_BYTES = Math.ceil(NATIVE_MEDIA_MAX_RAW_BYTES / 3) * 4;

const NON_MP4_ISOBMFF_BRANDS = new Set([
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
  "qt  ",
  "M4A ",
  "M4B ",
  "M4P ",
]);

const MP4_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "M4V ",
  "M4VH",
  "M4VP",
  "avc1",
  "dash",
  "msdh",
  "msix",
  "mp71",
  "f4v ",
]);

function asciiFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
}

export function supportsNativeMedia(provider?: string): boolean {
  return provider === "antigravity";
}

export function isVideoMimeType(mimeType?: string): boolean {
  return mimeType === "video/mp4";
}

export function hasGifMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 14 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  );
}

/** Detect ISO BMFF MP4 container headers while excluding HEIC/AVIF images, QuickTime MOV, and M4A audio. */
export function hasMp4Magic(bytes: Uint8Array): boolean {
  if (
    bytes.length < 16 ||
    bytes[4] !== 0x66 ||
    bytes[5] !== 0x74 ||
    bytes[6] !== 0x79 ||
    bytes[7] !== 0x70
  ) {
    return false;
  }
  const boxSize = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  if (boxSize !== 1 && (boxSize < 16 || boxSize > 4096 || boxSize % 4 !== 0)) return false;
  const headerOffset = boxSize === 1 ? 16 : 8;
  if (bytes.length < headerOffset + 8) return false;
  const majorBrand = asciiFourCC(bytes, headerOffset);
  if (NON_MP4_ISOBMFF_BRANDS.has(majorBrand)) return false;
  if (MP4_BRANDS.has(majorBrand)) return true;
  const scanStart = headerOffset + 8;
  const scanEnd = Math.min(bytes.length, boxSize === 1 ? 128 : boxSize);
  for (let offset = scanStart; offset + 4 <= scanEnd; offset += 4) {
    if (MP4_BRANDS.has(asciiFourCC(bytes, offset))) return true;
  }
  return false;
}
