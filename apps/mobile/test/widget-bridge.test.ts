import { readdirSync, readFileSync } from "node:fs";
import {
  type InboxItem,
  type InboxItemKind,
  parseMobileRunLink,
  parseWidgetSnapshotV1,
  type RunStatus,
  type RunSummary,
  WIDGET_SNAPSHOT_MAX_BYTES,
  type WidgetSnapshotV1,
} from "@agentrail/contracts";
import { generateSwiftTokens } from "@agentrail/design-tokens";
import { describe, expect, it } from "vitest";
import type { AgentRailWidgetBridgeNativeModule } from "../modules/widget-bridge/src/index.ts";
import {
  createWidgetBridge,
  createWidgetSyncController,
  type WidgetBridge,
} from "../src/widgets/controller.ts";
import { createWidgetInboxFeed, type WidgetFeedData } from "../src/widgets/feed.ts";
import { toLiveActivityRun } from "../src/widgets/live-activity.ts";
import {
  buildWidgetSnapshotFromState,
  widgetRunDeepLink,
} from "../src/widgets/snapshot-builder.ts";

const workspace = { id: "ws_alpha", name: "Acme Platform" };
const now = new Date("2026-12-16T10:00:00.000Z");

function item(id: string, kind: InboxItemKind, extra: Record<string, unknown> = {}): InboxItem {
  return {
    id: `in_${id}`,
    kind,
    title: `Secret title ${id}`,
    run: { id: `r_${id}`, status: "awaiting_approval" },
    since: "2026-12-16T09:00:00.000Z",
    mine: true,
    ...(kind === "approval" ? { approval: { approvalId: `ap_${id}` } } : {}),
    ...extra,
  } as unknown as InboxItem;
}

function run(id: string, status: RunStatus, extra: Record<string, unknown> = {}): RunSummary {
  return {
    id: `r_${id}`,
    status,
    workItem: { id: `wi_${id}`, title: `Secret work ${id}` },
    stages: [],
    gates: { total: 4, passed: 3 },
    riskTier: "medium",
    createdAt: "2026-12-16T09:00:00.000Z",
    updatedAt: "2026-12-16T09:30:00.000Z",
    ...extra,
  } as unknown as RunSummary;
}

function build(
  input: Partial<Parameters<typeof buildWidgetSnapshotFromState>[0]> = {},
): WidgetSnapshotV1 {
  const snapshot = buildWidgetSnapshotFromState({
    workspace,
    inbox: [],
    runs: [],
    now,
    ...input,
  });
  if (!snapshot) throw new Error("Expected a snapshot");
  return snapshot;
}

