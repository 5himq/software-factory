import type { RunDetailResponse } from "@agentrail/contracts";
import { useState } from "react";
import { Alert, Text, TextInput, View } from "react-native";
import { isTerminalRunStatus } from "../model/navigation.ts";
import { Button, Card, SegmentedControl } from "../ui/components/index.ts";
import { useMobileTheme } from "../ui/theme.ts";
import { useMobileWidgets } from "../widgets/context.tsx";
import type { ReviewController } from "./controller.ts";
import type { OperatorAction } from "./model.ts";

export function DecisionActions({
  detail,
  controller,
  operator,
}: {
  detail: RunDetailResponse;
  controller: ReviewController;
  operator: boolean;
}) {
  const widgets = useMobileWidgets();
  const { styles, colors } = useMobileTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState<"guide" | "interrupt" | "next_turn">("guide");
  const { run, question } = detail;
  const { submitting, diffComments } = controller.getSnapshot();
  const following = widgets.isFollowing(run.id);
  const finished = isTerminalRunStatus(run.status);
  const canGuide = run.status === "running" || run.status === "blocked";
  async function send(action: OperatorAction) {
    setError("");
    const result = await controller.act(action);
    if (!result.ok) setError(result.error.message);
    else setMessage("");
  }
  async function follow() {
    setBusy(true);
    setError("");
    const result = following ? await widgets.unfollowRun(run.id) : await widgets.followRun(run);
    if (!result.ok)
      setError(
        result.error === "live_activities_disabled"
          ? "Turn on Live Activities in Settings first."
          : "Couldn’t update this Live Activity. Try again.",
      );
    setBusy(false);
  }
  return (
    <View style={{ gap: 12 }}>
      {widgets.enabled && (following || !finished) && (
        <Button
          variant="secondary"
          loading={busy}
          label={following ? "Stop following on Lock Screen" : "Follow on Lock Screen"}
          onPress={() => void follow()}
        />
      )}
      {(question || run.blocked || (canGuide && operator)) && (
        <Card>
          <Text style={styles.subheading}>
            {question?.question ?? run.blocked?.reason.replaceAll("_", " ") ?? "Guide the agent"}
          </Text>
          {operator && (question || canGuide) && (
            <>
              {question?.options?.map((option) => (
                <Button
                  key={option}
                  label={option}
                  variant="secondary"
                  onPress={() => setMessage(option)}
                />
              ))}
              {!question && run.status === "running" && (
                <SegmentedControl
                  value={mode}
                  options={[
                    { value: "guide", label: "Guide" },
                    { value: "next_turn", label: "Next turn" },
                    { value: "interrupt", label: "Interrupt" },
                  ]}
                  onChange={setMode}
                />
              )}
              <TextInput
                multiline
                maxLength={4000}
                editable={!submitting}
                accessibilityLabel={question ? "Answer" : "Guidance"}
                placeholder={question ? "Write an answer" : "Give instructions"}
                placeholderTextColor={colors.placeholder}
                value={message}
                onChangeText={setMessage}
                style={[styles.input, { minHeight: 90 }]}
              />
              <Button
                label={
                  question
                    ? "Send answer"
                    : diffComments.length
                      ? `Send ${diffComments.length} diff comments`
                      : "Send guidance"
                }
                disabled={!message.trim() || submitting}
                onPress={() =>
                  void send(
                    question
                      ? { kind: "answer", questionId: question.questionId, text: message.trim() }
                      : {
                          kind: "guide",
                          message,
                          ...(mode !== "guide" && run.status === "running" ? { live: mode } : {}),
                        },
                  )
                }
              />
            </>
          )}
        </Card>
      )}
      {operator && (
        <View style={{ gap: 8 }}>
          {(run.status === "blocked" || run.status === "failed") && (
            <Button
              label="Retry run"
              disabled={submitting}
              onPress={() => void send({ kind: "retry" })}
            />
          )}
          {!finished && (
            <Button
              label="Cancel run"
              variant="destructive"
              disabled={submitting}
              onPress={() =>
                Alert.alert("Cancel this run?", run.workItem.title, [
                  { text: "Keep running", style: "cancel" },
                  {
                    text: "Cancel run",
                    style: "destructive",
                    onPress: () => void send({ kind: "cancel" }),
                  },
                ])
              }
            />
          )}
        </View>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
    </View>
  );
}
