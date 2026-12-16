import type { RiskTier, RunStatus } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, AppState, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button, Card, StatusPill } from "../ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  spacing,
  tabularNums,
  typography,
  useMobileStyles,
} from "../ui/theme.ts";
import { ApprovalBar } from "./ApprovalBar.tsx";
import type { MobileReviewRuntime } from "./context.tsx";
import { createRunReviewController, type ReviewDecision } from "./controller.ts";
import { DiffViewer } from "./DiffViewer.tsx";
import { GateEvidenceList } from "./GateEvidenceList.tsx";

function runStatusKey(status: RunStatus): SemanticStatusKey {
  if (status === "running" || status === "verifying" || status === "queued") return "running";
  if (status === "awaiting_approval" || status === "awaiting_input") return "waiting";
  if (status === "blocked") return "blocked";
  if (status === "succeeded") return "pass";
  if (status === "failed" || status === "rejected" || status === "rolled_back") return "fail";
  return "neutral";
}

function riskStatusKey(risk?: RiskTier): SemanticStatusKey {
  if (risk === "low") return "pass";
  if (risk === "medium") return "waiting";
  if (risk === "high") return "fail";
  return "blocked";
}

export function RunReviewScreen({
  runId,
  runtime,
}: {
  runId: string;
  runtime: MobileReviewRuntime;
}) {
  const { colors, styles } = useMobileStyles(reviewStyles);
  const [draftState, setDraftState] = useState<{
    key: string;
    values: Partial<Record<ReviewDecision, string>>;
  }>({ key: "", values: {} });
  const { client, serverOrigin, deviceSessionId, workspaceId, openWebUrl } = runtime;
  const controller = useMemo(
    () =>
      createRunReviewController({
        runId,
        client,
        serverOrigin,
        deviceSessionId,
        ...(workspaceId ? { workspaceId } : {}),
      }),
    [runId, client, serverOrigin, deviceSessionId, workspaceId],
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { detail, approval, approvalState } = state;

  useEffect(() => {
    void controller.reload();
  }, [controller]);
  useFocusEffect(
    useCallback(() => {
      if (!detail) return;
      let stream = new AbortController();
      void controller.watch(stream.signal);
      let wasBackground = false;
      const sub = AppState.addEventListener("change", (next) => {
        if (next === "active") {
          if (wasBackground) {
            wasBackground = false;
            stream.abort();
            stream = new AbortController();
            void controller.reload().then(() => {
              if (!stream.signal.aborted) void controller.watch(stream.signal);
            });
          }
        } else {
          wasBackground = true;
          stream.abort();
        }
      });
      return () => {
        sub.remove();
        stream.abort();
      };
    }, [controller, detail]),
  );

  const approvalId = approval?.approvalId;
  const draftKey = approval
    ? `${approval.approvalId}:${approval.bindsTo.map((b) => `${b.name}=${b.hash}`).join(",")}`
    : "";
  const drafts = draftState.key === draftKey ? draftState.values : {};
  const markViewed = useCallback(
    (hash: string) => {
      if (approvalId) controller.markDiffViewed(approvalId, hash);
    },
    [controller, approvalId],
  );

  const run = detail?.run;
  const stale = approvalState?.mode === "stale";
  const risk = run?.riskTier;
  const gates = detail?.evidence[0]?.gates ?? [];
  const previewsAvailable = !stale && !state.loading;

  return (
    <SafeAreaView style={styles.screen} edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.content}>
        {state.loading && (
          <ActivityIndicator color={colors.accent} accessibilityLabel="Loading run review" />
        )}
        {state.loadError && (
          <Card>
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>
              {state.loadError.message}
            </Text>
            <Button
              label="Retry review"
              icon="refresh"
              variant="secondary"
              disabled={state.submitting}
              onPress={() => {
                void controller.reload();
              }}
            />
          </Card>
        )}
        {run && (
          <>
            <View style={styles.section}>
              <View style={styles.badges}>
                <StatusPill
                  status={runStatusKey(run.status)}
                  label={run.status.replaceAll("_", " ")}
                />
                <StatusPill
                  status={riskStatusKey(risk)}
                  label={risk ? `${risk} risk` : "Unclassified risk"}
                />
              </View>
              <Text {...dynamicTypeProps("title")} accessibilityRole="header" style={styles.title}>
                {run.workItem.title}
              </Text>
              <Text {...dynamicTypeProps("monoSmall")} style={[styles.runId, tabularNums]}>
                {run.id} · {run.workflow.name}
              </Text>
              {detail.workItem?.body && (
                <Text {...dynamicTypeProps("body")} selectable style={styles.body}>
                  {detail.workItem.body}
                </Text>
              )}
              {run.detail && (
                <Text {...dynamicTypeProps("callout")} style={styles.body}>
                  {run.detail}
                </Text>
              )}
            </View>

            {(approval || run.approvals) && (
              <Card>
                <View style={styles.cardHeader}>
                  <Text
                    {...dynamicTypeProps("heading")}
                    accessibilityRole="header"
                    style={styles.sectionHeading}
                  >
                    Approval
                  </Text>
                  {approval && (
                    <StatusPill
                      status={
                        approval.status === "satisfied"
                          ? "pass"
                          : approval.status === "open"
                            ? "waiting"
                            : approval.status === "invalidated"
                              ? "stale"
                              : "fail"
                      }
                      label={approval.status.replaceAll("_", " ")}
                      compact
                    />
                  )}
                </View>
                {approval?.quorum.length
                  ? approval.quorum.map((group) => (
                      <Text
                        key={group.group}
                        {...dynamicTypeProps("callout")}
                        style={[styles.body, tabularNums]}
                      >
                        {group.group} · {group.approvals}/{group.required} approvals
                      </Text>
                    ))
                  : run.approvals && (
                      <Text {...dynamicTypeProps("callout")} style={[styles.body, tabularNums]}>
                        {run.approvals.received}/{run.approvals.required} approvals
                      </Text>
                    )}
              </Card>
            )}

            {run.stages.length > 0 && (
              <View style={styles.section}>
                <Text
                  {...dynamicTypeProps("heading")}
                  accessibilityRole="header"
                  style={styles.sectionHeading}
                >
                  Stage timeline
                </Text>
                <Card>
                  <View style={styles.timeline}>
                    {run.stages.map((stage) => (
                      <View key={stage.id} style={styles.stage}>
                        <View
                          style={[
                            styles.dot,
                            stage.state === "failed" && styles.failedDot,
                            stage.state === "done" && styles.doneDot,
                            stage.state === "running" && styles.runningDot,
                            stage.state === "waiting" && styles.waitingDot,
                          ]}
                        />
                        <View style={styles.stageInfo}>
                          <Text {...dynamicTypeProps("subheading")} style={styles.stageName}>
                            {stage.id}
                          </Text>
                          {stage.note && (
                            <Text {...dynamicTypeProps("caption")} style={styles.body}>
                              {stage.note}
                            </Text>
                          )}
                        </View>
                        <Text {...dynamicTypeProps("caption")} style={styles.stageState}>
                          {stage.state}
                        </Text>
                      </View>
                    ))}
                  </View>
                </Card>
              </View>
            )}

            {previewsAvailable && (
              <View key={state.revision} style={styles.section}>
                <Text
                  {...dynamicTypeProps("heading")}
                  accessibilityRole="header"
                  style={styles.sectionHeading}
                >
                  Verification gates
                </Text>
                <GateEvidenceList gates={gates} loadLog={controller.loadGateLog} />
                {state.artifacts.length > 0 && (
                  <>
                    <Text
                      {...dynamicTypeProps("heading")}
                      accessibilityRole="header"
                      style={[styles.sectionHeading, { marginTop: spacing[8] }]}
                    >
                      Review artifacts
                    </Text>
                    {state.artifacts.map(({ name, hash, type }) => (
                      <DiffViewer
                        key={hash}
                        artifactHash={hash}
                        artifactName={name}
                        isDiff={type === "text/diff" || type === "git/change" || name === "change"}
                        loadDiff={controller.loadDiff}
                        onDiffViewed={markViewed}
                      />
                    ))}
                  </>
                )}
              </View>
            )}
          </>
        )}
      </ScrollView>
      <ApprovalBar
        key={runId}
        approvalState={approvalState}
        refusal={state.refusal}
        submitting={state.submitting}
        requiresApprovalComment={state.requiresApprovalComment}
        drafts={drafts}
        setDraft={(decision, comment) =>
          setDraftState((current) => ({
            key: draftKey,
            values: { ...(current.key === draftKey ? current.values : {}), [decision]: comment },
          }))
        }
        reload={controller.reload}
        submit={controller.submit}
        openWebUrl={openWebUrl}
      />
    </SafeAreaView>
  );
}

const reviewStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.canvas },
    content: {
      padding: spacing[16],
      gap: spacing[20],
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
    },
    section: { gap: spacing[12] },
    cardHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[8],
    },
    title: { ...typography.title, color: colors.ink },
    runId: { ...typography.monoSmall, color: colors.muted },
    sectionHeading: { ...typography.heading, color: colors.ink },
    body: { ...typography.callout, color: colors.muted },
    badges: { flexDirection: "row", flexWrap: "wrap", gap: spacing[8] },
    timeline: {
      borderLeftColor: colors.border,
      borderLeftWidth: 2,
      marginLeft: 5,
      paddingLeft: 14,
      gap: spacing[12],
    },
    stage: { flexDirection: "row", alignItems: "flex-start", gap: spacing[8] },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.status.neutral.fill,
      marginTop: 6,
      marginLeft: -19,
    },
    doneDot: { backgroundColor: colors.status.pass.fill },
    failedDot: { backgroundColor: colors.status.fail.fill },
    runningDot: { backgroundColor: colors.status.running.fill },
    waitingDot: { backgroundColor: colors.status.waiting.fill },
    stageInfo: { flex: 1, gap: 2 },
    stageName: { ...typography.subheading, color: colors.ink },
    stageState: { ...typography.caption, color: colors.muted, textTransform: "capitalize" },
    error: { ...typography.callout, color: colors.status.fail.fg },
  }),
);