describe("buildWidgetSnapshotFromState", () => {
  it("lists the most urgent items first, then the longest waiting", () => {
    const snapshot = build({
      inbox: [
        item("q", "question"),
        item("b", "blocked"),
        item("new", "approval", { since: "2026-12-16T09:30:00.000Z" }),
        item("stale", "stale_approval"),
        item("old", "approval", { since: "2026-12-16T08:00:00.000Z" }),
      ],
    });
    expect(snapshot.approvals.map(({ runId }) => runId)).toEqual([
      "r_old",
      "r_new",
      "r_stale",
      "r_q",
      "r_b",
    ]);
    expect(snapshot.approvals[0]?.approvalId).toBe("ap_old");
    expect(snapshot.approvals[0]?.riskTier).toBe("unclassified");
  });

  it("caps both lists at five and keeps the full counts", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    const snapshot = build({
      inbox: ids.map((id) => item(id, "approval")),
      runs: ids.map((id) => run(`s${id}`, "running")),
    });
    expect(snapshot.approvals).toHaveLength(5);
    expect(snapshot.sessions).toHaveLength(5);
    expect(snapshot.counts).toEqual({ needsApproval: 7, runningSessions: 7, blocked: 0 });
  });

  it("counts blocked work apart and leaves out what others must act on", () => {
    const snapshot = build({
      inbox: [
        item("a", "approval", { mine: false }),
        item("b", "blocked"),
        item("c", "returned"),
        item("d", "question"),
      ],
      runs: [
        run("v", "verifying"),
        run("w", "awaiting_input"),
        run("x", "succeeded"),
        run("y", "queued"),
      ],
    });
    expect(snapshot.counts).toEqual({ needsApproval: 1, runningSessions: 1, blocked: 2 });
    expect(snapshot.approvals.map(({ runId }) => runId)).toEqual(["r_d", "r_b", "r_c"]);
    expect(snapshot.sessions.map(({ state }) => state)).toEqual(["waiting_input", "verifying"]);
  });

  it("gives every row an exact run link", () => {
    const snapshot = build({ inbox: [item("a", "approval")] });
    const link = widgetRunDeepLink(snapshot.workspaceId ?? "", snapshot.approvals[0]?.runId ?? "");
    expect(link).toBe("dev.agentrail.factory://workspaces/ws_alpha/runs/r_a");
    expect(parseMobileRunLink(link ?? "", "https://factory.example")).toEqual({
      workspaceId: "ws_alpha",
      runId: "r_a",
    });
    expect(widgetRunDeepLink("ws_alpha", "../x")).toBeUndefined();
  });

  it("hides titles, branches and the workspace name by default", () => {
    const snapshot = build({
      inbox: [item("a", "approval")],
      runs: [{ ...run("s", "running"), branch: "feature/secret-branch" }],
      todaySpendUsd: 12.5,
    });
    expect(snapshot.privacyRedacted).toBe(true);
    expect(snapshot.sourceLabel).toBe("Factory");
    expect(snapshot.approvals[0]?.title).toBe("Approval requested");
    expect(snapshot.sessions[0]?.title).toBe("Active session");
    expect(snapshot.sessions[0]?.branch).toBe("Hidden");
    expect(snapshot.counts.todaySpendUsd).toBeUndefined();
    expect(JSON.stringify(snapshot).toLowerCase()).not.toContain("secret");
    expect(JSON.stringify(snapshot)).not.toContain("Acme");
  });

  it("keeps titles once the user opts in", () => {
    const snapshot = build({
      privacyMode: "standard",
      inbox: [item("a", "approval", { riskTier: "high" })],
      runs: [{ ...run("s", "running"), branch: "feature/widgets" }],
      todaySpendUsd: 12.5,
    });
    expect(snapshot.sourceLabel).toBe("Acme Platform");
    expect(snapshot.approvals[0]).toMatchObject({ title: "Secret title a", riskTier: "high" });
    expect(snapshot.sessions[0]).toMatchObject({
      title: "Secret work s",
      branch: "feature/widgets",
    });
    expect(snapshot.counts.todaySpendUsd).toBe(12.5);
    expect(parseWidgetSnapshotV1(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  });

  it("trims list tails to stay under the byte cap", () => {
    const long = "é".repeat(5000);
    const ids = ["a", "b", "c", "d", "e"];
    const snapshot = build({
      privacyMode: "standard",
      inbox: ids.map((id) => item(id, "approval", { title: long })),
      runs: ids.map((id) =>
        run(`s${id}`, "running", { workItem: { id: `wi_${id}`, title: long } }),
      ),
    });
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot)).length;
    expect(bytes).toBeLessThanOrEqual(WIDGET_SNAPSHOT_MAX_BYTES);
    expect(snapshot.approvals[0]?.runId).toBe("r_a");
    expect(snapshot.approvals.length).toBeGreaterThan(0);
    expect(snapshot.sessions.length).toBeGreaterThan(0);
    expect(snapshot.approvals.length + snapshot.sessions.length).toBeLessThan(10);
    expect(snapshot.counts.needsApproval).toBe(5);
  });

  it("skips ids that are unsafe in a link and refuses an unsafe workspace", () => {
    const snapshot = build({
      inbox: [item("a", "approval", { run: { id: "not-a-run", status: "running" } })],
    });
    expect(snapshot.approvals).toEqual([]);
    expect(
      buildWidgetSnapshotFromState({ workspace: { id: "a/b", name: "x" }, inbox: [], runs: [] }),
    ).toBeUndefined();
  });
});

