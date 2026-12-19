import type {
  CostEstimate,
  QuickCommandView,
  WorkItemCreated,
  WorkItemCreateRequest,
} from "@agentrail/contracts";
import type { Result } from "@agentrail/sdk";
import { useEffect, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { Button, Card, NativeSheet } from "../ui/components/index.ts";
import { tabularNums, useMobileTheme } from "../ui/theme.ts";
import { applyQuickCommand, type RunsController } from "./controller.ts";

const fields = [
  ["title", "Title", "Describe the task"],
  ["body", "Details", "Acceptance criteria and context"],
  ["repo", "Repository", "owner/repository"],
  ["workflow", "Workflow", "Default workflow"],
] as const;

export function TaskSheet({
  controller,
  commands,
  workspace,
  onClose,
  onCreated,
}: {
  controller: RunsController;
  commands: QuickCommandView[];
  workspace: string;
  onClose: () => void;
  onCreated: (created: WorkItemCreated) => void;
}) {
  const { styles, colors } = useMobileTheme();
  const [draft, setDraft] = useState<WorkItemCreateRequest>({ title: "" });
  const [estimate, setEstimate] = useState<Result<CostEstimate>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => controller.estimate(draft, setEstimate), [draft, controller]);
  function edit(next: WorkItemCreateRequest) {
    setError("");
    setEstimate(undefined);
    setDraft(next);
  }
  async function submit() {
    setBusy(true);
    const result = await controller.submit(draft);
    setBusy(false);
    if (result.ok) onCreated(result.value);
    else setError(result.error.message);
  }
  return (
    <NativeSheet
      visible
      title="New Task"
      subtitle={workspace}
      closeLabel="Cancel"
      onClose={onClose}
      dismissDisabled={busy}
    >
      {!!commands.length && (
        <>
          <Text style={styles.label}>Quick Commands</Text>
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8 }}
          >
            {commands.map((c) => (
              <Button
                key={c.id}
                label={c.label}
                variant="secondary"
                disabled={busy}
                onPress={() => edit(applyQuickCommand(draft, c))}
              />
            ))}
          </ScrollView>
        </>
      )}
      {fields.map(([name, label, placeholder]) => (
        <View key={name} style={{ gap: 6 }}>
          <Text style={styles.label}>
            {label}
            {name !== "title" && " (optional)"}
          </Text>
          <TextInput
            accessibilityLabel={label}
            placeholder={placeholder}
            placeholderTextColor={colors.placeholder}
            editable={!busy}
            multiline={name === "body"}
            autoCapitalize={name === "repo" || name === "workflow" ? "none" : "sentences"}
            autoCorrect={name === "title" || name === "body"}
            value={draft[name] ?? ""}
            onChangeText={(value) => edit({ ...draft, [name]: value })}
            style={[styles.input, name === "body" && { minHeight: 100, textAlignVertical: "top" }]}
          />
        </View>
      ))}
      {!!draft.labels?.length && (
        <Text style={styles.muted}>Labels · {draft.labels.join(", ")}</Text>
      )}
      {!!draft.title.trim() && (
        <Card>
          <Text style={styles.label}>Estimated cost and duration</Text>
          <Text accessibilityLiveRegion="polite" style={[styles.callout, tabularNums]}>
            {!estimate
              ? "Estimating…"
              : estimate.ok
                ? `$${estimate.value.usd.low.toFixed(2)} – $${estimate.value.usd.high.toFixed(2)} · ${estimate.value.minutes.low.toFixed(1)} – ${estimate.value.minutes.high.toFixed(1)} min`
                : estimate.error.status === 403
                  ? "Your role cannot request estimates."
                  : `Estimate unavailable. ${estimate.error.message}`}
          </Text>
        </Card>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
      <Button
        label="Start Run"
        loading={busy}
        disabled={!draft.title.trim() || !estimate}
        onPress={() => void submit()}
      />
    </NativeSheet>
  );
}
