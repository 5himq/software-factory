import {
  type InboxItem,
  type InboxItemKind,
  isId,
  isRunId,
  isUtcTimestamp,
  MOBILE_URL_SCHEME,
  parseWidgetSnapshotV1,
  type RunStatus,
  type RunSummary,
  redactWidgetSnapshot,
  WIDGET_MAX_APPROVALS,
  WIDGET_MAX_SESSIONS,
  WIDGET_SNAPSHOT_MAX_BYTES,
  type WidgetApprovalItem,
  type WidgetSessionItem,
  type WidgetSessionState,
  type WidgetSnapshotV1,
} from "@agentrail/contracts";
import type { WidgetPrivacyMode } from "../model/preferences.ts";

/** A run as the widget reads it. The hosted read model carries no branch today. */
export type WidgetRunInput = RunSummary & { branch?: string };

export type WidgetSnapshotInput = {
  workspace: { id: string; name: string };
  inbox: readonly InboxItem[];
  runs: readonly WidgetRunInput[];
  /** Defaults to "redacted" (ADR-0031): titles stay hidden until the user opts in. */
  privacyMode?: WidgetPrivacyMode;
  todaySpendUsd?: number;
  now?: Date;
};

const TITLE_MAX = 4096;
const BRANCH_MAX = 512;
const LABEL_MAX = 256;

/** Most urgent first. A lower number sorts earlier. */
const URGENCY: Record<InboxItemKind, number> = {
  approval: 0,
  stale_approval: 1,
  override_request: 2,
  inconclusive: 3,
  question: 4,
  blocked: 5,
  returned: 6,
};

/** Runs that hold a live agent session. Finished and not-yet-started runs are left out. */
const SESSION_STATES: Partial<Record<RunStatus, WidgetSessionState>> = {
  provisioning: "running",
  running: "running",
  applying: "running",
  verifying_live: "running",
  rolling_back: "running",
  verifying: "verifying",
  awaiting_input: "waiting_input",
  paused: "idle",
  stalled: "idle",
};

const SESSION_ORDER: Record<WidgetSessionState, number> = {
  waiting_input: 0,
  running: 1,
  verifying: 2,
  idle: 3,
};

/** The exact link a widget row opens. Undefined when an id is not safe to put in a URL. */
export function widgetRunDeepLink(workspaceId: string, runId: string): string | undefined {
  if (!isId(workspaceId) || !isRunId(runId)) return;
  return `${MOBILE_URL_SCHEME}://workspaces/${workspaceId}/runs/${runId}`;
}

/** Trims and cuts a label without splitting a surrogate pair. Undefined when nothing is left. */
function label(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return;
  let text = value.trim();
  if (text.length > max) {
    const last = text.charCodeAt(max - 1);
    text = text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max).trimEnd();
  }
  return text.length > 0 ? text : undefined;
}

/** Normalizes any parseable timestamp to the UTC form the contract accepts. */
function utc(value: string | undefined): string | undefined {
  if (value === undefined) return;
  if (isUtcTimestamp(value)) return value;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function approvalId(item: InboxItem): string {
  if ("approval" in item && item.approval) return item.approval.approvalId;
  if ("stale" in item && item.stale) return item.stale.approvalId;
  if ("returned" in item && item.returned) return item.returned.approvalId;
  return item.id;
}

function isBlockedKind(kind: InboxItemKind): boolean {
  return kind === "blocked" || kind === "returned";
}

function toApproval(item: InboxItem): WidgetApprovalItem | undefined {
  const id = approvalId(item);
  if (!isId(id) || !isRunId(item.run.id)) return;
  const requestedAt = utc(item.since);
  return {
    approvalId: id,
    runId: item.run.id,
    title: label(item.title, TITLE_MAX) ?? "Approval requested",
    riskTier: item.riskTier ?? "unclassified",
    ...(requestedAt === undefined ? {} : { requestedAt }),
  };
}

function toSession(run: WidgetRunInput): WidgetSessionItem | undefined {
  const state = SESSION_STATES[run.status];
  if (!state || !isRunId(run.id)) return;
  const branch = label(run.branch, BRANCH_MAX);
  const lastActivityAt = utc(run.updatedAt);
  return {
    sessionId: run.id,
    runId: run.id,
    title: label(run.workItem.title, TITLE_MAX) ?? "Active session",
    state,
    ...(branch === undefined ? {} : { branch }),
    ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
  };
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** Drops list tails, longest list first, until the snapshot fits. Counts stay as they were. */
function fitToByteCap(snapshot: WidgetSnapshotV1): WidgetSnapshotV1 {
  const approvals = [...snapshot.approvals];
  const sessions = [...snapshot.sessions];
  let next = { ...snapshot, approvals, sessions };
  while (byteLength(next) > WIDGET_SNAPSHOT_MAX_BYTES && approvals.length + sessions.length > 0) {
    if (sessions.length >= approvals.length) sessions.pop();
    else approvals.pop();
    next = { ...snapshot, approvals, sessions };
  }
  return next;
}

/**
 * Builds the sanitized snapshot the app shares with the widget extension. It carries titles,
 * ids, states and counts only: never code, file names, prompts, comments or tokens.
 */
export function buildWidgetSnapshotFromState(
  input: WidgetSnapshotInput,
): WidgetSnapshotV1 | undefined {
  const { workspace, inbox, runs, todaySpendUsd } = input;
  if (!isId(workspace.id)) return;
  const redacted = input.privacyMode !== "standard";

  // Items another person has to act on don't need you.
  const mine = inbox.filter((item) => !("mine" in item && item.mine === false));
  const blocked = inbox.filter((item) => isBlockedKind(item.kind)).length;
  const approvals = [...mine]
    .sort(
      (a, b) =>
        URGENCY[a.kind] - URGENCY[b.kind] ||
        (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0),
    )
    .map(toApproval)
    .filter((item) => item !== undefined)
    .slice(0, WIDGET_MAX_APPROVALS);

  const allSessions = runs.map(toSession).filter((item) => item !== undefined);
  const runningSessions = allSessions.filter(
    ({ state }) => state === "running" || state === "verifying",
  ).length;
  const sessions = allSessions
    .sort(
      (a, b) =>
        SESSION_ORDER[a.state] - SESSION_ORDER[b.state] ||
        (Date.parse(b.lastActivityAt ?? "") || 0) - (Date.parse(a.lastActivityAt ?? "") || 0),
    )
    .slice(0, WIDGET_MAX_SESSIONS);

  const snapshot: WidgetSnapshotV1 = {
    v: 1,
    updatedAt: (input.now ?? new Date()).toISOString(),
    sourceLabel: label(workspace.name, LABEL_MAX) ?? "Factory",
    workspaceId: workspace.id,
    privacyRedacted: redacted,
    counts: {
      needsApproval: mine.filter((item) => !isBlockedKind(item.kind)).length,
      runningSessions,
      blocked,
      ...(typeof todaySpendUsd === "number" && Number.isFinite(todaySpendUsd) && todaySpendUsd >= 0
        ? { todaySpendUsd }
        : {}),
    },
    approvals,
    sessions,
  };
  return parseWidgetSnapshotV1(fitToByteCap(redacted ? redactWidgetSnapshot(snapshot) : snapshot));
}
