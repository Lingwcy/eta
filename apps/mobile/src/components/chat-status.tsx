import { Pressable, StyleSheet, Text, View } from "react-native";
import { AlertTriangle, CloudOff, RefreshCw, SlidersHorizontal } from "lucide-react-native";
import type { ReactNode } from "react";
import type { BotSnapshot } from "../bot/contracts.ts";
import { useI18n } from "../i18n/index.ts";
import { colors } from "../ui.tsx";

const mutedOnCanvas = colors.muted;
const errorTextColor = colors.danger;

export type TaskTone = "running" | "warning" | "danger" | "done" | "idle";

/** One tone per task state so the status line reads at a glance. */
export function taskTone(snapshot?: BotSnapshot): TaskTone {
  if (!snapshot) return "idle";
  if (snapshot.blockedReason || snapshot.faulted) return "danger";
  if (snapshot.recoveryRequired) return "warning";
  const operation = snapshot.operation;
  if (operation) {
    if (operation.status === "aborting") return "warning";
    if (
      operation.waitingForApproval ||
      operation.waitingForSubagents ||
      operation.retry ||
      operation.deferred
    )
      return "warning";
    return "running";
  }
  if (snapshot.compacting) return "warning";
  if (snapshot.lastResult?.status === "failed") return "danger";
  if (snapshot.lastResult?.status === "aborted") return "warning";
  if (snapshot.lastResult?.status === "completed") return "done";
  return "idle";
}

const toneColors: Record<TaskTone, string> = {
  running: colors.ink ?? colors.text,
  warning: colors.warning,
  danger: colors.danger,
  done: colors.success,
  idle: colors.muted,
};

/** Compact single-line task state shown under the transcript. */
export function TaskStatus({ label, tone }: { label: string; tone: TaskTone }) {
  return (
    <View role="status" style={styles.task}>
      <View style={[styles.taskDot, { backgroundColor: toneColors[tone] }]} />
      <Text numberOfLines={1} style={styles.taskText}>
        {label}
      </Text>
    </View>
  );
}

/** First paint for an empty conversation; matches the Desktop welcome instead of bare text. */
export function ChatEmptyState({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyHint}>{hint}</Text>
      {children}
    </View>
  );
}

/** Compact connection strip; replaces the link-heavy card when the Bot is unreachable. */
export function ConnectionBanner({
  reconnecting,
  message,
  url,
  busy,
  onReconnect,
  onSettings,
}: {
  reconnecting: boolean;
  message?: string;
  url?: string;
  busy: boolean;
  onReconnect: () => void;
  onSettings: () => void;
}) {
  const { m } = useI18n();
  return (
    <View role="alert" style={styles.banner}>
      <View style={styles.warnBadge}>
        <AlertTriangle size={13} strokeWidth={2} color={toneColors.warning} />
      </View>
      <View style={styles.bannerText}>
        <Text numberOfLines={1} style={styles.bannerTitle}>
          {reconnecting ? m.status.reconnectingBot : m.status.botUnavailable}
        </Text>
        <Text numberOfLines={1} style={styles.bannerDetail}>
          {message || url || m.status.checkNetworkFallback}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={m.status.reconnectLabel}
        hitSlop={6}
        disabled={busy}
        onPress={onReconnect}
        style={({ pressed }) => [
          styles.bannerAction,
          pressed && styles.pressed,
          busy && styles.disabled,
        ]}
      >
        <Text style={styles.bannerActionText}>{m.status.reconnectAction}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={m.status.openSettingsLabel}
        hitSlop={6}
        onPress={onSettings}
        style={({ pressed }) => [styles.bannerGhost, pressed && styles.pressed]}
      >
        <SlidersHorizontal size={13} strokeWidth={1.9} color={colors.secondary} />
      </Pressable>
    </View>
  );
}

