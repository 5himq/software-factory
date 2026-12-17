import { useState } from "react";
import { Alert, StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "../ui/components/index.ts";
import { dynamicTypeProps, spacing, useMobileTheme } from "../ui/theme.ts";
import type { DetailState, SessionDetailController } from "./detail.ts";

/** A hosted run's terminal is its command console: take control, run, then hand it back. */
export function ControlPanel({
  detail,
  state,
}: {
  detail: SessionDetailController;
  state: DetailState;
}) {
  const { colors, styles: base } = useMobileTheme();
  const [command, setCommand] = useState("");
  const { phase, running } = state.control;

  async function run() {
    const sent = command;
    if (await detail.runCommand(sent)) setCommand((now) => (now === sent ? "" : now));
  }

  function submit() {
    Alert.alert("Submit this workspace?", "Your changes become the run’s change.", [
      { text: "Cancel", style: "cancel" },
      { text: "Submit", onPress: () => void detail.release("submit") },
    ]);
  }

  return (
    <View
      style={[styles.panel, { backgroundColor: colors.surface, borderTopColor: colors.border }]}
    >
      {phase === "none" || phase === "taking" ? (
        <>
          <Text {...dynamicTypeProps("caption")} style={base.muted}>
            Taking control pauses the agent so you can run commands in its sandbox.
          </Text>
          <Button
            label="Take control"
            icon="terminal"
            fullWidth
            loading={phase === "taking"}
            disabled={state.session?.status === "ended"}
            onPress={() => void detail.takeControl()}
          />
        </>
      ) : phase === "held" ? (
        <>
          <View style={styles.row}>
            <TextInput
              accessibilityLabel="Command"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={running ? "Running…" : "Command"}
              placeholderTextColor={colors.muted}
              style={[base.input, base.grow]}
              value={command}
              onChangeText={setCommand}
              onSubmitEditing={() => void run()}
            />
            <Button
              label="Run"
              loading={running}
              disabled={!command.trim()}
              onPress={() => void run()}
            />
          </View>
          <View style={styles.row}>
            <Button
              label="Resume agent"
              variant="secondary"
              onPress={() => void detail.release("resume")}
            />
            <View style={base.grow} />
            <Button label="Submit" variant="secondary" onPress={submit} />
          </View>
        </>
      ) : (
        <Text {...dynamicTypeProps("callout")} accessibilityLiveRegion="polite" style={base.muted}>
          {phase === "pausing" ? "Pausing the agent…" : "Handing the workspace back…"}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { padding: spacing[12], gap: spacing[8], borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: spacing[8] },
});
