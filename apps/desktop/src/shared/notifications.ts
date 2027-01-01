import { Schema } from "effect";

export const desktopNotificationKinds = ["completed", "failed", "approval", "question"] as const;
export const DesktopNotificationKindSchema = Schema.Literals(desktopNotificationKinds);
export type DesktopNotificationKind = typeof DesktopNotificationKindSchema.Type;

export const MAX_NOTIFICATION_EVENT_KEY_LENGTH = 512;
export const MAX_NOTIFICATION_THREAD_ID_LENGTH = 256;
export const MAX_NOTIFICATION_TITLE_LENGTH = 200;
export const MAX_NOTIFICATION_BODY_LENGTH = 500;

export const DesktopNotificationRequestSchema = Schema.Struct({
  eventKey: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_NOTIFICATION_EVENT_KEY_LENGTH)),
  threadId: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_NOTIFICATION_THREAD_ID_LENGTH)),
  kind: DesktopNotificationKindSchema,
  title: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_NOTIFICATION_TITLE_LENGTH)),
  body: Schema.String.check(Schema.isMaxLength(MAX_NOTIFICATION_BODY_LENGTH)),
});

export type DesktopNotificationRequest = typeof DesktopNotificationRequestSchema.Type;

export type DesktopNotificationResult =
  | { readonly delivered: true }
  | {
      readonly delivered: false;
      readonly reason: "disabled" | "unsupported" | "duplicate" | "focused" | "disposed";
    };
