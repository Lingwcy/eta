import type { Message, UserMessage } from "@earendil-works/pi-ai";
import {
  DEFAULT_IMAGE_LIMITS,
  NATIVE_MEDIA_MAX_BASE64_BYTES,
  isVideoMimeType,
  type ImageAttachment,
} from "./types.ts";

export interface ImageInputOptions {
  readonly allowVideo?: boolean;
  readonly allowNativeMedia?: boolean;
}

export function imageInput(
  prompt: string,
  images: readonly ImageAttachment[] = [],
  maxBytes = DEFAULT_IMAGE_LIMITS.maxBytes,
  options?: ImageInputOptions,
): UserMessage["content"] {
  if (!prompt.trim() && !images.length) throw new Error("消息不能为空");
  for (const image of images) {
    const isVideo = isVideoMimeType(image.mimeType);
    const allowedMime = isVideo
      ? Boolean(options?.allowVideo)
      : /^image\/(png|jpeg|gif|webp)$/.test(image.mimeType);
    const isNativeMedia =
      Boolean(options?.allowNativeMedia) && (image.mimeType === "image/gif" || isVideo);
    const tooLarge = isNativeMedia
      ? image.data.length > Math.max(maxBytes, NATIVE_MEDIA_MAX_BASE64_BYTES)
      : image.data.length >= maxBytes;
    if (
      !allowedMime ||
      !image.data ||
      tooLarge ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image.data)
    )
      throw new Error("图片数据无效或过大");
  }
  if (!images.length) return prompt;
  return [
    ...(prompt.trim() ? [{ type: "text" as const, text: prompt.trim() }] : []),
    ...images.flatMap(({ data, mimeType, note }) => [
      { type: "image" as const, data, mimeType },
      ...(note ? [{ type: "text" as const, text: note }] : []),
    ]),
  ];
}

/** Request-only substitution leaves stored images available after settings/model changes. */
export function omitImages(messages: readonly Message[]): readonly Message[] {
  return messages.map((message) => {
    if (message.role === "assistant" || typeof message.content === "string") return message;
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === "image"
          ? {
              type: "text" as const,
              text: isVideoMimeType(part.mimeType)
                ? "Video reading is disabled."
                : "Image reading is disabled.",
            }
          : part,
      ),
    };
  });
}

/** Request-only substitution for providers that do not accept native video or oversized native GIF blocks. */
export function omitUnsupportedMedia(
  messages: readonly Message[],
  maxImageBytes = DEFAULT_IMAGE_LIMITS.maxBytes,
): readonly Message[] {
  const isUnsupported = (part: { type: string; mimeType?: string; data?: string }) =>
    part.type === "image" &&
    (isVideoMimeType(part.mimeType) ||
      (part.mimeType === "image/gif" && (part.data?.length ?? 0) >= maxImageBytes));
  return messages.map((message) => {
    if (
      message.role === "assistant" ||
      message.role === "system" ||
      typeof message.content === "string"
    )
      return message;
    if (!message.content.some(isUnsupported)) {
      return message;
    }
    return {
      ...message,
      content: message.content.map((part) => {
        if (!isUnsupported(part)) return part;
        return {
          type: "text" as const,
          text:
            part.type === "image" && isVideoMimeType(part.mimeType)
              ? "(video omitted: model does not support video)"
              : "(animated GIF omitted: exceeds model image size limit)",
        };
      }),
    };
  });
}
