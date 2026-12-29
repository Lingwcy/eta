import { Children, Fragment, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Alert,
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from "react-native";
import type { LucideIcon } from "lucide-react-native";
import { X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getMessages, useI18n } from "./i18n/index.ts";
import { SpringPressable } from "./motion.tsx";
import { colors, radii } from "./theme.ts";

export { colors, radii } from "./theme.ts";

export function IconButton({
  icon: Icon,
  label,
  onPress,
  disabled = false,
  primary = false,
  ghost = false,
  size = 20,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  ghost?: boolean;
  size?: number;
}) {
  return (
    <SpringPressable
      scaleTo={0.93}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [
        styles.icon,
        ghost && styles.iconGhost,
        primary && styles.primary,
        ghost && pressed && !disabled && styles.iconGhostPressed,
        !ghost && pressed && !disabled && styles.pressedSoft,
        disabled && styles.dim,
      ]}
    >
      <Icon size={size} strokeWidth={1.9} color={primary ? colors.surface : colors.text} />
    </SpringPressable>
  );
}

export function Button({
  children,
  onPress,
  disabled = false,
  secondary = false,
  destructive = false,
  compact = false,
}: {
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
  destructive?: boolean;
  /** Inline size for footer chips and empty states; the default stays a full touch target. */
  compact?: boolean;
}) {
  return (
    <SpringPressable
      scaleTo={0.97}
      accessibilityRole="button"
      disabled={disabled}
      hitSlop={compact ? 5 : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        compact && styles.compact,
        secondary && styles.secondary,
        destructive && styles.destructive,
        pressed && !disabled && styles.buttonPressed,
        disabled && styles.dim,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          compact && styles.compactText,
          secondary && styles.secondaryText,
        ]}
      >
        {children}
      </Text>
    </SpringPressable>
  );
}

/** Tactile iOS-style binary switch aligned with Desktop's compact monochrome Switch. */
export function ToggleSwitch({
  checked,
  label,
  disabled = false,
  onChange,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      hitSlop={6}
      onPress={() => onChange(!checked)}
      style={({ pressed }) => [
        styles.switchTrack,
        checked && styles.switchTrackChecked,
        pressed && !disabled && styles.buttonPressed,
        disabled && styles.dim,
      ]}
    >
      <View style={[styles.switchThumb, checked && styles.switchThumbChecked]} />
    </Pressable>
  );
}

/** Balanced Apple-style navigation header with centered title and 44px-target close/back control. */
export function ScreenHeader({
  title,
  onClose,
  closeLabel,
  disabled = false,
  left,
  right,
}: {
  title: string;
  onClose?: () => void;
  closeLabel?: string;
  disabled?: boolean;
  left?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <View style={styles.screenHeader}>
      <View style={styles.screenHeaderSide}>
        {left ??
          (onClose ? (
            <SpringPressable
              scaleTo={0.92}
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              disabled={disabled}
              hitSlop={8}
              onPress={onClose}
              style={({ pressed }) => [
                styles.screenHeaderBtn,
                pressed && !disabled && styles.pressedSoft,
                disabled && styles.dim,
              ]}
            >
              <X size={16} strokeWidth={2} color={colors.ink} />
            </SpringPressable>
          ) : null)}
      </View>
      <Text numberOfLines={1} style={styles.screenHeaderTitle}>
        {title}
      </Text>
      <View style={[styles.screenHeaderSide, styles.screenHeaderRight]}>{right}</View>
    </View>
  );
}

