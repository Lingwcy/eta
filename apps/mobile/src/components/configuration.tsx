import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Check, LayoutGrid, Search, Shield, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Configuration } from "../bot/contracts.ts";
import { useI18n } from "../i18n/index.ts";
import { useMobile } from "../provider.tsx";
import { applySelection } from "./configuration-projection.ts";
import { ProviderMark } from "./provider-mark.tsx";
import { SpringPressable } from "../motion.tsx";
import { colors, radii, useAction } from "../ui.tsx";

export function ConfigurationSheet({
  configuration,
  onClose,
}: {
  configuration: Configuration;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const thinkingLabels = m.configuration.thinkingLevels;
  const sandboxLabels = m.configuration.sandboxModes;
  const insets = useSafeAreaInsets();
  const { state, store } = useMobile();
  const [selected, setSelected] = useState(configuration);
  const [query, setQuery] = useState("");
  const [activeProvider, setActiveProvider] = useState<string | null>(
    configuration.provider ?? null,
  );
  const { busy, run } = useAction();

  const backdropAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(360)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(backdropAnim, {
        toValue: 1,
        duration: 200,
        useNativeDriver: true,
      }),
      typeof Animated.spring === "function"
        ? Animated.spring(slideAnim, {
            toValue: 0,
            tension: 270,
            friction: 26,
            useNativeDriver: true,
          })
        : Animated.timing(slideAnim, {
            toValue: 0,
            duration: 220,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
    ]).start();
  }, [backdropAnim, slideAnim]);

  const handleClose = () => {
    Animated.parallel([
      Animated.timing(backdropAnim, {
        toValue: 0,
        duration: 150,
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 360,
        duration: 180,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start(() => {
      onClose();
    });
  };

  const allModels = state.library?.models ?? [];
  const model = allModels.find(
    (value) => value.id === selected.modelId && value.provider === selected.provider,
  );

  const providers = useMemo(() => {
    const set = new Set<string>();
    for (const item of allModels) set.add(item.provider);
    return Array.from(set);
  }, [allModels]);

  const visibleModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      return allModels.filter((item) =>
        `${item.name} ${item.id} ${item.provider}`.toLowerCase().includes(q),
      );
    }
    if (activeProvider !== null) {
      return allModels.filter((item) => item.provider === activeProvider);
    }
    return allModels;
  }, [allModels, query, activeProvider]);

  const modes =
    state.thread?.snapshot.sandbox?.allowedModes ?? state.library?.allowedSandboxModes ?? [];

  const handleCycleSandbox = () => {
    if (!modes.length) return;
    const currentIndex = modes.indexOf(selected.sandboxMode ?? modes[0]!);
    const nextMode = modes[(currentIndex + 1) % modes.length]!;
    setSelected({ ...selected, sandboxMode: nextMode });
  };

  return (
    <Modal visible transparent animationType="none" onRequestClose={handleClose}>
      <View style={styles.modalRoot}>
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: backdropAnim }]}
        >
          <Pressable
            accessibilityLabel={m.common.closePanel}
            onPress={handleClose}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>

        <KeyboardAvoidingView
          style={styles.keyboardContainer}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          pointerEvents="box-none"
        >
          <Animated.View
            accessibilityViewIsModal
            style={[
              styles.sheet,
              {
                transform: [{ translateY: slideAnim }],
                paddingBottom: Math.max(insets.bottom, 14),
              },
            ]}
          >
            <View style={styles.handle} />

            <View style={styles.headerRow}>
              <View style={styles.searchBox}>
                <Search size={15} strokeWidth={1.9} color={colors.muted} />
                <TextInput
                  accessibilityLabel={m.configuration.searchLabel}
                  placeholder={m.configuration.searchPlaceholder}
                  placeholderTextColor={colors.muted}
                  value={query}
                  onChangeText={setQuery}
                  style={styles.searchInput}
                  autoCorrect={false}
                  autoCapitalize="none"
                />
                {Boolean(query) && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={m.configuration.clearSearchLabel}
                    onPress={() => setQuery("")}
                    hitSlop={10}
                    style={styles.clearBtn}
                  >
                    <X size={14} color={colors.muted} />
                  </Pressable>
                )}
              </View>
              <SpringPressable
                scaleTo={0.92}
                accessibilityRole="button"
                accessibilityLabel={m.common.close}
                onPress={handleClose}
                hitSlop={8}
                style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
              >
                <X size={16} strokeWidth={2} color={colors.secondary} />
              </SpringPressable>
            </View>

            <View style={styles.splitContainer}>
              <View style={styles.providerRail}>
                <ScrollView
                  nestedScrollEnabled
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={styles.providerRailContent}
                >
                  <Pressable
                    accessibilityRole="tab"
                    accessibilityLabel={m.configuration.allProviders}
                    accessibilityState={{ selected: activeProvider === null && !query }}
                    hitSlop={4}
                    onPress={() => {
                      setActiveProvider(null);
                      setQuery("");
                    }}
                    style={({ pressed }) => [
                      styles.providerRailItem,
                      activeProvider === null && !query && styles.providerRailItemActive,
                      pressed && styles.pressed,
                    ]}
                  >
                    <LayoutGrid
                      size={17}
                      strokeWidth={1.9}
                      color={activeProvider === null && !query ? colors.ink : colors.muted}
                    />
                  </Pressable>
                  {providers.map((p) => {
                    const isActive = activeProvider === p && !query;
                    return (
                      <Pressable
                        key={p}
                        accessibilityRole="tab"
                        accessibilityLabel={p}
                        accessibilityState={{ selected: isActive }}
                        hitSlop={4}
                        onPress={() => {
                          setActiveProvider(p);
                          setQuery("");
                        }}
                        style={({ pressed }) => [
                          styles.providerRailItem,
                          isActive && styles.providerRailItemActive,
                          pressed && styles.pressed,
                        ]}
                      >
                        <ProviderMark
                          id={p}
                          size={18}
                          color={isActive ? colors.ink : colors.muted}
                        />
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>

              <View style={styles.modelListWrapper}>
                <View style={styles.listHeader}>
                  <Text numberOfLines={1} style={styles.listHeaderTitle}>
                    {query.trim()
                      ? m.configuration.allProviders
                      : (activeProvider ?? m.configuration.allProviders)}
                  </Text>
                  <Text style={styles.listHeaderCount}>{visibleModels.length}</Text>
                </View>
                <ScrollView
                  style={styles.modelListScroll}
                  nestedScrollEnabled
                  showsVerticalScrollIndicator
                  keyboardShouldPersistTaps="handled"
                >
                  {visibleModels.map((entry, idx) => {
                    const isSelected =
                      entry.id === selected.modelId && entry.provider === selected.provider;
                    return (
                      <Pressable
                        key={`${entry.provider}:${entry.id}`}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: isSelected }}
                        onPress={() =>
                          setSelected({
                            ...selected,
                            provider: entry.provider,
                            modelId: entry.id,
                            thinkingLevel: entry.thinkingLevels.includes(selected.thinkingLevel)
                              ? selected.thinkingLevel
                              : (entry.thinkingLevels[0] ?? "off"),
                          })
                        }
                        style={({ pressed }) => [
                          styles.menuItem,
                          isSelected && styles.menuItemSelected,
                          pressed && styles.pressed,
                          idx > 0 && styles.menuItemBorder,
                        ]}
                      >
                        <ProviderMark
                          id={entry.provider}
                          size={17}
                          color={isSelected ? colors.ink : colors.secondary}
                        />
                        <View style={styles.menuItemContent}>
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.menuItemTitle,
                              isSelected && styles.menuItemTitleSelected,
                            ]}
                          >
                            {entry.name}
                          </Text>
                          {(activeProvider === null || Boolean(query.trim())) && (
                            <Text numberOfLines={1} style={styles.menuItemProvider}>
                              {entry.provider}
                            </Text>
                          )}
                        </View>
                        {isSelected && <Check size={16} strokeWidth={2.2} color={colors.accent} />}
                      </Pressable>
                    );
                  })}
                  {!visibleModels.length && (
                    <View style={styles.emptyBox}>
                      <Text style={styles.emptyText}>{m.configuration.noModelsFound}</Text>
                    </View>
                  )}
                </ScrollView>
              </View>
            </View>

            <View style={styles.footer}>
              {model && model.thinkingLevels.length > 1 && (
                <View style={styles.thinkingRow}>
                  <Text style={styles.optionLabel}>{m.configuration.thinkingPrefix}</Text>
                  <View style={styles.segmentedTrack}>
                    {model.thinkingLevels.map((lvl) => {
                      const isLvlSelected = selected.thinkingLevel === lvl;
                      return (
                        <Pressable
                          key={lvl}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: isLvlSelected }}
                          hitSlop={6}
                          onPress={() => setSelected({ ...selected, thinkingLevel: lvl })}
                          style={({ pressed }) => [
                            styles.segmentItem,
                            isLvlSelected && styles.segmentItemActive,
                            !isLvlSelected && pressed && styles.pressed,
                          ]}
                        >
                          <Text
                            numberOfLines={1}
                            style={[styles.segmentText, isLvlSelected && styles.segmentTextActive]}
                          >
                            {thinkingLabels[lvl] ?? lvl}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              )}

              <View style={styles.actionRow}>
                {modes.length > 1 && selected.sandboxMode ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={m.configuration.sandboxLabel(
                      sandboxLabels[selected.sandboxMode] ?? selected.sandboxMode,
                    )}
                    hitSlop={6}
                    onPress={handleCycleSandbox}
                    style={({ pressed }) => [styles.sandboxChip, pressed && styles.pressed]}
                  >
                    <Shield size={14} strokeWidth={1.9} color={colors.secondary} />
                    <Text numberOfLines={1} style={styles.sandboxChipText}>
                      {sandboxLabels[selected.sandboxMode] ?? selected.sandboxMode}
                    </Text>
                  </Pressable>
                ) : (
                  <View />
                )}

                <SpringPressable
                  accessibilityRole="button"
                  accessibilityLabel={m.configuration.applyLabel}
                  hitSlop={6}
                  scaleTo={0.96}
                  disabled={busy || !model}
                  onPress={() => {
                    void run(async () => {
                      await store.configure(
                        applySelection(
                          configuration,
                          selected,
                          state.configuration ?? configuration,
                        ),
                      );
                      handleClose();
                    });
                  }}
                  style={({ pressed }) => [
                    styles.confirmButton,
                    pressed && styles.buttonPressed,
                    (busy || !model) && styles.buttonDisabled,
                  ]}
                >
                  <Text style={styles.confirmText}>
                    {busy ? m.common.saving : m.configuration.applyText}
                  </Text>
                </SpringPressable>
              </View>
            </View>
          </Animated.View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  backdrop: {
    backgroundColor: colors.overlay,
  },
  keyboardContainer: {
    flex: 1,
    justifyContent: "flex-end",
  },
  sheet: {
    maxHeight: "76%",
    backgroundColor: colors.surfaceElevated,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 16,
    paddingTop: 9,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.dimmed,
    alignSelf: "center",
    marginBottom: 12,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 10,
  },
  searchBox: {
    flex: 1,
    height: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: colors.text,
    paddingVertical: 0,
  },
  clearBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  closeButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  splitContainer: {
    flexDirection: "row",
    gap: 10,
    height: 252,
  },
  providerRail: {
    width: 48,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
  },
  providerRailContent: {
    padding: 4,
    gap: 4,
    alignItems: "center",
  },
  providerRailItem: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "transparent",
  },
  providerRailItemActive: {
    backgroundColor: colors.surfaceGrouped,
    borderColor: colors.border,
  },
  modelListWrapper: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    overflow: "hidden",
  },
  listHeader: {
    height: 32,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderHairline,
    backgroundColor: colors.surfaceGrouped,
  },
  listHeaderTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.secondary,
    flexShrink: 1,
  },
  listHeaderCount: {
    fontSize: 12,
    fontWeight: "500",
    color: colors.muted,
  },
  modelListScroll: {
    flex: 1,
  },
  menuItem: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: colors.surface,
  },
  menuItemBorder: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderHairline,
  },
  menuItemSelected: {
    backgroundColor: colors.surfaceGrouped,
  },
  pressed: {
    backgroundColor: colors.interactiveHover,
  },
  menuItemContent: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  menuItemTitle: {
    fontSize: 14.5,
    color: colors.text,
    fontWeight: "500",
    letterSpacing: -0.15,
  },
  menuItemTitleSelected: {
    fontWeight: "600",
  },
  menuItemProvider: {
    fontSize: 12,
    color: colors.muted,
  },
  emptyBox: {
    padding: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: {
    fontSize: 13.5,
    color: colors.muted,
  },
  footer: {
    gap: 10,
    paddingTop: 12,
  },
  thinkingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  optionLabel: {
    fontSize: 12.5,
    fontWeight: "500",
    color: colors.muted,
  },
  segmentedTrack: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 3,
    gap: 2,
  },
  segmentItem: {
    flex: 1,
    minHeight: 32,
    paddingHorizontal: 6,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentItemActive: {
    backgroundColor: colors.ink,
  },
  segmentText: {
    fontSize: 12.5,
    fontWeight: "500",
    color: colors.secondary,
  },
  segmentTextActive: {
    color: colors.surface,
    fontWeight: "600",
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  sandboxChip: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    flexShrink: 1,
  },
  sandboxChipText: {
    fontSize: 13,
    color: colors.inkSoft,
    fontWeight: "500",
  },
  confirmButton: {
    minHeight: 38,
    paddingHorizontal: 20,
    borderRadius: 19,
    backgroundColor: colors.ink,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmText: {
    color: colors.surface,
    fontSize: 14,
    fontWeight: "600",
  },
  buttonPressed: {
    opacity: 0.82,
  },
  buttonDisabled: {
    opacity: 0.4,
  },
});
