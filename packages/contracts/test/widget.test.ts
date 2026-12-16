import { describe, expect, it } from "vitest";
import {
  parseWidgetSnapshotV1,
  redactWidgetSnapshot,
  WIDGET_APP_GROUP_BASE,
  WIDGET_MAX_APPROVALS,
  WIDGET_MAX_SESSIONS,
  WIDGET_SNAPSHOT_MAX_BYTES,
  type WidgetSnapshotV1,
} from "../src/index.ts";

const updatedAt = "2026-04-01T12:34:56.789Z";
const approval = {
  approvalId: "a_1",
  runId: "r_1",
  title: "Private change",
  riskTier: "high",
  branch: "private/fix",
  requestedAt: updatedAt,
} as const;
const session = {
  sessionId: "s_1",
  title: "Private task",
  state: "waiting_input",
  branch: "private/task",
  runId: "r_2",
  lastActivityAt: updatedAt,
} as const;
const snapshot = {
  v: 1,
  updatedAt,
  sourceLabel: "Private host",
  hostId: "host-1",
  workspaceId: "ws-1",
  privacyRedacted: false,
  counts: { needsApproval: 10, runningSessions: 1, blocked: 0, todaySpendUsd: 1.25 },
  approvals: [approval],
  sessions: [session],
} satisfies WidgetSnapshotV1;

describe("widget snapshots", () => {
  it("accepts bounded lists independent of the aggregate counts", () => {
    expect(WIDGET_APP_GROUP_BASE).toBe("group.dev.agentrail.factory");
    const full = {
      ...snapshot,
      approvals: Array(5).fill(approval),
      sessions: Array(5).fill(session),
    };
    expect(parseWidgetSnapshotV1(full)).toEqual(full);
    expect(
      parseWidgetSnapshotV1({ ...full, approvals: Array(WIDGET_MAX_APPROVALS + 1).fill(approval) }),
    ).toBeUndefined();
    expect(
      parseWidgetSnapshotV1({ ...full, sessions: Array(WIDGET_MAX_SESSIONS + 1).fill(session) }),
    ).toBeUndefined();
  });

  it("validates every nested record before measuring the wire payload", () => {
    const getter = Object.defineProperty({ ...session }, "title", {
      get() {
        throw new Error("unexpected read");
      },
    });
    for (const change of [
      { v: 2 },
      { updatedAt: "2026-02-30T00:00:00Z" },
      { workspaceId: "../ws" },
      { hostId: undefined },
      { sourceLabel: " " },
      { privacyRedacted: 1 },
      { extra: true },
      { counts: { ...snapshot.counts, blocked: -1 } },
      { counts: { ...snapshot.counts, runningSessions: 1.5 } },
      { counts: { ...snapshot.counts, todaySpendUsd: Infinity } },
      { counts: { ...snapshot.counts, extra: 1 } },
      { approvals: [{ ...approval, riskTier: "unknown" }] },
      { approvals: [{ ...approval, runId: "bad" }] },
      { sessions: [{ ...session, state: "exited" }] },
      { sessions: [{ ...session, extra: true }] },
      { sessions: [getter] },
      { sessions: Array(1) },
      {
        sessions: Object.assign([session], {
          toJSON() {
            throw new Error("unexpected serialization");
          },
        }),
      },
    ])
      expect(parseWidgetSnapshotV1({ ...snapshot, ...change })).toBeUndefined();
  });

  it("measures UTF-8 JSON bytes at the inclusive size limit", () => {
    const large = {
      ...snapshot,
      approvals: Array(5).fill({ ...approval, title: "界".repeat(2000) }),
      sessions: [{ ...session, title: "" }],
    };
    const remaining =
      WIDGET_SNAPSHOT_MAX_BYTES - new TextEncoder().encode(JSON.stringify(large)).length;
    large.sessions[0] = { ...session, title: "a".repeat(remaining) };
    expect(parseWidgetSnapshotV1(large)).toEqual(large);
    large.sessions[0].title += "a";
    expect(parseWidgetSnapshotV1(large)).toBeUndefined();
  });

  it("redacts private text and spend idempotently, including on receipt", () => {
    const safe = redactWidgetSnapshot(snapshot);
    expect(safe.privacyRedacted).toBe(true);
    expect(safe.counts).toEqual({ needsApproval: 10, runningSessions: 1, blocked: 0 });
    expect(safe.approvals).toEqual([
      { ...approval, title: "Approval requested", branch: "Hidden" },
    ]);
    expect(safe.sessions).toEqual([{ ...session, title: "Active session", branch: "Hidden" }]);
    expect(JSON.stringify(safe).toLowerCase()).not.toContain("private");
    expect(redactWidgetSnapshot(safe)).toEqual(safe);
    expect(parseWidgetSnapshotV1({ ...snapshot, privacyRedacted: true })).toEqual(safe);
    expect(snapshot.counts.todaySpendUsd).toBe(1.25);
    expect(snapshot.approvals[0]?.title).toBe("Private change");
  });
});