/** Single line error strip for a connected Bot that reported a failure. */
export function ErrorStrip({ message }: { message: string }) {
  return (
    <View role="alert" style={styles.error}>
      <View style={styles.errorBadge}>
        <AlertTriangle size={13} strokeWidth={2} color={colors.danger} />
      </View>
      <Text numberOfLines={2} style={styles.errorText}>
        {message}
      </Text>
    </View>
  );
}

/** Unconfirmed send: keep the pending prompt and retry next to one compact row. */
export function PendingNotice({
  sending,
  prompt,
  imageCount = 0,
  busy,
  connected,
  onRetry,
}: {
  sending: boolean;
  prompt: string;
  imageCount?: number;
  busy: boolean;
  connected: boolean;
  onRetry: () => void;
}) {
  const { m } = useI18n();
  return (
    <View style={styles.pending}>
      <View style={styles.neutralBadge}>
        <CloudOff size={13} strokeWidth={1.9} color={colors.secondary} />
      </View>
      <View style={styles.pendingText}>
        <Text numberOfLines={1} style={styles.pendingTitle}>
          {sending ? m.status.submittingPending : m.status.unconfirmedPending}
        </Text>
        <Text numberOfLines={1} style={styles.pendingDetail}>
          {[prompt, imageCount ? m.status.imageCount(imageCount) : ""].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {!sending && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={m.status.retryLabel}
          hitSlop={6}
          disabled={!connected || busy}
          onPress={onRetry}
          style={({ pressed }) => [
            styles.pendingAction,
            pressed && styles.pressed,
            (!connected || busy) && styles.disabled,
          ]}
        >
          <RefreshCw size={12} strokeWidth={2} color={colors.ink} />
          <Text style={styles.pendingActionText}>{m.common.retry}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  empty: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 24,
    paddingBottom: 32,
  },
  emptyTitle: {
    maxWidth: 320,
    textAlign: "center",
    fontSize: 21,
    lineHeight: 30,
    fontWeight: "500",
    color: colors.text,
    letterSpacing: -0.2,
  },
  emptyHint: {
    maxWidth: 320,
    textAlign: "center",
    fontSize: 14,
    lineHeight: 21,
    color: mutedOnCanvas,
  },
  task: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginTop: 2,
    marginBottom: 8,
  },
  taskDot: { width: 6, height: 6, borderRadius: 3 },
  taskText: { flex: 1, fontSize: 12.5, lineHeight: 17, color: colors.secondary },
  warnBadge: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: colors.warningSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.warningBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  errorBadge: {
    width: 24,
    height: 24,
    borderRadius: 7,
    backgroundColor: colors.dangerSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.dangerBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  neutralBadge: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  banner: {
    marginHorizontal: 14,
    marginBottom: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 13,
    backgroundColor: colors.warningSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.warningBorder,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  bannerText: { flex: 1, minWidth: 0 },
  bannerTitle: { fontSize: 13, fontWeight: "600", color: colors.ink },
  bannerDetail: { marginTop: 1, fontSize: 11.5, color: colors.secondary },
  bannerAction: {
    height: 28,
    paddingHorizontal: 11,
    borderRadius: 999,
    backgroundColor: colors.ink,
    alignItems: "center",
    justifyContent: "center",
  },
  bannerActionText: { fontSize: 12, fontWeight: "600", color: colors.surface },
  bannerGhost: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  error: {
    marginHorizontal: 14,
    marginBottom: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 13,
    backgroundColor: colors.dangerSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.dangerBorder,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  errorText: { flex: 1, fontSize: 12.5, lineHeight: 17.5, color: errorTextColor },
  pending: {
    marginHorizontal: 14,
    marginBottom: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 13,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  pendingText: { flex: 1, minWidth: 0 },
  pendingTitle: { fontSize: 13, fontWeight: "600", color: colors.ink },
  pendingDetail: { marginTop: 1, fontSize: 11.5, color: colors.muted },
  pendingAction: {
    height: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: 999,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  pendingActionText: { fontSize: 12, fontWeight: "600", color: colors.ink },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.45 },
});
