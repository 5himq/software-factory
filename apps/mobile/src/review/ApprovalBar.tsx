import type { ClientError, Result } from "@agentrail/sdk";
import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from "react-native";
import type { MobileApprovalState } from "../model/approval.ts";
import { Button, NativeSheet, StatusPill } from "../ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  radii,
  spacing,
  typography,
  useMobileStyles,
} from "../ui/theme.ts";
import type { ReviewDecision } from "./controller.ts";

interface ApprovalBarProps {
  diffCount: number;
  planCount: number;
  approvalState?: MobileApprovalState | undefined;
  refusal?: ClientError | undefined;
  submitting: boolean;
  requiresApprovalComment: boolean;
  drafts: Partial<Record<ReviewDecision, string>>;
  setDraft: (decision: ReviewDecision, value: string) => void;
  reload: () => Promise<void>;
  submit: (decision: ReviewDecision, comment?: string) => Promise<Result<{ ok: true }>>;
  openWebUrl: (url: string) => Promise<unknown>;
}

const labels = { approve: "Approve", request_changes: "Request changes", reject: "Reject" };
const decisionFlags = {
  approve: "canApprove",
  request_changes: "canRequestChanges",
  reject: "canReject",
} as const;

function refusalText(refusal: ClientError) {
  switch (refusal.code) {
    case "separation_of_duties":
      return "Separation of duties prevents you from deciding this approval.";
    case "channel_not_allowed":
      return "The server requires a different approval channel. Continue in the web app.";
    case "already_decided":
      return "This approval already has your decision or is closed.";
    case "reason_required":
      return "A written reason is required. Enter or expand your comment and try again.";
    default:
      return refusal.message;
  }
}

