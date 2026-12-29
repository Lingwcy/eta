import { useState } from "react";
import { Image, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  ArrowUp,
  SlidersHorizontal,
  Lock,
  Plus,
  Shield,
  ShieldCheck,
  Square,
  X,
} from "lucide-react-native";
import type { BotSnapshot, Configuration } from "../bot/contracts.ts";
import type { DraftImage } from "../bot/store.ts";
import { SpringPressable } from "../motion.tsx";
import { useI18n } from "../i18n/index.ts";
import { colors } from "../ui.tsx";
import { ProviderMark } from "./provider-mark.tsx";

export interface ComposerInputProps {
  images?: readonly DraftImage[];
  onAddImages?: () => void;
  onRemoveImage?: (id: string) => void;
  pickingImages?: boolean;
  value: string;
  onChangeText: (value: string) => void;
  onSubmit: () => void;
  allowSubmitWhileRunning?: boolean;
  onStop: () => void;
  onOpenConfiguration: () => void;
  onToggleSandbox?: () => void;
  running: boolean;
  canSend: boolean;
  canStop: boolean;
  disabled?: boolean;
  modelName?: string;
  modelProvider?: string;
  thinkingLevel?: Configuration["thinkingLevel"];
  thinkingLevelLabel?: string;
  sandboxMode?: NonNullable<BotSnapshot["sandbox"]>["mode"];
  sandboxModeLabel?: string;
  contextTokens?: number;
  placeholder?: string;
  compact?: boolean;
  progress?: React.ReactNode;
}

function PermissionIcon({ mode }: { mode?: NonNullable<BotSnapshot["sandbox"]>["mode"] }) {
  if (mode === "read-only") {
    return <Lock size={15} strokeWidth={1.9} color={colors.tertiary} />;
  }
  if (mode === "workspace-write") {
    return <Shield size={16} strokeWidth={1.9} color={colors.secondary} />;
  }
  return <ShieldCheck size={16} strokeWidth={2} color={colors.ink} />;
}

