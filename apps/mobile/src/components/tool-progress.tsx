import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ChevronDown, ChevronUp, Circle } from "lucide-react-native";
import {
  buildAssistantReplyView,
  toolStateLabel,
  type ConversationTurn,
  type ToolIndex,
} from "../conversation.ts";
import type { BotSnapshot } from "../bot/contracts.ts";
import { useI18n } from "../i18n/index.ts";
import { colors } from "../theme.ts";

export function ToolProgress({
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
  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={styles.row}
      >
        <Circle size={15} strokeWidth={3} color={colors.secondary} />
        <Text style={styles.name}>
          {done}/{steps.length} {m.navigation.steps}
        </Text>
        {expanded ? (
          <ChevronDown size={16} color={colors.muted} />
        ) : (
          <ChevronUp size={16} color={colors.muted} />
        )}
      </Pressable>
      {expanded && (
        <ScrollView style={styles.details}>
          {steps.map((step) => (
            <View key={step.key} style={styles.row}>
              <Text style={styles.name} numberOfLines={1}>
                {step.description || step.part.name}
              </Text>
              <Text style={styles.status}>{toolStateLabel(step.status, step.result)}</Text>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  wrap: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    marginBottom: 6,
    paddingBottom: 4,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 10 },
  name: { color: colors.secondary, flex: 1, fontSize: 14, fontWeight: "500" },
  status: { color: colors.muted, fontSize: 13 },
  details: { maxHeight: 170 },
});
