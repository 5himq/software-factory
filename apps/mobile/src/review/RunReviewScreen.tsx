import type { RiskTier, RunStatus } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  AppState,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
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
import { DecisionActions } from "./DecisionActions.tsx";
import { DiffViewer } from "./DiffViewer.tsx";
import { authenticateOverride, GateActions } from "./GateActions.tsx";
import { GateEvidenceList } from "./GateEvidenceList.tsx";
import { canOperate } from "./model.ts";
import { RunActivity } from "./RunActivity.tsx";

const tabs = ["Decision", "Diff", "Gates", "Plan", "Activity"] as const;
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
  const [tab, setTab] = useState<(typeof tabs)[number]>("Decision");
  const [draftState, setDraftState] = useState<{
    key: string;
    values: Partial<Record<ReviewDecision, string>>;
  }>({ key: "", values: {} });
  const { role, client, serverOrigin, deviceSessionId, workspaceId, openWebUrl } = runtime;
  const controller = useMemo(
    () =>
      createRunReviewController({
        runId,
        client,
        role,
        authenticateOverride,
        serverOrigin,
        deviceSessionId,
        ...(workspaceId ? { workspaceId } : {}),
      }),
    [runId, role, client, serverOrigin, deviceSessionId, workspaceId],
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
        } else if (next === "background") {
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
      controller.markDiffViewed(approvalId ?? "", hash);
    },
    [controller, approvalId],
  );

  const run = detail?.run;
  const stale = approvalState?.mode === "stale";
  const risk = run?.riskTier;
  const gates = detail?.evidence[0]?.gates ?? [];
  const previewsAvailable = !stale && !state.loading;
  const operator = canOperate(role);
  const canDecide =
    approvalState?.canApprove ||
    approvalState?.canRequestChanges ||
    approvalState?.mode === "require_diff";
  const canGuide = operator && (run?.status === "running" || run?.status === "blocked");
  const plan = tab === "Plan";
  const artifacts = state.artifacts.filter((a) => (a.type === "text/spec") === plan);
  const comments = plan ? state.planComments : state.diffComments;

  return (
    <SafeAreaView style={styles.screen} edges={["bottom", "left", "right"]}>
      <View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ padding: 8, gap: 6 }}
        >
          {tabs.map((t) => {
            const count =
              t === "Diff"
                ? state.diffComments.length
                : t === "Plan"
                  ? state.planComments.length
                  : 0;
            return (
              <Button
                key={t}
                label={t + (count ? ` · ${count}` : "")}
                variant={tab === t ? "primary" : "ghost"}
                onPress={() => setTab(t)}
              />
            );
          })}
        </ScrollView>
      </View>
      <ScrollView
        key={tab}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={state.loading}
            enabled={!state.submitting}
            onRefresh={() => {
              if (!state.submitting) void controller.reload();
            }}
          />
        }
      >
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
              {tab === "Decision" && detail.workItem?.body && (
                <Text {...dynamicTypeProps("body")} selectable style={styles.body}>
                  {detail.workItem.body}
                </Text>
              )}
              {tab === "Decision" && run.detail && (
                <Text {...dynamicTypeProps("callout")} style={styles.body}>
                  {run.detail}
                </Text>
              )}
            </View>

            {tab === "Decision" && previewsAvailable && (
              <DecisionActions
                key={detail.question?.questionId ?? run.status}
                controller={controller}
                detail={detail}
                operator={operator && !state.loadError}
              />
            )}
            {tab === "Decision" && (approval || run.approvals) && (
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

            {tab === "Activity" && run.stages.length > 0 && (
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
                {tab === "Activity" && (
                  <RunActivity detail={detail} runtime={runtime} controller={controller} />
                )}
                {tab === "Gates" && (
                  <GateEvidenceList
                    gates={gates}
                    loadLog={controller.loadGateLog}
                    actions={(gate) =>
                      operator &&
                      !state.loadError && (
                        <GateActions gate={gate} run={run} controller={controller} />
                      )
                    }
                  />
                )}
                {(tab === "Diff" || plan) && (
                  <>
                    {!artifacts.length && (
                      <Text style={styles.body}>No {plan ? "plan" : "diff"} available.</Text>
                    )}
                    {comments.map((c, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: Duplicate drafts can be removed independently.
                      <Card key={i}>
                        <Text style={styles.body}>
                          {"path" in c ? c.path : "Plan"} · {"side" in c ? c.side : ""} line{" "}
                          {c.line}
                        </Text>
                        <Text style={styles.stageName}>{"body" in c ? c.body : c.text}</Text>
                        <Button
                          label="Remove comment"
                          disabled={state.submitting}
                          variant="ghost"
                          onPress={() => controller.removeComment(plan ? "plan" : "diff", i)}
                        />
                      </Card>
                    ))}
                    {!plan && canGuide && comments.length > 0 && (
                      <Button
                        label="Send as guidance"
                        variant="secondary"
                        onPress={() => setTab("Decision")}
                      />
                    )}
                    {plan &&
                      approval?.decisions
                        .flatMap((d) => d.comments ?? [])
                        .map((c, i) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: Recorded comments may repeat.
                          <Text key={i} style={styles.body}>
                            Line {c.line} · {c.text}
                          </Text>
                        ))}
                    {artifacts.map(({ name, hash, type }) => {
                      const bound = approval?.bindsTo.some((b) => b.hash === hash);
                      const diff =
                        type === "text/diff" || type === "git/change" || name === "change";
                      const editable = (canDecide && bound) || (diff && canGuide);
                      return (
                        <DiffViewer
                          key={hash}
                          artifactHash={hash}
                          artifactName={plan ? "Plan" : name}
                          isDiff={diff}
                          loadDiff={controller.loadDiff}
                          onDiffViewed={markViewed}
                          comment={
                            editable && (diff || plan)
                              ? (line, body, anchor) =>
                                  anchor
                                    ? controller.addDiffComment({
                                        ...anchor,
                                        body,
                                        artifactHash: hash,
                                      })
                                    : plan && controller.addPlanComment(hash, line, body)
                              : undefined
                          }
                        />
                      );
                    })}
                  </>
                )}
              </View>
            )}
          </>
        )}
      </ScrollView>
      <ApprovalBar
        key={draftKey}
        diffCount={state.diffComments.length}
        planCount={state.planComments.length}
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
