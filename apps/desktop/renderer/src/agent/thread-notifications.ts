import { t } from "@/i18n";
import {
  MAX_NOTIFICATION_BODY_LENGTH,
  MAX_NOTIFICATION_EVENT_KEY_LENGTH,
  MAX_NOTIFICATION_TITLE_LENGTH,
  type DesktopNotificationRequest,
} from "../../../src/shared/notifications.ts";
import type { ThreadActivityEvent } from "./thread-activity";

const DEFAULT_PREVIEW_LENGTH = 140;

function sliceCodeUnitsSafe(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let end = Math.max(0, maxUnits);
  if (end > 0) {
    const lastCode = value.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) end--;
  }
  return value.slice(0, end);
}

function clip(value: string, maxLen: number): string {
  const collapsed = value.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  if (maxLen <= 1) return "…";
  return `${sliceCodeUnitsSafe(collapsed, maxLen - 1).trimEnd()}…`;
}

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/__([^_]+)__/gu, "$1")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/gu, "$1$2")
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/gu, "$1$2")
    .replace(/~~([^~]+)~~/gu, "$1")
    .trim();
}

/** Extracts a single concise plain-text line from a Markdown reply for native notifications. */
export function summarizeNotificationMarkdown(
  raw: string,
  maxLen = DEFAULT_PREVIEW_LENGTH,
): string | undefined {
  if (!raw.trim()) return undefined;
  const lines = raw.replace(/\r\n?/gu, "\n").split("\n");
  let inFence = false;
  const prose: string[] = [];
  let firstCodeLine: string | undefined;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(?:```|~~~)/u.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      if (!firstCodeLine && trimmed) firstCodeLine = trimmed;
      continue;
    }
    if (!trimmed || /^[-*_]{3,}$/u.test(trimmed)) continue;
    const cleaned = stripInlineMarkdown(
      trimmed
        .replace(/^#{1,6}\s+/u, "")
        .replace(/^>\s*/u, "")
        .replace(/^(?:[-*+]|\d+\.)\s+/u, ""),
    );
    if (!cleaned) continue;
    prose.push(cleaned);
    if (prose.join(" ").length >= maxLen) break;
  }

  const candidate = prose.length > 0 ? prose.join(" ") : firstCodeLine;
  if (!candidate) return undefined;
  return clip(candidate, maxLen);
}

function summarizePlain(
  raw: string | undefined,
  maxLen = DEFAULT_PREVIEW_LENGTH,
): string | undefined {
  if (!raw) return undefined;
  const firstLine = raw.replace(/\r\n?/gu, "\n").trim();
  if (!firstLine) return undefined;
  return clip(firstLine, maxLen);
}

function normalizeEventKey(raw: string): string {
  return sliceCodeUnitsSafe(raw, MAX_NOTIFICATION_EVENT_KEY_LENGTH);
}

/** Formats a watched thread lifecycle event into a validated desktop notification payload. */
export function formatThreadNotification(
  event: ThreadActivityEvent,
  rawThreadTitle?: string,
): DesktopNotificationRequest {
  const safeTitle = clip(
    rawThreadTitle?.trim() || t("native:notification.defaultTitle"),
    Math.min(120, MAX_NOTIFICATION_TITLE_LENGTH),
  );
  const bodyLimit = Math.min(DEFAULT_PREVIEW_LENGTH, MAX_NOTIFICATION_BODY_LENGTH);

  switch (event.kind) {
    case "completed": {
      const preview = event.replyText
        ? summarizeNotificationMarkdown(event.replyText, bodyLimit)
        : undefined;
      return {
        eventKey: normalizeEventKey(`run:${event.threadId}:${event.operationId}:completed`),
        threadId: event.threadId,
        kind: "completed",
        title: clip(safeTitle, MAX_NOTIFICATION_TITLE_LENGTH),
        body: clip(preview ?? t("native:notification.completedBody"), MAX_NOTIFICATION_BODY_LENGTH),
      };
    }
    case "failed": {
      const detail = summarizePlain(event.errorMessage, bodyLimit);
      return {
        eventKey: normalizeEventKey(`run:${event.threadId}:${event.operationId}:failed`),
        threadId: event.threadId,
        kind: "failed",
        title: clip(
          t("native:notification.failedTitle", { title: safeTitle }),
          MAX_NOTIFICATION_TITLE_LENGTH,
        ),
        body: clip(detail ?? t("native:notification.failedBody"), MAX_NOTIFICATION_BODY_LENGTH),
      };
    }
    case "approval": {
      const detail = summarizePlain(event.summary, bodyLimit);
      return {
        eventKey: normalizeEventKey(`approval:${event.threadId}:${event.requestId}`),
        threadId: event.threadId,
        kind: "approval",
        title: clip(
          t("native:notification.approvalTitle", { title: safeTitle }),
          MAX_NOTIFICATION_TITLE_LENGTH,
        ),
        body: clip(detail ?? t("native:notification.approvalBody"), MAX_NOTIFICATION_BODY_LENGTH),
      };
    }
    case "question": {
      const detail = summarizePlain(event.summary, bodyLimit);
      return {
        eventKey: normalizeEventKey(`question:${event.threadId}:${event.requestId}`),
        threadId: event.threadId,
        kind: "question",
        title: clip(
          t("native:notification.questionTitle", { title: safeTitle }),
          MAX_NOTIFICATION_TITLE_LENGTH,
        ),
        body: clip(detail ?? t("native:notification.questionBody"), MAX_NOTIFICATION_BODY_LENGTH),
      };
    }
  }
}