export function ComposerInput({
  images = [],
  onAddImages,
  onRemoveImage,
  pickingImages = false,
  value,
  onChangeText,
  onSubmit,
  allowSubmitWhileRunning = false,
  onStop,
  onOpenConfiguration,
  onToggleSandbox,
  running,
  canSend,
  canStop,
  disabled = false,
  modelName,
  modelProvider,
  sandboxMode = "danger-full-access",
  sandboxModeLabel,
  placeholder,
  compact = false,
  progress,
  thinkingLevelLabel,
}: ComposerInputProps) {
  const { m } = useI18n();
  const resolvedSandboxLabel =
    sandboxModeLabel ?? m.configuration.sandboxModes["danger-full-access"];
  const resolvedPlaceholder = placeholder ?? m.composer.defaultPlaceholder;
  const [inputHeight, setInputHeight] = useState(36);
  const showStop = running && (!allowSubmitWhileRunning || (!value.trim() && !images.length));
  const expanded = !compact || value.length > 0 || images.length > 0;

  return (
    <View style={[styles.wrapper, !compact && styles.newChat]}>
      {progress}
      {!!images.length && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.attachments}
        >
          {images.map((image, index) => (
            <View key={image.id} style={styles.attachment}>
              <Image
                accessibilityLabel={image.name ?? m.composer.imageItemLabel(index)}
                source={{ uri: "data:" + image.mimeType + ";base64," + image.data }}
                style={styles.preview}
              />
              <SpringPressable
                scaleTo={0.9}
                accessibilityRole="button"
                accessibilityLabel={m.composer.removeImageLabel(index)}
                disabled={disabled}
                onPress={() => onRemoveImage?.(image.id)}
                containerStyle={styles.removeImageWrap}
                style={styles.removeImage}
                hitSlop={6}
              >
                <X size={11} strokeWidth={2.5} color={colors.text} />
              </SpringPressable>
            </View>
          ))}
        </ScrollView>
      )}

      <View style={styles.inputHost}>
        {/* Keep TextInput at a stable node position so expanding from 1-row pill to full-width never dismisses the keyboard. */}
        <TextInput
          accessibilityLabel={m.composer.inputLabel}
          value={value}
          onChangeText={onChangeText}
          multiline
          placeholder={resolvedPlaceholder}
          placeholderTextColor={colors.caption}
          selectionColor={colors.accent}
          style={[
            styles.textarea,
            expanded ? styles.textareaExpanded : styles.textareaCompact,
            { height: Math.max(expanded ? 40 : 36, inputHeight) },
          ]}
          onContentSizeChange={({ nativeEvent }) =>
            setInputHeight(Math.max(36, Math.min(132, nativeEvent.contentSize.height)))
          }
          editable={!disabled}
          textAlignVertical={expanded ? "top" : "center"}
        />

        <View pointerEvents="box-none" style={styles.controlsOverlay}>
          <View style={styles.left}>
            {onAddImages && (
              <SpringPressable
                scaleTo={0.92}
                accessibilityRole="button"
                accessibilityLabel={
                  pickingImages ? m.composer.readingImagesLabel : m.composer.addImageLabel
                }
                disabled={disabled || pickingImages || images.length >= 4}
                onPress={onAddImages}
                hitSlop={4}
                style={({ pressed }) => [
                  styles.plusButton,
                  pressed && styles.plusButtonPressed,
                  (disabled || pickingImages || images.length >= 4) && styles.disabled,
                ]}
              >
                <Plus size={20} strokeWidth={2} color={colors.text} />
              </SpringPressable>
            )}
          </View>

          <View style={styles.right}>
            {expanded && (
              <>
                <SpringPressable
                  containerStyle={styles.modelSlot}
                  accessibilityRole="button"
                  accessibilityLabel={m.composer.modelAndThinkingLabel}
                  hitSlop={4}
                  disabled={disabled || running}
                  onPress={onOpenConfiguration}
                  style={({ pressed }) => [
                    styles.modelTrigger,
                    pressed && !disabled && !running && styles.modelTriggerPressed,
                    (disabled || running) && styles.disabled,
                  ]}
                >
                  {modelProvider ? (
                    <ProviderMark id={modelProvider} size={13} color={colors.secondary} />
                  ) : null}
                  <Text numberOfLines={1} ellipsizeMode="tail" style={styles.modelLabel}>
                    {modelName ?? m.composer.selectModel}
                  </Text>
                  {thinkingLevelLabel && (
                    <Text numberOfLines={1} style={styles.level}>
                      {thinkingLevelLabel}
                    </Text>
                  )}
                </SpringPressable>

                <SpringPressable
                  scaleTo={0.92}
                  accessibilityRole="button"
                  accessibilityLabel={m.composer.permissionLabel(resolvedSandboxLabel)}
                  hitSlop={4}
                  disabled={disabled || running}
                  onPress={onToggleSandbox ?? onOpenConfiguration}
                  onLongPress={onOpenConfiguration}
                  style={({ pressed }) => [
                    styles.permissionButton,
                    pressed && !disabled && !running && styles.permissionButtonPressed,
                    (disabled || running) && styles.disabled,
                  ]}
                >
                  <PermissionIcon mode={sandboxMode} />
                </SpringPressable>
              </>
            )}
            {!expanded && !showStop && (
              <SpringPressable
                accessibilityRole="button"
                accessibilityLabel={m.composer.modelAndThinkingLabel}
                disabled={disabled}
                onPress={onOpenConfiguration}
                style={styles.permissionButton}
              >
                <SlidersHorizontal size={18} color={colors.muted} />
              </SpringPressable>
            )}
            {showStop ? (
              <SpringPressable
                scaleTo={0.91}
                accessibilityRole="button"
                accessibilityLabel={m.composer.stopTaskLabel}
                hitSlop={4}
                disabled={!canStop}
                onPress={onStop}
                style={({ pressed }) => [
                  styles.sendButton,
                  pressed && canStop && styles.sendButtonPressed,
                  !canStop && styles.sendDisabled,
                ]}
              >
                <Square size={11} color={colors.surface} fill={colors.surface} />
              </SpringPressable>
            ) : expanded ? (
              <SpringPressable
                scaleTo={0.91}
                accessibilityRole="button"
                accessibilityLabel={running ? m.composer.followUpLabel : m.composer.sendLabel}
                hitSlop={4}
                disabled={!canSend}
                onPress={onSubmit}
                style={({ pressed }) => [
                  styles.sendButton,
                  pressed && canSend && styles.sendButtonPressed,
                  !canSend && styles.sendDisabled,
                ]}
              >
                <ArrowUp
                  size={17}
                  strokeWidth={2.2}
                  color={canSend ? colors.surface : colors.muted}
                />
              </SpringPressable>
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 8,
  },
  newChat: {
    backgroundColor: colors.surfaceSubtle,
  },
  attachments: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 5,
    paddingTop: 5,
    paddingBottom: 6,
  },
  attachment: {
    position: "relative",
    width: 58,
    height: 58,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceGrouped,
    overflow: "hidden",
  },
  preview: {
    width: "100%",
    height: "100%",
  },
  removeImageWrap: {
    position: "absolute",
    top: 4,
    right: 4,
  },
  removeImage: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "rgba(9, 9, 11, 0.72)",
    alignItems: "center",
    justifyContent: "center",
  },
  inputHost: {
    position: "relative",
    minHeight: 34,
    justifyContent: "center",
  },
  textarea: {
    width: "100%",
    maxHeight: 132,
    fontSize: 15.5,
    lineHeight: 22,
    color: colors.text,
  },
  textareaCompact: {
    minHeight: 34,
    paddingLeft: 40,
    paddingRight: 42,
    paddingTop: 4,
    paddingBottom: 4,
  },
  textareaExpanded: {
    minHeight: 38,
    paddingHorizontal: 8,
    paddingTop: 5,
    paddingBottom: 4,
    marginBottom: 40,
  },
  controlsOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 34,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  left: {
    flexDirection: "row",
    alignItems: "center",
  },
  plusButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  plusButtonPressed: {
    backgroundColor: colors.softHover,
  },
  right: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginLeft: 6,
    flexShrink: 1,
  },
  modelSlot: { flexShrink: 1 },
  level: { color: colors.muted, fontSize: 11.5, fontWeight: "500", flexShrink: 0 },
  modelTrigger: {
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    height: 30,
    maxWidth: 228,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    borderRadius: 15,
  },
  modelTriggerPressed: {
    backgroundColor: colors.soft,
  },
  modelLabel: {
    fontSize: 12.5,
    lineHeight: 16,
    fontWeight: "500",
    color: colors.ink,
    flexShrink: 1,
  },
  permissionButton: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  permissionButtonPressed: {
    backgroundColor: colors.soft,
  },
  sendButton: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.ink,
    alignItems: "center",
    justifyContent: "center",
  },
  sendButtonPressed: {
    backgroundColor: colors.inkSoft,
  },
  sendDisabled: {
    backgroundColor: colors.surfaceGrouped,
  },
  disabled: {
    opacity: 0.4,
  },
});