function fakeBridge(overrides: Partial<WidgetBridge> = {}) {
  const calls: string[] = [];
  const written: string[] = [];
  let next = 0;
  const bridge: WidgetBridge = {
    async writeSnapshot(json) {
      calls.push("write");
      written.push(json);
    },
    async reloadTimelines() {
      calls.push("reload");
    },
    async clearSnapshot() {
      calls.push("clear");
    },
    async setWidgetToken() {
      calls.push("token");
    },
    async startLiveActivity(run) {
      calls.push(`start:${run.runId}`);
      return { activityId: `activity_${++next}`, pushTokenHex: "0a".repeat(16) };
    },
    async updateLiveActivity(id, state) {
      calls.push(`update:${id}:${state.gatesPassed}`);
    },
    async endLiveActivity(id) {
      calls.push(`end:${id}`);
    },
    async endAllLiveActivities() {
      calls.push("end-all");
    },
    async listLiveActivities() {
      return [{ activityId: "activity_old", runId: "r_old", workspaceId: workspace.id }];
    },
    ...overrides,
  };
  return { bridge, calls, written };
}

function fakeTimers() {
  const timers = new Map<number, () => void>();
  let id = 0;
  let time = 0;
  return {
    options: {
      now: () => time,
      setTimer(run: () => void, ms: number) {
        expect(ms).toBe(1500);
        timers.set(++id, run);
        return id;
      },
      clearTimer(timer: unknown) {
        timers.delete(timer as number);
      },
    },
    fire() {
      for (const [key, run] of [...timers]) {
        timers.delete(key);
        run();
      }
    },
    advance(ms: number) {
      time += ms;
    },
    get size() {
      return timers.size;
    },
  };
}

const activity = (id: string, status: RunStatus = "running", passed = 1) => ({
  ...toLiveActivityRun(run(id, status), { workspaceId: workspace.id, privacyMode: "redacted" }),
  gatesPassed: passed,
});

