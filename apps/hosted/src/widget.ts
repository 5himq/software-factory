import {
  API_ROUTES,
  type InboxResponse,
  isId,
  isRunId,
  parseWidgetSnapshotV1,
  type RunsResponse,
  redactWidgetSnapshot,
  WIDGET_MAX_APPROVALS,
  WIDGET_MAX_SESSIONS,
  type WidgetSnapshotV1,
} from "@agentrail/contracts";
import { fail, now, type Workspace } from "./model.ts";

// Use the same per-viewer projections as the app, including restricted-run filtering.
export async function widgetSnapshot(
  w: Workspace,
  read: (path: string) => Promise<Response>,
  redacted: boolean,
) {
  const [inboxResponse, runsResponse] = await Promise.all([
    read(API_ROUTES.inbox),
    read(API_ROUTES.runs),
  ]);
  if (!inboxResponse.ok || !runsResponse.ok) fail(403, "Workspace data unavailable");
  const inbox = (await inboxResponse.json()) as InboxResponse;
  const runs = (await runsResponse.json()) as RunsResponse;
  const approvals = inbox
    .flatMap((item) => {
      if (item.kind !== "approval" && item.kind !== "stale_approval") return [];
      const approvalId =
        item.kind === "approval" ? item.approval.approvalId : item.stale.approvalId;
      return [{ item, approvalId }];
    })
    .sort(
      (a, b) =>
        Number(b.item.mine) - Number(a.item.mine) ||
        (a.item.deadline?.at ?? "~").localeCompare(b.item.deadline?.at ?? "~") ||
        a.item.since.localeCompare(b.item.since),
    );
  const sessions = runs
    .filter((r) => ["running", "verifying", "verifying_live", "awaiting_input"].includes(r.status))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const labels = new Map(runs.map((r) => [r.id, r.artifact?.git?.baseRef]));
  // Leave room for escaped JSON even with ten multi-byte titles and branches.
  const label = (s: string) => s.trim().slice(0, 180) || "Factory";
  function branch(id: string) {
    const ref = labels.get(id);
    return ref ? { branch: label(ref) } : {};
  }
  const snapshot: WidgetSnapshotV1 = {
    v: 1,
    updatedAt: now(),
    workspaceId: w.id,
    sourceLabel: label(w.name),
    privacyRedacted: false,
    counts: {
      needsApproval: approvals.length,
      runningSessions: sessions.length,
      blocked: runs.filter((r) => r.status === "blocked" || r.status === "stalled").length,
    },
    approvals: approvals
      .filter(({ item, approvalId }) => isId(approvalId) && isRunId(item.run.id))
      .slice(0, WIDGET_MAX_APPROVALS)
      .map(({ item, approvalId }) => ({
        approvalId,
        runId: item.run.id,
        title: label(item.workItem.title),
        riskTier: item.riskTier ?? "unclassified",
        requestedAt: item.since,
        ...branch(item.run.id),
      })),
    sessions: sessions
      .filter((r) => isRunId(r.id))
      .slice(0, WIDGET_MAX_SESSIONS)
      .map((r) => ({
        sessionId: r.id,
        runId: r.id,
        title: label(r.workItem.title),
        lastActivityAt: r.updatedAt,
        ...branch(r.id),
        state:
          r.status === "awaiting_input"
            ? "waiting_input"
            : r.status === "running"
              ? "running"
              : "verifying",
      })),
  };
  const checked = parseWidgetSnapshotV1(redacted ? redactWidgetSnapshot(snapshot) : snapshot);
  if (!checked) fail(500, "Invalid widget snapshot");
  return Response.json(checked);
}
