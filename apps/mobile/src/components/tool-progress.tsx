import { memo, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Check, ChevronDown, ChevronUp } from "lucide-react-native";
import {
  buildAssistantReplyView,
  toolStateLabel,
  type ConversationTurn,
  type ToolIndex,
} from "../conversation.ts";
import type { BotSnapshot } from "../bot/contracts.ts";
import { useI18n } from "../i18n/index.ts";
import { colors } from "../theme.ts";

export const ToolProgress = memo(function ToolProgress({
  turns,
  snapshot,
  tools,
}: {
  turns: ConversationTurn[];
  snapshot: BotSnapshot;
  tools: ToolIndex;
}) {
  const { m } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const steps = useMemo(() => {
    const items = [];
    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i]!;
      if (turn.role === "user") break;
      if (turn.role === "assistant") items.unshift(...turn.messages);
    }
    return buildAssistantReplyView(items, snapshot, tools).steps.filter(
      (step) => step.type === "tool",
    );
  }, [turns, snapshot, tools]);
  if (!steps.length) return null;
  const done = steps.filter((step) => !!step.result || step.status === "settled").length;
  const allDone = done === steps.length;
  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        hitSlop={4}
        onPress={() => setExpanded(!expanded)}
        style={({ pressed }) => [styles.headerRow, pressed && styles.pressed]}
      >
        <View style={[styles.indicator, allDone && styles.indicatorDone]}>
          {allDone ? (
            <Check size={10} strokeWidth={2.5} color={colors.success} />
          ) : (
            <View style={styles.indicatorDot} />
          )}
        </View>
        <Text style={styles.countPill}>
          {done}/{steps.length}
        </Text>
        <Text style={styles.title}>{m.navigation.steps}</Text>
        {expanded ? (
          <ChevronDown size={14} strokeWidth={2} color={colors.muted} />
        ) : (
          <ChevronUp size={14} strokeWidth={2} color={colors.muted} />
        )}
      </Pressable>
      {expanded && (
        <ScrollView style={styles.details} contentContainerStyle={styles.detailsContent}>
          {steps.map((step) => {
            const failed = Boolean(step.result?.isError);
            const settled = Boolean(step.result) || step.status === "settled";
            const running = step.status === "running";
            const dotColor = failed
              ? colors.danger
              : settled
                ? colors.success
                : running
                  ? colors.warning
                  : colors.muted;
            return (
              <View key={step.key} style={styles.stepRow}>
                <View style={[styles.stepDot, { backgroundColor: dotColor }]} />
                <Text style={styles.stepName} numberOfLines={1}>
                  {step.description || step.part.name}
                </Text>
                <Text
                  style={[
                    styles.stepStatus,
                    failed && styles.stepStatusDanger,
                    !failed && settled && styles.stepStatusDone,
                  ]}
                >
                  {toolStateLabel(step.status, step.result)}
                </Text>
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderHairline,
    marginBottom: 6,
    paddingBottom: 4,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 32,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  pressed: { opacity: 0.72 },
  indicator: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  indicatorDone: {
    backgroundColor: colors.successSoft,
    borderColor: colors.success,
  },
  indicatorDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.warning,
  },
  countPill: {
    fontSize: 11.5,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    color: colors.ink,
    backgroundColor: colors.surfaceGrouped,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
    overflow: "hidden",
  },
  title: {
    flex: 1,
    color: colors.secondary,
    fontSize: 12.5,
    fontWeight: "500",
  },
  details: {
    maxHeight: 164,
    marginTop: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderHairline,
  },
  detailsContent: {
    paddingTop: 4,
    paddingBottom: 2,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 28,
    paddingHorizontal: 10,
  },
  stepDot: {
    width: 5.5,
    height: 5.5,
    borderRadius: 3,
  },
  stepName: {
    flex: 1,
    color: colors.inkSoft,
    fontSize: 12.5,
    fontWeight: "500",
  },
  stepStatus: {
    color: colors.muted,
    fontSize: 11.5,
    fontWeight: "500",
  },
  stepStatusDone: {
    color: colors.success,
  },
  stepStatusDanger: {
    color: colors.danger,
  },
});
