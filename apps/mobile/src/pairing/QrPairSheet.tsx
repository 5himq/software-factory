import { type ComponentType, useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Button, Card, NativeSheet, StatusPill } from "../ui/components/index.ts";
import {
  dynamicTypeProps,
  monoFontFamily,
  spacing,
  typography,
  useMobileTheme,
} from "../ui/theme.ts";
import type { EndpointKind, PairingController } from "./controller.ts";

export type QrScanner = {
  /** Asked only when the user taps Scan. */
  requestPermission(): Promise<boolean>;
  Preview: ComponentType<{ onScanned(uri: string): void }>;
};

export const ENDPOINT_LABELS: Record<EndpointKind, string> = {
  lan: "LAN",
  tailnet: "Tailnet",
  relay: "E2E Relay",
};

export interface QrPairSheetProps {
  visible: boolean;
  controller: PairingController;
  onClose: () => void;
  scanner?: QrScanner | undefined;
  /** False shows up front that this build has no way to reach a desktop. */
  transportAvailable: boolean;
  lanOnly: boolean;
  onLanOnlyChange: (value: boolean) => void;
}

export function QrPairSheet({
  visible,
  controller,
  onClose,
  scanner,
  transportAvailable,
  lanOnly,
  onLanOnlyChange,
}: QrPairSheetProps) {
  const { colors, styles: base } = useMobileTheme();
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);
  const [cameraRefused, setCameraRefused] = useState(false);
  const { status, preview, verificationCode, hosts } = state;

  useEffect(() => {
    if (visible) return;
    setCode("");
    setScanning(false);
  }, [visible]);

  function close() {
    controller.cancel();
    onClose();
  }

  async function scan() {
    if (!scanner) return;
    const allowed = await scanner.requestPermission();
    setCameraRefused(!allowed);
    setScanning(allowed);
  }

  function read(uri: string) {
    setScanning(false);
    setCode("");
    void controller.scan(uri);
  }

  return (
    <NativeSheet
      visible={visible}
      title="Pair Desktop"
      subtitle="End-to-end encrypted, without an account"
      closeLabel="Close"
      onClose={close}
    >
      {!transportAvailable ? (
        <Text accessibilityRole="alert" style={base.error}>
          Pairing isn’t usable yet: this build has no desktop transport. You can check a code, but
          it can’t connect.
        </Text>
      ) : null}
      {state.error ? (
        <Text accessibilityRole="alert" style={base.error}>
          {state.error}
        </Text>
      ) : null}
      {state.notice ? (
        <Text accessibilityLiveRegion="polite" style={base.muted}>
          {state.notice}
        </Text>
      ) : null}

      {status === "preview" && preview ? (
        <Card style={{ backgroundColor: colors.canvas }}>
          <Text {...dynamicTypeProps("subheading")} style={base.subheading}>
            {preview.hostName}
          </Text>
          <Text {...dynamicTypeProps("caption")} style={base.muted}>
            {preview.platform} · key fingerprint
          </Text>
          <Text {...dynamicTypeProps("mono")} selectable style={base.mono}>
            {preview.fingerprint}
          </Text>
          <StatusPill status="neutral" label={ENDPOINT_LABELS[preview.endpointKind]} compact />
          <Button label="Pair" variant="primary" fullWidth onPress={() => controller.confirm()} />
          <Button label="Cancel" variant="ghost" fullWidth onPress={() => controller.cancel()} />
        </Card>
      ) : status === "pairing" ? (
        <Card style={{ backgroundColor: colors.canvas }}>
          <Text {...dynamicTypeProps("body")} style={base.body}>
            Accept this phone on your desktop, only if it shows the same code:
          </Text>
          <Text
            {...dynamicTypeProps("largeTitle")}
            accessibilityLabel={`Verification code ${verificationCode?.split("").join(" ")}`}
            style={[styles.code, { color: colors.ink }]}
          >
            {verificationCode}
          </Text>
          <Button
            label="Cancel"
            variant="secondary"
            fullWidth
            onPress={() => controller.cancel()}
          />
        </Card>
      ) : (
        <View style={styles.form}>
          {scanner && scanning ? <scanner.Preview onScanned={read} /> : null}
          {scanner && !scanning ? (
            <Button
              label="Scan QR code"
              icon="qr"
              variant="primary"
              fullWidth
              onPress={() => void scan()}
            />
          ) : null}
          <Text {...dynamicTypeProps("caption")} style={base.muted}>
            {cameraRefused
              ? "Camera access was not allowed. Paste the pairing code instead."
              : "Or paste the pairing code your desktop shows. It works once, for one minute."}
          </Text>
          <TextInput
            accessibilityLabel="Pairing code"
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            placeholder="agentrail-pair://…"
            placeholderTextColor={colors.muted}
            style={[base.input, styles.codeInput]}
            value={code}
            onChangeText={setCode}
          />
          <Button
            label="Check code"
            variant="secondary"
            fullWidth
            disabled={!code.trim()}
            onPress={() => read(code)}
          />
        </View>
      )}

      <View style={base.row}>
        <View style={base.grow}>
          <Text {...dynamicTypeProps("subheading")} style={base.subheading}>
            Local network only
          </Text>
          <Text {...dynamicTypeProps("caption")} style={base.muted}>
            Never send terminal traffic through the relay.
          </Text>
        </View>
        <Switch
          accessibilityLabel="Local network only"
          value={lanOnly}
          onValueChange={onLanOnlyChange}
        />
      </View>

      {hosts.length > 0 ? (
        <View style={styles.form}>
          <Text {...dynamicTypeProps("label")} accessibilityRole="header" style={base.label}>
            Paired desktops
          </Text>
          {hosts.map(({ record, connected, endpointKind }) => (
            <Card key={record.hostId} style={{ backgroundColor: colors.canvas }}>
              <Text {...dynamicTypeProps("subheading")} style={base.subheading}>
                {record.hostName}
              </Text>
              <StatusPill
                status={connected ? "pass" : "neutral"}
                label={
                  connected && endpointKind
                    ? `Connected · ${ENDPOINT_LABELS[endpointKind]}`
                    : "Disconnected · pair again to reconnect"
                }
                compact
              />
              <Button
                label="Forget this desktop"
                variant="destructive"
                onPress={() => void controller.forget(record.hostId)}
              />
            </Card>
          ))}
        </View>
      ) : null}
    </NativeSheet>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing[12] },
  code: {
    ...typography.largeTitle,
    ...(monoFontFamily ? { fontFamily: monoFontFamily } : {}),
    textAlign: "center",
    letterSpacing: 6,
  },
  codeInput: { minHeight: 80, textAlignVertical: "top" },
});
