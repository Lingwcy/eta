import { expect, test } from "vite-plus/test";
import { t } from "@/i18n";
import {
  MAX_NOTIFICATION_BODY_LENGTH,
  MAX_NOTIFICATION_TITLE_LENGTH,
} from "../../../src/shared/notifications.ts";
import { formatThreadNotification, summarizeNotificationMarkdown } from "./thread-notifications";

test("summarizes markdown replies into a single concise plain-text preview", () => {
  const markdown = [
    "## Summary",
    "",
    "```ts",
    "const hidden = 42;",
    "```",
    "",
    "- Fixed **notifications** in [handlers.ts](file:///handlers.ts) using `Notification`.",
    "- Verified _all_ tests.",
  ].join("\n");

  expect(summarizeNotificationMarkdown(markdown)).toBe(
    "Summary Fixed notifications in handlers.ts using Notification. Verified all tests.",
  );

  // Falls back to the first non-empty code line when the reply contains only a fenced block.
  expect(summarizeNotificationMarkdown("```sh\n\nvp test run\n```")).toBe("vp test run");
  expect(summarizeNotificationMarkdown("   \n---\n  ")).toBeUndefined();

  // Clips long previews cleanly with an ellipsis.
  const clipped = summarizeNotificationMarkdown("word ".repeat(60), 40);
  expect(clipped).toBeDefined();
  expect(clipped!.length).toBeLessThanOrEqual(40);
  expect(clipped!.endsWith("…")).toBe(true);
});

test("formats completed, failed, approval, and question events with bounded lengths and fallbacks", () => {
  const completed = formatThreadNotification(
    {
      kind: "completed",
      threadId: "thread-1",
      operationId: "op-9",
      replyText: "**Done**: updated `settings.ts`.",
    },
    "Desktop notifications",
  );
  expect(completed).toEqual({
    eventKey: "run:thread-1:op-9:completed",
    threadId: "thread-1",
    kind: "completed",
    title: "Desktop notifications",
    body: "Done: updated settings.ts.",
  });

  const completedFallback = formatThreadNotification({
    kind: "completed",
    threadId: "thread-1",
    operationId: "op-10",
  });
  expect(completedFallback.title).toBe(t("native:notification.defaultTitle"));
  expect(completedFallback.body).toBe(t("native:notification.completedBody"));

  const failed = formatThreadNotification(
    {
      kind: "failed",
      threadId: "thread-2",
      operationId: "op-3",
      errorMessage: "Provider rate limit exceeded",
    },
    "Build fix",
  );
  expect(failed.eventKey).toBe("run:thread-2:op-3:failed");
  expect(failed.title).toBe(t("native:notification.failedTitle", { title: "Build fix" }));
  expect(failed.body).toBe("Provider rate limit exceeded");

  const approval = formatThreadNotification(
    {
      kind: "approval",
      threadId: "thread-3",
      requestId: "req-7",
      summary: "Run git push origin main",
    },
    "Release",
  );
  expect(approval.eventKey).toBe("approval:thread-3:req-7");
  expect(approval.title).toBe(t("native:notification.approvalTitle", { title: "Release" }));
  expect(approval.body).toBe("Run git push origin main");

  const question = formatThreadNotification(
    {
      kind: "question",
      threadId: "thread-4",
      requestId: "q-2",
    },
    "Refactor",
  );
  expect(question.eventKey).toBe("question:thread-4:q-2");
  expect(question.title).toBe(t("native:notification.questionTitle", { title: "Refactor" }));
  expect(question.body).toBe(t("native:notification.questionBody"));

  // Overly long titles and bodies stay within IPC schema limits.
  const long = formatThreadNotification(
    {
      kind: "failed",
      threadId: "thread-5",
      operationId: "op-1",
      errorMessage: "x".repeat(800),
    },
    "T".repeat(400),
  );
  expect(long.title.length).toBeLessThanOrEqual(MAX_NOTIFICATION_TITLE_LENGTH);
  expect(long.body.length).toBeLessThanOrEqual(MAX_NOTIFICATION_BODY_LENGTH);

  // Truncating emoji/supplementary Unicode never leaves a lone high surrogate.
  const emojiPreview = summarizeNotificationMarkdown(`a${"🚀".repeat(20)}`, 4);
  expect(emojiPreview).toBe("a🚀…");
  expect(emojiPreview!.isWellFormed()).toBe(true);

  const emojiPayload = formatThreadNotification(
    {
      kind: "completed",
      threadId: "t-emoji",
      operationId: `op-${"🚀".repeat(300)}`,
      replyText: `x${"🚀".repeat(100)}`,
    },
    `T${"🚀".repeat(100)}`,
  );
  expect(emojiPayload.title.isWellFormed()).toBe(true);
  expect(emojiPayload.body.isWellFormed()).toBe(true);
  expect(emojiPayload.eventKey.isWellFormed()).toBe(true);
});
