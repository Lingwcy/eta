import { useEffect, useRef, useState } from "react";
import { Linking, Platform, StyleSheet, Text, View } from "react-native";
import Constants from "expo-constants";
import { CameraView, useCameraPermissions } from "expo-camera";
import { SafeAreaView } from "react-native-safe-area-context";
import { useI18n } from "../i18n/index.ts";
import { Button, colors, common } from "../ui.tsx";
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
    <SafeAreaView style={[common.screen, styles.content]}>
      <Text style={common.heading}>{m.desktop.connect}</Text>
      <Text style={common.label}>{m.desktop.guide}</Text>
      {busy ? (
        <Text style={common.label}>{m.settings.verifying}</Text>
      ) : error ? (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <Button
            onPress={() => {
              attempt.current = undefined;
              setError(undefined);
            }}
          >
            {m.desktop.retry}
          </Button>
        </>
      ) : permission?.granted ? (
        <View style={styles.preview}>
          <CameraView
            style={StyleSheet.absoluteFill}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => void scan(data)}
            onMountError={() => setError(m.desktop.camera)}
          />
        </View>
      ) : (
        <Button
          onPress={() => void (permission?.canAskAgain === false ? Linking.openSettings() : ask())}
        >
          {m.desktop.camera}
        </Button>
      )}
      <Button secondary disabled={busy} onPress={close}>
        {m.common.cancel}
      </Button>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  content: { justifyContent: "center", paddingHorizontal: 28, gap: 16 },
  preview: {
    width: "100%",
    maxWidth: 360,
    alignSelf: "center",
    aspectRatio: 1,
    borderRadius: 18,
    overflow: "hidden",
  },
  error: { color: colors.danger },
});
