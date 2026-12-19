import type { GateRow, RunSummary } from "@agentrail/contracts";
import * as SecureStore from "expo-secure-store";
import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { Button, NativeSheet, SegmentedControl } from "../ui/components/index.ts";
import { useMobileTheme } from "../ui/theme.ts";
import type { ReviewController } from "./controller.ts";
import { overrideFor } from "./model.ts";

// Require an authenticated read in a separate keychain service. No session data is shared.
export async function authenticateOverride() {
  const key = `gate-${Date.now()}`;
  const options = {
    requireAuthentication: true,
    authenticationPrompt: "Confirm this gate decision",
    keychainService: "factory.gate-confirm",
  };
  try {
    if (!SecureStore.canUseBiometricAuthentication()) return false;
    await SecureStore.setItemAsync(key, key, options);
    return (await SecureStore.getItemAsync(key, options)) === key;
  } catch {
    return false;
  } finally {
    await SecureStore.deleteItemAsync(key, options).catch(() => {});
  }
}

export function GateActions({
  gate,
  run,
  controller,
}: {
  gate: GateRow;
  run: RunSummary;
  controller: ReviewController;
}) {
  const { styles, colors } = useMobileTheme();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [outcome, setOutcome] = useState<"pass" | "fail">("fail");
  const [error, setError] = useState("");
  const { submitting, viewed } = controller.getSnapshot();
  const kind = overrideFor(gate, run);
  const label = kind === "waive_gate" ? "Waive Gate" : "Resolve Gate";
  const web = run.riskTier !== "low" && run.riskTier !== "medium";
  const locked = run.riskTier === "medium" && !viewed.includes(gate.artifactHash);
  if (gate.state !== "done") return null;
  async function submit() {
    if (!kind) return;
    const binding = { gate: gate.name, artifactHash: gate.artifactHash, reason: reason.trim() };
    const result = await controller.act(
      kind === "resolve_gate"
        ? { kind, ...binding, pass: outcome === "pass" }
        : { kind, ...binding },
    );
    if (!result.ok) setError(result.error.message);
    else setOpen(false);
  }
  return (
    <View style={{ gap: 8 }}>
      <Button
        label="Rerun Gate"
        variant="secondary"
        disabled={submitting}
        onPress={async () => {
          const result = await controller.act({ kind: "rerun_gate", gate: gate.name });
          if (!result.ok) setError(result.error.message);
        }}
      />
      {!!error && !open && <Text style={styles.error}>{error}</Text>}
      {kind &&
        (web ? (
          <Text style={styles.muted}>Gate decisions require the web app for this risk level.</Text>
        ) : (
          <>
            {locked && <Text style={styles.muted}>Open the current diff before deciding.</Text>}
            <Button
              label={label}
              variant="destructive"
              disabled={locked || submitting}
              onPress={() => {
                setError("");
                setOpen(true);
              }}
            />
            <NativeSheet
              visible={open}
              title={label}
              subtitle={gate.name}
              dismissDisabled={submitting}
              onClose={() => setOpen(false)}
            >
              <Text style={styles.body}>{gate.summary ?? gate.result}</Text>
              {kind === "resolve_gate" && (
                <SegmentedControl
                  options={[
                    { label: "Fail", value: "fail" },
                    { label: "Pass", value: "pass" },
                  ]}
                  value={outcome}
                  onChange={setOutcome}
                />
              )}
              <TextInput
                multiline
                accessibilityLabel="Gate decision reason"
                placeholder="Reason (at least 10 characters)"
                placeholderTextColor={colors.placeholder}
                style={styles.input}
                value={reason}
                onChangeText={setReason}
              />
              {!!error && (
                <Text accessibilityRole="alert" style={styles.error}>
                  {error}
                </Text>
              )}
              <Button
                label={label}
                variant="destructive"
                loading={submitting}
                disabled={locked || reason.trim().length < 10}
                onPress={() => void submit()}
              />
            </NativeSheet>
          </>
        ))}
    </View>
  );
}