/** Apple-style inset-grouped list container with automatic hairline separators between rows. */
export function ListGroup({
  children,
  inset = 46,
  style,
}: {
  children: ReactNode;
  inset?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const items = Children.toArray(children).filter(Boolean);
  if (!items.length) return null;
  return (
    <View style={[styles.listGroup, style]}>
      {items.map((child, index) => (
        <Fragment key={index}>
          {index > 0 && <View style={[styles.listDivider, { marginLeft: inset }]} />}
          {child}
        </Fragment>
      ))}
    </View>
  );
}

export function ScrollArea({
  children,
  style,
  contentContainerStyle,
  maxHeight = 220,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  maxHeight?: number;
}) {
  return (
    <ScrollView
      style={[{ maxHeight }, style]}
      contentContainerStyle={contentContainerStyle}
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator
    >
      {children}
    </ScrollView>
  );
}

export function Sheet({
  title,
  visible,
  onClose,
  children,
}: {
  title: string;
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const slideAnim = useRef(new Animated.Value(280)).current;
  const backdropAnim = useRef(new Animated.Value(0)).current;
  const closing = useRef(false);

  useEffect(() => {
    if (!visible) return;
    closing.current = false;
    slideAnim.setValue?.(280);
    backdropAnim.setValue?.(0);
    Animated.parallel?.([
      Animated.timing(backdropAnim, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }),
      Animated.spring(slideAnim, {
        toValue: 0,
        tension: 260,
        friction: 26,
        useNativeDriver: true,
      }),
    ]).start?.();
  }, [backdropAnim, slideAnim, visible]);

  const handleClose = () => {
    if (closing.current) return;
    closing.current = true;
    const anim = Animated.parallel?.([
      Animated.timing(backdropAnim, {
        toValue: 0,
        duration: 140,
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 280,
        duration: 170,
        easing: Easing?.in ? Easing.in(Easing.cubic) : undefined,
        useNativeDriver: true,
      }),
    ]);
    if (anim?.start) {
      anim.start(() => {
        closing.current = false;
        onClose();
      });
    } else {
      closing.current = false;
      onClose();
    }
  };

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={handleClose}>
      <KeyboardAvoidingView
        style={styles.overlayWrap}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.overlayBackdrop, { opacity: backdropAnim }]}
        >
          <Pressable
            accessibilityLabel={getMessages().common.closePanel}
            onPress={handleClose}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
        <Animated.View style={{ transform: [{ translateY: slideAnim }] }}>
          <SheetContent title={title} onClose={handleClose}>
            {children}
          </SheetContent>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function SheetContent({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { m } = useI18n();
  return (
    <View
      accessibilityViewIsModal
      style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}
    >
      <View style={styles.sheetHandle} />
      <View style={styles.sheetHeader}>
        <Text numberOfLines={1} style={styles.heading}>
          {title}
        </Text>
        <SpringPressable
          scaleTo={0.92}
          accessibilityRole="button"
          accessibilityLabel={m.common.close}
          hitSlop={8}
          onPress={onClose}
          style={({ pressed }) => [styles.sheetClose, pressed && styles.pressedSoft]}
        >
          <X size={16} strokeWidth={2} color={colors.secondary} />
        </SpringPressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetContent}>
        {children}
      </ScrollView>
    </View>
  );
}

/** Prevent a second tap from repeating a remote control operation while its response is pending. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = async (action: () => void | Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      const { common } = getMessages();
      Alert.alert(
        common.actionFailedTitle,
        error instanceof Error ? error.message : common.actionFailedFallback,
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, run };
}

export const common = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  heading: { fontSize: 22, fontWeight: "600", color: colors.text, letterSpacing: -0.3 },
  label: { fontSize: 13, fontWeight: "500", color: colors.muted, marginBottom: 8 },
  body: { fontSize: 15, lineHeight: 23, color: colors.text },
  hint: { fontSize: 13, lineHeight: 20, color: colors.muted },
  field: {
    backgroundColor: colors.surfaceGrouped,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: colors.text,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  section: { gap: 10, marginBottom: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  error: { color: colors.danger, fontSize: 13, lineHeight: 20 },
});

const styles = StyleSheet.create({
  icon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  iconGhost: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "transparent",
    borderWidth: 0,
  },
  iconGhostPressed: {
    backgroundColor: colors.interactiveHover,
  },
  pressedSoft: {
    backgroundColor: colors.soft,
  },
  primary: { backgroundColor: colors.ink, borderColor: colors.ink },
  dim: { opacity: 0.35 },
  button: {
    minHeight: 42,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 21,
    backgroundColor: colors.ink,
    alignItems: "center",
    justifyContent: "center",
  },
  compact: {
    minHeight: 36,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
  },
  compactText: { fontSize: 13 },
  secondary: {
    backgroundColor: colors.soft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  destructive: { backgroundColor: colors.danger },
  buttonPressed: { opacity: 0.85 },
  buttonText: { color: colors.surface, fontSize: 14, fontWeight: "600" },
  secondaryText: { color: colors.text },
  listGroup: {
    backgroundColor: colors.surfaceGrouped,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
  },
  switchTrack: {
    width: 40,
    height: 24,
    borderRadius: 12,
    padding: 2,
    backgroundColor: colors.dimmed,
    justifyContent: "center",
    alignItems: "flex-start",
  },
  switchTrackChecked: {
    backgroundColor: colors.ink,
    alignItems: "flex-end",
  },
  switchThumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.ink,
  },
  switchThumbChecked: {
    backgroundColor: colors.background,
  },
  screenHeader: {
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderHairline,
  },
  screenHeaderSide: {
    flex: 1,
    minWidth: 44,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  screenHeaderRight: {
    alignItems: "flex-end",
  },
  screenHeaderBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  screenHeaderTitle: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    color: colors.ink,
    letterSpacing: -0.25,
  },
  listDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderHairline,
  },
  overlayWrap: { flex: 1, justifyContent: "flex-end" },
  overlayBackdrop: {
    backgroundColor: colors.overlay,
  },
  sheet: {
    maxHeight: "85%",
    backgroundColor: colors.surfaceElevated,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.dimmed,
    alignSelf: "center",
    marginTop: 9,
    marginBottom: 4,
  },
  sheetHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 6,
    paddingBottom: 12,
  },
  sheetClose: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sheetContent: { paddingHorizontal: 16, paddingBottom: 12, gap: 10 },
  heading: {
    flex: 1,
    fontSize: 16,
    fontWeight: "600",
    color: colors.text,
    letterSpacing: -0.25,
  },
});