describe("createWidgetSyncController", () => {
  it("writes the latest snapshot once per debounce window", async () => {
    const { bridge, calls, written } = fakeBridge();
    const timers = fakeTimers();
    const sync = createWidgetSyncController({ bridge, ...timers.options });
    sync.update(build({ inbox: [item("a", "approval")] }));
    sync.update(build({ inbox: [item("a", "approval"), item("b", "approval")] }));
    expect(timers.size).toBe(1);
    expect(calls).toEqual([]);
    timers.fire();
    await sync.flush();
    expect(calls).toEqual(["write", "reload"]);
    expect(JSON.parse(written[0] ?? "").counts.needsApproval).toBe(2);
  });

  it("skips an unchanged snapshot until it is old enough to refresh", async () => {
    const { bridge, written } = fakeBridge();
    const timers = fakeTimers();
    const sync = createWidgetSyncController({ bridge, ...timers.options });
    sync.update(build());
    await sync.flush();
    sync.update(build({ now: new Date("2026-12-16T10:00:05.000Z") }));
    await sync.flush();
    expect(written).toHaveLength(1);
    timers.advance(5 * 60_000);
    sync.update(build({ now: new Date("2026-12-16T10:05:05.000Z") }));
    await sync.flush();
    expect(written).toHaveLength(2);
  });

  it("starts, updates and ends a followed run's activity", async () => {
    const { bridge, calls } = fakeBridge();
    const sync = createWidgetSyncController({ bridge });
    await sync.updateFollowedRun(activity("a"));
    expect(calls).toEqual([]);
    expect(await sync.followRun(activity("a"))).toEqual({
      ok: true,
      value: { activityId: "activity_1", pushTokenHex: "0a".repeat(16) },
    });
    await sync.updateFollowedRun(activity("a"));
    await sync.updateFollowedRun(activity("a", "running", 2));
    await sync.updateFollowedRun(activity("a", "succeeded", 4));
    expect(calls).toEqual([
      "start:r_a",
      "update:activity_1:2",
      "update:activity_1:4",
      "end:activity_1",
    ]);
    expect(sync.isFollowing("r_a")).toBe(false);
  });

  it("unfollows, restores earlier activities and ends them all", async () => {
    const { bridge, calls } = fakeBridge();
    const sync = createWidgetSyncController({ bridge });
    await sync.restoreActivities();
    expect(sync.followedRunIds()).toEqual(["r_old"]);
    await sync.followRun(activity("a"));
    await sync.unfollowRun("r_a");
    await sync.endAllActivities();
    expect(calls).toEqual(["start:r_a", "end:activity_1", "end-all"]);
    expect(sync.followedRunIds()).toEqual([]);
    expect(await sync.followRun(activity("done", "failed"))).toEqual({
      ok: false,
      error: "run_finished",
    });
  });

  it("wipes everything on sign-out and drops a pending write", async () => {
    const { bridge, calls } = fakeBridge();
    const timers = fakeTimers();
    const sync = createWidgetSyncController({ bridge, ...timers.options });
    await sync.followRun(activity("a"));
    sync.update(build({ inbox: [item("a", "approval")] }));
    expect(await sync.clearAll()).toEqual({ ok: true, value: undefined });
    timers.fire();
    await sync.flush();
    expect(calls).toEqual(["start:r_a", "clear", "end-all", "reload"]);
    expect(sync.followedRunIds()).toEqual([]);
  });

  it("wipes after an activity that was still starting, and does not keep it", async () => {
    let release = () => {};
    const { bridge, calls } = fakeBridge({
      async startLiveActivity() {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        calls.push("started");
        return { activityId: "activity_late" };
      },
    });
    const sync = createWidgetSyncController({ bridge });
    const following = sync.followRun(activity("a"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const wiped = sync.clearAll();
    release();
    expect(await following).toEqual({ ok: false, error: "superseded" });
    await wiped;
    expect(calls).toEqual(["started", "clear", "end-all", "reload"]);
    expect(sync.followedRunIds()).toEqual([]);
  });

  it("runs every wipe step even when one fails, and says so", async () => {
    const { bridge, calls } = fakeBridge({
      async clearSnapshot() {
        throw new Error("keychain unavailable");
      },
    });
    const sync = createWidgetSyncController({ bridge });
    expect(await sync.clearAll()).toEqual({ ok: false, error: "keychain unavailable" });
    expect(calls).toEqual(["end-all", "reload"]);
  });

  it("drops the snapshot on a workspace change but keeps followed runs", async () => {
    const { bridge, calls } = fakeBridge();
    const sync = createWidgetSyncController({ bridge });
    await sync.followRun(activity("a"));
    await sync.resetWorkspace();
    expect(calls).toEqual(["start:r_a", "clear", "reload"]);
    expect(sync.isFollowing("r_a")).toBe(true);
  });
});

describe("toLiveActivityRun", () => {
  it("withholds the title unless the user opted in", () => {
    const summary = run("a", "awaiting_approval");
    const hidden = toLiveActivityRun(summary, { workspaceId: "ws", privacyMode: "redacted" });
    expect(hidden).toMatchObject({
      title: "Factory run",
      redacted: true,
      stage: "approve",
      needsApproval: true,
      harness: "Agent",
      gatesPassed: 3,
      gatesTotal: 4,
    });
    const shown = toLiveActivityRun(summary, { workspaceId: "ws", privacyMode: "standard" });
    expect(shown.title).toBe("Secret work a");
  });

  it("places a run on the stage rail", () => {
    const stage = (status: RunStatus, kind: string, id: string) =>
      toLiveActivityRun(
        run("a", status, { stages: [{ id, kind, state: "running" }], currentStage: id }),
        { workspaceId: "ws", privacyMode: "redacted" },
      ).stage;
    expect(stage("running", "agent", "plan")).toBe("plan");
    expect(stage("running", "agent", "build")).toBe("code");
    expect(stage("running", "gate", "checks")).toBe("verify");
    expect(stage("blocked", "approval", "review")).toBe("approve");
  });
});

describe("createWidgetBridge", () => {
  it("does nothing without the native module", async () => {
    const sync = createWidgetSyncController({ bridge: createWidgetBridge(null, "group.test") });
    expect(await sync.clearAll()).toEqual({ ok: true, value: undefined });
    expect(await sync.followRun(activity("a"))).toEqual({
      ok: false,
      error: "live_activities_unavailable",
    });
  });

  it("passes the app group and epoch seconds to the native module", async () => {
    const calls: unknown[][] = [];
    const record =
      (name: string, result?: unknown) =>
      async (...args: unknown[]) => {
        calls.push([name, ...args]);
        return result;
      };
    const bridge = createWidgetBridge(
      {
        writeSnapshot: record("write"),
        clearSnapshot: record("clear"),
        setWidgetToken: record("token"),
        startLiveActivity: record("start", { activityId: "a1", pushTokenHex: null }),
      } as unknown as AgentRailWidgetBridgeNativeModule,
      "group.test",
    );
    await bridge.writeSnapshot("{}");
    await bridge.clearSnapshot();
    await bridge.setWidgetToken({
      token: "test-token-widget",
      serverOrigin: "https://factory.example",
      workspaceId: "ws",
    });
    expect(await bridge.startLiveActivity(activity("a"))).toEqual({ activityId: "a1" });
    expect(calls.slice(0, 3)).toEqual([
      ["write", "{}", "group.test"],
      ["clear", "group.test"],
      ["token", "test-token-widget", "https://factory.example", "ws", "group.test"],
    ]);
    expect(calls[3]?.[1]).toMatchObject({
      elapsedOrigin: Date.parse("2026-12-16T09:00:00.000Z") / 1000,
      redacted: true,
    });
  });
});

describe("createWidgetInboxFeed", () => {
  it("reports only loaded data, with finished runs included", async () => {
    const seen: WidgetFeedData[] = [];
    const feed = createWidgetInboxFeed((data) => seen.push(data));
    const client = {
      async listInbox() {
        return { ok: true as const, value: [item("a", "approval")] };
      },
      async listRuns() {
        return { ok: true as const, value: [run("done", "succeeded")] };
      },
      async *streamEvents() {},
    };
    await feed.setWorkspace("ws_alpha", client);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.runs.map(({ id }) => id)).toEqual(["r_done"]);
    expect(seen[0]?.inbox.map(({ id }) => id)).toEqual(["in_a"]);
    await feed.setWorkspace(null, null);
    expect(seen).toHaveLength(1);
  });

  it("stays silent when the workspace can't be loaded", async () => {
    const seen: WidgetFeedData[] = [];
    const feed = createWidgetInboxFeed((data) => seen.push(data));
    await feed.setWorkspace("ws_alpha", {
      async listInbox() {
        return { ok: false as const, error: { message: "offline" } };
      },
      async listRuns() {
        return { ok: true as const, value: [] };
      },
      async *streamEvents() {},
    });
    expect(seen).toEqual([]);
  });
});

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the Swift sources", () => {
  const models = source("targets/widget/_shared/WidgetModels.swift");
  const storage = source("modules/widget-bridge/ios/WidgetSharedStorage.swift");

  it("has design tokens generated from the design-token package", () => {
    expect(source("targets/widget/AgentRailTokens.swift")).toBe(generateSwiftTokens());
  });

  it("declares the same activity attributes in the app and the extension", () => {
    expect(source("targets/widget/FactoryRunActivityAttributes.swift")).toBe(
      source("modules/widget-bridge/ios/FactoryRunActivityAttributes.swift"),
    );
  });

  it("uses the same storage names on both sides", () => {
    for (const name of [
      "agentrail_widget_snapshot_v1",
      "agentrail_widget_redacted_v1",
      "agentrail_widget_filter_v1",
      "dev.agentrail.factory.widget",
      "widget-token",
      "FactoryPulseWidget",
    ]) {
      expect(models).toContain(`"${name}"`);
      expect(storage).toContain(`"${name}"`);
    }
  });

  it("decodes every field the builder writes", () => {
    const snapshot = build({
      privacyMode: "standard",
      inbox: [item("a", "approval")],
      runs: [{ ...run("s", "running"), branch: "main" }],
      todaySpendUsd: 1,
    });
    for (const record of [snapshot, snapshot.counts, snapshot.approvals[0], snapshot.sessions[0]]) {
      for (const key of Object.keys(record ?? {})) {
        expect(models).toMatch(new RegExp(`var ${key}:`));
      }
    }
  });

  it("keeps the session token out of the extension and offers no approve action", () => {
    const files = readdirSync(new URL("../targets/widget/", import.meta.url), { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".swift"));
    const swift = files.map((file) => source(`targets/widget/${file}`)).join("\n");
    expect(swift).not.toContain("agentrail.mobile.session");
    expect(swift).not.toMatch(/struct\s+\w*(Approve|Decide)\w*Intent/);
    expect(swift).not.toContain('"POST"');
    expect(storage).toContain("kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly");
  });
});