export function ApprovalBar({
  approvalState,
  diffCount,
  planCount,
  refusal,
  submitting,
  requiresApprovalComment,
  drafts,
  setDraft,
  reload,
  submit,
  openWebUrl,
}: ApprovalBarProps) {
  const { colors, styles } = useMobileStyles(reviewStyles);
  const [decision, setDecision] = useState<ReviewDecision>();
  const [browserError, setBrowserError] = useState(false);
  if (!approvalState) return null;

  if (approvalState.mode === "stale")
    return (
      <View style={[styles.bar, styles.stale]}>
        <StatusPill status="stale" label="Stale revision" compact />
        <Text
          {...dynamicTypeProps("callout")}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={styles.warning}
        >
          {refusal?.code === "event_stream_unavailable"
            ? "Live updates stopped. Reload the review."
            : "Artifact updated — reload diff"}
        </Text>
        <Button
          label="Reload review"
          icon="refresh"
          variant="primary"
          disabled={submitting}
          fullWidth
          onPress={() => {
            setDecision(undefined);
            void reload();
          }}
        />
      </View>
    );

  if (approvalState.mode === "web_only")
    return (
      <View style={styles.bar}>
        <Text
          {...dynamicTypeProps("callout")}
          accessibilityLiveRegion="polite"
          style={refusal ? styles.error : styles.body}
        >
          {refusal ? refusalText(refusal) : approvalState.reason}
        </Text>
        {approvalState.webHandoffUrl && (
          <Button
            label="Review & Approve in Web App"
            variant="primary"
            disabled={submitting}
            fullWidth
            onPress={() => {
              const url = approvalState.webHandoffUrl;
              if (!url) return;
              setBrowserError(false);
              void openWebUrl(url).catch(() => setBrowserError(true));
            }}
          />
        )}
        {browserError && (
          <Text
            {...dynamicTypeProps("callout")}
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={styles.error}
          >
            Could not open the web app. Try again.
          </Text>
        )}
      </View>
    );

  function openComment(next: ReviewDecision) {
    setDecision(next);
  }

  function closeComment() {
    if (decision) setDraft(decision, "");
    setDecision(undefined);
  }

  const decisionsAllowed =
    approvalState.canApprove || approvalState.canRequestChanges || approvalState.canReject;
  const comment = decision ? (drafts[decision] ?? "") : "";
  const batch = [
    diffCount && `${diffCount} diff comments`,
    planCount && `${planCount} plan comments`,
  ]
    .filter(Boolean)
    .join(" and ");
  const sheetVisible = Boolean(decision && approvalState[decisionFlags[decision]]);

  return (
    <View style={styles.bar}>
      {approvalState.mode === "require_diff" && (
        <Text {...dynamicTypeProps("callout")} style={styles.body}>
          Open diff to unlock Approve. Review each bound artifact.
        </Text>
      )}
      {approvalState.mode === "not_eligible" && !refusal && (
        <Text {...dynamicTypeProps("callout")} accessibilityLiveRegion="polite" style={styles.body}>
          {approvalState.reason}
        </Text>
      )}
      {refusal && (
        <Text
          {...dynamicTypeProps("callout")}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={styles.error}
        >
          {refusalText(refusal)}
        </Text>
      )}
      {!!batch && decisionsAllowed && (
        <Text style={styles.body}>Approve or request changes to send {batch}.</Text>
      )}
      {decisionsAllowed && (
        <View style={styles.actions}>
          {(approvalState.canApprove || approvalState.mode === "require_diff") && (
            <Button
              label="Approve"
              variant="primary"
              disabled={!approvalState.canApprove || submitting}
              onPress={() => {
                if (requiresApprovalComment || batch) openComment("approve");
                else void submit("approve");
              }}
              style={styles.actionButton}
            />
          )}
          {approvalState.canRequestChanges && (
            <Button
              label="Request changes"
              variant="secondary"
              disabled={submitting}
              onPress={() => openComment("request_changes")}
              style={styles.actionButton}
            />
          )}
          {approvalState.canReject && (
            <Button
              label="Reject"
              variant="destructive"
              disabled={submitting}
              onPress={() => openComment("reject")}
              style={styles.actionButton}
            />
          )}
        </View>
      )}
      {submitting && (
        <ActivityIndicator color={colors.accent} accessibilityLabel="Submitting decision" />
      )}
      {decision ? (
        <NativeSheet
          visible={sheetVisible}
          title={labels[decision]}
          subtitle={
            batch && decision !== "reject"
              ? `${labels[decision]} and include ${batch}`
              : "A written reason is recorded with your decision."
          }
          closeLabel="Cancel"
          dismissDisabled={submitting}
          onClose={closeComment}
        >
          <TextInput
            accessibilityLabel="Decision comment"
            placeholder="Explain your decision"
            placeholderTextColor={colors.placeholder}
            multiline
            autoFocus
            editable={!submitting}
            value={comment}
            onChangeText={(value) => setDraft(decision, value)}
            style={styles.input}
          />
          {refusal && (
            <Text
              {...dynamicTypeProps("callout")}
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              style={styles.error}
            >
              {refusalText(refusal)}
            </Text>
          )}
          <Button
            label={
              submitting
                ? "Sending…"
                : batch && decision !== "reject"
                  ? `Send ${batch}`
                  : labels[decision]
            }
            variant={decision === "reject" ? "destructive" : "primary"}
            loading={submitting}
            disabled={
              submitting || ((decision !== "approve" || requiresApprovalComment) && !comment.trim())
            }
            fullWidth
            onPress={() => {
              void submit(decision, comment).then((result) => {
                if (result.ok) closeComment();
              });
            }}
          />
        </NativeSheet>
      ) : null}
    </View>
  );
}

const reviewStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    bar: {
      backgroundColor: colors.surface,
      borderTopWidth: 1,
      borderColor: colors.border,
      padding: spacing[12],
      gap: spacing[8],
    },
    stale: {
      backgroundColor: colors.status.stale.bg,
      borderColor: colors.status.stale.fg,
    },
    body: { ...typography.callout, color: colors.muted },
    warning: { ...typography.subheading, color: colors.status.stale.fg },
    error: { ...typography.callout, color: colors.status.fail.fg },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing[8] },
    actionButton: { flexGrow: 1 },
    input: {
      ...typography.body,
      minHeight: 120,
      color: colors.ink,
      backgroundColor: colors.sunken,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: radii.mobile.lg,
      padding: spacing[12],
      textAlignVertical: "top",
    },
  }),
);
