import { memo } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import type { BotMessage, BotSnapshot } from "../bot/contracts.ts";
import {
  buildAssistantReplyView,
  sameAssistantReplyView,
  type AssistantReplyView,
  type ToolIndex,
} from "../conversation.ts";
import { FadeSlideIn } from "../motion.tsx";
import { radii } from "../theme.ts";
import { useI18n } from "../i18n/index.ts";
import { colors } from "../ui.tsx";
import { ThrottledMarkdown } from "./markdown.tsx";
import { ReplyArea } from "./reply-area.tsx";
import { ToolCard } from "./tool-card.tsx";

export { ToolCard } from "./tool-card.tsx";

const UserMessageView = memo(function UserMessageView({ message }: { message: BotMessage }) {
  const { m } = useI18n();
  const parts =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;

  const images = parts.filter(
    (part): part is { type: "image"; data: string; mimeType: string } =>
      part.type === "image" &&
      Boolean(part.data) &&
      typeof part.mimeType === "string" &&
      part.mimeType.length > 0 &&
      !part.mimeType.startsWith("video/"),
  );
  const texts = parts.filter((part) => part.type === "text" && part.text);
  const others = parts.filter(
    (part) =>
      part.type !== "text" &&
      !(
        part.type === "image" &&
        part.data &&
        typeof part.mimeType === "string" &&
        part.mimeType.length > 0 &&
        !part.mimeType.startsWith("video/")
      ),
  );

  return (
    <FadeSlideIn offset={5} duration={160} style={styles.userContainer}>
      {images.length > 0 && (
        <View style={styles.userImages}>
          {images.map((part, index) => (
            <Image
              key={index}
              accessibilityLabel={m.message.userImageAlt}
              source={{ uri: `data:${part.mimeType};base64,${part.data}` }}
              resizeMode="cover"
              style={styles.userImage}
            />
          ))}
        </View>
      )}
      {(texts.length > 0 || others.length > 0) && (
        <View style={styles.userBubble}>
          {texts.map((part, index) => (
            <Text key={`t-${index}`} selectable style={styles.userText}>
              {part.text}
            </Text>
          ))}
          {others.map((part, index) => (
            <Text key={`o-${index}`} style={styles.fallbackContent}>
              {m.message.fallbackContent(
                part.type === "image" && part.mimeType?.startsWith("video/") ? "video" : part.type,
              )}
            </Text>
          ))}
        </View>
      )}
    </FadeSlideIn>
  );
});

const AssistantReplyContent = memo(
  function AssistantReplyContent({ view }: { view: AssistantReplyView }) {
    const { m } = useI18n();

    if (
      view.steps.length === 0 &&
      !view.answer &&
      view.errors.length === 0 &&
      view.images.length === 0
    ) {
      return null;
    }

    return (
      <View style={styles.assistantTurn}>
        <ReplyArea view={view} />
        {view.images.length > 0 && (
          <View style={styles.assistantImages}>
            {view.images.map((image, index) => (
              <Image
                key={index}
                accessibilityLabel={m.message.assistantImageAlt}
                source={{ uri: `data:${image.mimeType};base64,${image.data}` }}
                resizeMode="contain"
                style={styles.assistantImage}
              />
            ))}
          </View>
        )}
        {view.answer !== null && (
          <View style={styles.answerBody}>
            <ThrottledMarkdown content={view.answer} streaming={view.streaming} />
          </View>
        )}
        {view.errors.map((err, index) => (
          <View key={index} style={styles.errorBox}>
            <Text selectable style={styles.errorText}>
              {err}
            </Text>
          </View>
        ))}
      </View>
    );
  },
  (prev, next) => sameAssistantReplyView(prev.view, next.view),
);

interface MessageViewProps {
  message?: BotMessage;
  messages?: readonly BotMessage[];
  snapshot: BotSnapshot;
  tools: ToolIndex;
}

function sameMessageList(a: MessageViewProps, b: MessageViewProps): boolean {
  const listA = a.messages && a.messages.length > 0 ? a.messages : a.message ? [a.message] : [];
  const listB = b.messages && b.messages.length > 0 ? b.messages : b.message ? [b.message] : [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i++) {
    if (listA[i] !== listB[i]) return false;
  }
  return true;
}

export const MessageView = memo(
  function MessageView({ message, messages, snapshot, tools }: MessageViewProps) {
    const list = messages && messages.length > 0 ? messages : message ? [message] : [];
    if (list.length === 0) return null;

    const first = list[0]!;
    if (first.role === "user") {
      return <UserMessageView message={first} />;
    }
    if (first.role === "toolResult") {
      return null;
    }

    const view = buildAssistantReplyView(list, snapshot, tools);
    return <AssistantReplyContent view={view} />;
  },
  (prev, next) => {
    if (!sameMessageList(prev, next)) return false;
    const first = prev.messages && prev.messages.length > 0 ? prev.messages[0] : prev.message;
    if (!first || first.role === "user" || first.role === "toolResult") return true;
    return prev.snapshot === next.snapshot && prev.tools === next.tools;
  },
);

const styles = StyleSheet.create({
  userContainer: {
    alignItems: "flex-end",
    marginBottom: 16,
    gap: 8,
  },
  userImages: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    maxWidth: "85%",
  },
  userImage: {
    width: 210,
    height: 150,
    borderRadius: 14,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  userBubble: {
    maxWidth: "84%",
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderBottomRightRadius: 6,
    paddingHorizontal: 13,
    paddingVertical: 9,
    gap: 6,
  },
  userText: {
    fontSize: 15,
    lineHeight: 21.5,
    color: colors.ink,
  },
  assistantTurn: {
    marginBottom: 18,
    paddingVertical: 2,
  },
  assistantImages: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  assistantImage: {
    width: 220,
    height: 160,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  answerBody: {
    marginTop: 2,
  },
  fallbackContent: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.tertiary,
  },
  errorBox: {
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: colors.dangerSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.dangerBorder,
  },
  errorText: {
    color: colors.danger,
    fontSize: 12.5,
    lineHeight: 18,
  },
});

export type { ToolCard as ToolCardComponent };
