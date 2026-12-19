import {
  isBoundedText,
  isClosedArray,
  isId,
  isPlainClosedRecord,
  isRunId,
  isUtcTimestamp,
} from "./mobile.ts";

export const WIDGET_SNAPSHOT_MAX_BYTES = 32_768;
export const WIDGET_MAX_APPROVALS = 5;
export const WIDGET_MAX_SESSIONS = 5;
export const WIDGET_APP_GROUP_BASE = "group.dev.agentrail.factory";

export type WidgetRiskTier = "low" | "medium" | "high" | "unclassified";
export type WidgetSessionState = "running" | "verifying" | "waiting_input" | "idle";

export type WidgetApprovalItem = {
  approvalId: string;
  runId: string;
  title: string;
  riskTier: WidgetRiskTier;
  branch?: string;
  requestedAt?: string;
};

export type WidgetSessionItem = {
  sessionId: string;
  title: string;
  state: WidgetSessionState;
  runId?: string;
  branch?: string;
  lastActivityAt?: string;
};

export type WidgetSnapshotV1 = {
  v: 1;
  updatedAt: string;
  sourceLabel: string;
  workspaceId?: string;
  hostId?: string;
  privacyRedacted: boolean;
  counts: {
    needsApproval: number;
    runningSessions: number;
    blocked: number;
    todaySpendUsd?: number;
  };
  approvals: WidgetApprovalItem[];
  sessions: WidgetSessionItem[];
};

function isApproval(value: unknown): value is WidgetApprovalItem {
  if (
    !isPlainClosedRecord(
      value,
      ["approvalId", "runId", "title", "riskTier"],
      ["branch", "requestedAt"],
    )
  )
    return false;
  const { approvalId, runId, title, riskTier } = value;
  return (
    isId(approvalId) &&
    isRunId(runId) &&
    isBoundedText(title, 4096) &&
    (riskTier === "low" ||
      riskTier === "medium" ||
      riskTier === "high" ||
      riskTier === "unclassified") &&
    (!Object.hasOwn(value, "branch") || isBoundedText(value.branch, 512)) &&
    (!Object.hasOwn(value, "requestedAt") || isUtcTimestamp(value.requestedAt))
  );
}

function isSession(value: unknown): value is WidgetSessionItem {
  if (
    !isPlainClosedRecord(
      value,
      ["sessionId", "title", "state"],
      ["runId", "branch", "lastActivityAt"],
    )
  )
    return false;
  const { sessionId, title, state } = value;
  return (
    isId(sessionId) &&
    isBoundedText(title, 4096) &&
    (state === "running" ||
      state === "verifying" ||
      state === "waiting_input" ||
      state === "idle") &&
    (!Object.hasOwn(value, "runId") || isRunId(value.runId)) &&
    (!Object.hasOwn(value, "branch") || isBoundedText(value.branch, 512)) &&
    (!Object.hasOwn(value, "lastActivityAt") || isUtcTimestamp(value.lastActivityAt))
  );
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCounts(value: unknown): value is WidgetSnapshotV1["counts"] {
  if (
    !isPlainClosedRecord(value, ["needsApproval", "runningSessions", "blocked"], ["todaySpendUsd"])
  )
    return false;
  const { needsApproval, runningSessions, blocked, todaySpendUsd } = value;
  return (
    isCount(needsApproval) &&
    isCount(runningSessions) &&
    isCount(blocked) &&
    (!Object.hasOwn(value, "todaySpendUsd") ||
      (typeof todaySpendUsd === "number" && Number.isFinite(todaySpendUsd) && todaySpendUsd >= 0))
  );
}

function isSnapshot(value: unknown): value is WidgetSnapshotV1 {
  if (
    !isPlainClosedRecord(
      value,
      ["v", "updatedAt", "sourceLabel", "privacyRedacted", "counts", "approvals", "sessions"],
      ["workspaceId", "hostId"],
    )
  )
    return false;
  return (
    value.v === 1 &&
    isUtcTimestamp(value.updatedAt) &&
    isBoundedText(value.sourceLabel, 256) &&
    (!Object.hasOwn(value, "workspaceId") || isId(value.workspaceId)) &&
    (!Object.hasOwn(value, "hostId") || isId(value.hostId)) &&
    typeof value.privacyRedacted === "boolean" &&
    isCounts(value.counts) &&
    isClosedArray(value.approvals, WIDGET_MAX_APPROVALS, isApproval) &&
    isClosedArray(value.sessions, WIDGET_MAX_SESSIONS, isSession)
  );
}

export function parseWidgetSnapshotV1(value: unknown): WidgetSnapshotV1 | undefined {
  // Validate the full tree before serialization so untrusted getters and toJSON never run.
  if (!isSnapshot(value)) return;
  if (new TextEncoder().encode(JSON.stringify(value)).length > WIDGET_SNAPSHOT_MAX_BYTES) return;
  return value.privacyRedacted ? redactWidgetSnapshot(value) : value;
}

/** Preserve routing IDs and aggregate counts, even when labels must be hidden. */
export function redactWidgetSnapshot(snapshot: WidgetSnapshotV1): WidgetSnapshotV1 {
  const { needsApproval, runningSessions, blocked } = snapshot.counts;
  return {
    ...snapshot,
    sourceLabel: "Factory",
    privacyRedacted: true,
    counts: { needsApproval, runningSessions, blocked },
    approvals: snapshot.approvals.map((item) => ({
      ...item,
      title: "Approval requested",
      ...(item.branch === undefined ? {} : { branch: "Hidden" }),
    })),
    sessions: snapshot.sessions.map((item) => ({
      ...item,
      title: "Active session",
      ...(item.branch === undefined ? {} : { branch: "Hidden" }),
    })),
  };
}
