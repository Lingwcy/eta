import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Platform, StyleSheet, Text, View } from "react-native";
import Constants from "expo-constants";
import { CameraView, useCameraPermissions } from "expo-camera";
import { AlertCircle, Camera } from "lucide-react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useI18n } from "../i18n/index.ts";
import { Button, colors, common, radii, ScreenHeader } from "../ui.tsx";
import type { Connection } from "../bot/contracts.ts";
import { pairDesktop } from "./channel.ts";
import { nativeChannel } from "./native.ts";

export default function Scanner({
  close,
  connect,
}: {
  close: () => void;
  connect: (connection: Connection) => Promise<void>;
}) {
  const { m } = useI18n();
  const [permission, ask] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const attempt = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => attempt.current?.abort(), []);
  const scan = async (code: string) => {
    if (attempt.current) return;
    const owner = new AbortController();
    attempt.current = owner;
    setBusy(true);
    try {
      const connection = await pairDesktop(
        code,
        Constants.deviceName?.trim().slice(0, 100) || (Platform.OS === "ios" ? "iOS" : "Android"),
        nativeChannel,
        owner.signal,
      );
      if (!owner.signal.aborted) await connect(connection);
    } catch (reason) {
      if (!owner.signal.aborted)
        setError(reason instanceof Error ? reason.message : m.desktop.invalid);
    } finally {
      if (!owner.signal.aborted) setBusy(false);
    }
  };
  return (
    <SafeAreaView style={common.screen}>
      <ScreenHeader
        title={m.desktop.connect}
        onClose={close}
        closeLabel={m.common.cancel}
        disabled={busy}
      />
      <View style={styles.body}>
        <View style={styles.frame}>
          {busy ? (
            <View style={styles.stateBox}>
              <ActivityIndicator size="large" color={colors.ink} />
              <Text style={styles.stateTitle}>{m.settings.verifying}</Text>
            </View>
          ) : error ? (
            <View style={styles.stateBox}>
              <View style={styles.errorIconWrap}>
                <AlertCircle size={22} strokeWidth={1.9} color={colors.danger} />
              </View>
              <Text accessibilityRole="alert" style={styles.errorText}>
                {error}
              </Text>
              <Button
                compact
                onPress={() => {
                  attempt.current = undefined;
                  setError(undefined);
                }}
              >
                {m.desktop.retry}
              </Button>
            </View>
          ) : permission?.granted ? (
            <>
              <CameraView
                style={StyleSheet.absoluteFill}
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={({ data }) => void scan(data)}
                onMountError={() => setError(m.desktop.camera)}
              />
              <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.reticleOverlay]}>
                <View style={styles.reticleBox}>
                  <View style={[styles.corner, styles.cornerTL]} />
                  <View style={[styles.corner, styles.cornerTR]} />
                  <View style={[styles.corner, styles.cornerBL]} />
                  <View style={[styles.corner, styles.cornerBR]} />
                </View>
              </View>
            </>
          ) : (
            <View style={styles.stateBox}>
              <View style={styles.cameraIconWrap}>
                <Camera size={22} strokeWidth={1.85} color={colors.ink} />
              </View>
              <Text style={styles.stateSubtitle}>{m.desktop.guide}</Text>
              <Button
                compact
                onPress={() =>
                  void (permission?.canAskAgain === false ? Linking.openSettings() : ask())
                }
              >
                {m.desktop.camera}
              </Button>
            </View>
          )}
        </View>
        {(permission?.granted || busy || error) && (
          <Text style={styles.guide}>{m.desktop.guide}</Text>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  body: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingBottom: 28,
    gap: 18,
  },
  frame: {
    width: "100%",
    maxWidth: 312,
    aspectRatio: 1,
    borderRadius: radii.lg,
    overflow: "hidden",
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  reticleOverlay: {
    alignItems: "center",
    justifyContent: "center",
  },
  reticleBox: {
    width: 188,
    height: 188,
  },
  corner: {
    position: "absolute",
    width: 24,
    height: 24,
    borderColor: colors.ink,
  },
  cornerTL: {
    top: 0,
    left: 0,
    borderTopWidth: 2.5,
    borderLeftWidth: 2.5,
    borderTopLeftRadius: 8,
  },
  cornerTR: {
    top: 0,
    right: 0,
    borderTopWidth: 2.5,
    borderRightWidth: 2.5,
    borderTopRightRadius: 8,
  },
  cornerBL: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 2.5,
    borderLeftWidth: 2.5,
    borderBottomLeftRadius: 8,
  },
  cornerBR: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 2.5,
    borderRightWidth: 2.5,
    borderBottomRightRadius: 8,
  },
  stateBox: {
    width: "100%",
    paddingHorizontal: 24,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
  },
  cameraIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.surfaceGrouped,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  errorIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.dangerSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.dangerBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  stateTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.text,
    textAlign: "center",
  },
  stateSubtitle: {
    fontSize: 13.5,
    lineHeight: 20,
    color: colors.secondary,
    textAlign: "center",
  },
  errorText: {
    fontSize: 13.5,
    lineHeight: 20,
    color: colors.danger,
    textAlign: "center",
  },
  guide: {
    maxWidth: 312,
    fontSize: 13.5,
    lineHeight: 20,
    color: colors.muted,
    textAlign: "center",
  },
});
