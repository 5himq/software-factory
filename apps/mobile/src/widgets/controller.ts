import type { WidgetSnapshotV1 } from "@agentrail/contracts";
import type {
  AgentRailWidgetBridgeNativeModule,
  NativeLiveActivityRecord,
  NativeLiveActivityState,
} from "../../modules/widget-bridge/src/index.ts";
import { isTerminalRunStatus } from "../model/navigation.ts";
import type { LiveActivityRun, LiveActivityState } from "./live-activity.ts";

export type WidgetTokenCredential = {
  token: string;
  serverOrigin: string;
  workspaceId: string;
};

export type LiveActivityHandle = { activityId: string; pushTokenHex?: string };

/** What the controller needs from the platform. Faked in tests; a no-op off iOS. */
export type WidgetBridge = {
  writeSnapshot(json: string): Promise<void>;
  reloadTimelines(): Promise<void>;
  /** Deletes the shared snapshot and the widget token. */
  clearSnapshot(): Promise<void>;
  setWidgetToken(credential: WidgetTokenCredential): Promise<void>;
  startLiveActivity(run: LiveActivityRun): Promise<LiveActivityHandle | undefined>;
  updateLiveActivity(activityId: string, state: LiveActivityState): Promise<void>;
  endLiveActivity(activityId: string): Promise<void>;
  endAllLiveActivities(): Promise<void>;
  listLiveActivities(): Promise<NativeLiveActivityRecord[]>;
};

const epochSeconds = (value: string) => {
  const time = Date.parse(value);
  return (Number.isFinite(time) ? time : Date.now()) / 1000;
};

function nativeState(state: LiveActivityState): NativeLiveActivityState {
  return {
    stage: state.stage,
    status: state.status,
    gatesPassed: state.gatesPassed,
    gatesTotal: state.gatesTotal,
    needsApproval: state.needsApproval,
    elapsedOrigin: epochSeconds(state.elapsedOrigin),
    updatedAt: epochSeconds(state.updatedAt),
  };
}

/** Adapts the native module. A missing module (Android, web, tests) makes every call a no-op. */
export function createWidgetBridge(
  native: AgentRailWidgetBridgeNativeModule | null,
  appGroup: string,
): WidgetBridge {
  if (!native) {
    return {
      async writeSnapshot() {},
      async reloadTimelines() {},
      async clearSnapshot() {},
      async setWidgetToken() {},
      async startLiveActivity() {
        return undefined;
      },
      async updateLiveActivity() {},
      async endLiveActivity() {},
      async endAllLiveActivities() {},
      async listLiveActivities() {
        return [];
      },
    };
  }
  return {
    writeSnapshot: (json) => native.writeSnapshot(json, appGroup),
    reloadTimelines: () => native.reloadTimelines(),
    clearSnapshot: () => native.clearSnapshot(appGroup),
    // An App Group id is also a Keychain access group, so no team prefix is needed.
    setWidgetToken: ({ token, serverOrigin, workspaceId }) =>
      native.setWidgetToken(token, serverOrigin, workspaceId, appGroup),
    async startLiveActivity(run) {
      const handle = await native.startLiveActivity({
        ...nativeState(run),
        runId: run.runId,
        workspaceId: run.workspaceId,
        title: run.title,
        harness: run.harness,
        riskTier: run.riskTier,
        redacted: run.redacted,
      });
      if (!handle) return undefined;
      return {
        activityId: handle.activityId,
        ...(handle.pushTokenHex ? { pushTokenHex: handle.pushTokenHex } : {}),
      };
    },
    updateLiveActivity: (activityId, state) =>
      native.updateLiveActivity(activityId, nativeState(state)),
    endLiveActivity: (activityId) => native.endLiveActivity(activityId),
    endAllLiveActivities: () => native.endAllLiveActivities(),
    listLiveActivities: () => native.listLiveActivities(),
  };
}

export type WidgetResult<T = undefined> = { ok: true; value: T } | { ok: false; error: string };

const done: WidgetResult = { ok: true, value: undefined };
const superseded: WidgetResult<never> = { ok: false, error: "superseded" };
const failed = (error: unknown): WidgetResult<never> => ({
  ok: false,
  error: error instanceof Error ? error.message : String(error),
});

/** An unchanged snapshot is rewritten after this long, so the widget can tell it is current. */
const REWRITE_AFTER_MS = 5 * 60_000;

export type WidgetSyncOptions = {
  bridge: WidgetBridge;
  debounceMs?: number;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

export function createWidgetSyncController({
  bridge,
  debounceMs = 1500,
  now = Date.now,
  setTimer = (run, ms) => setTimeout(run, ms),
  clearTimer = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
}: WidgetSyncOptions) {
  // Native calls run one at a time, so a wipe can't be overtaken by an earlier write.
  let queue: Promise<unknown> = Promise.resolve();
  let snapshotGeneration = 0;
  let activityGeneration = 0;
  let pending: WidgetSnapshotV1 | undefined;
  let timer: unknown;
  let written: { content: string; at: number } | undefined;
  const followed = new Map<string, { activityId: string; content: string }>();

  function enqueue<T>(work: () => Promise<WidgetResult<T>>): Promise<WidgetResult<T>> {
    const next = queue.then(work).catch(failed);
    queue = next;
    return next;
  }

  function cancelPending() {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    pending = undefined;
  }

  function flush(): Promise<WidgetResult> {
    const snapshot = pending;
    cancelPending();
    if (!snapshot) return enqueue(async () => done);
    const generation = snapshotGeneration;
    return enqueue(async () => {
      if (generation !== snapshotGeneration) return superseded;
      const { updatedAt: _updatedAt, ...rest } = snapshot;
      const content = JSON.stringify(rest);
      if (written?.content === content && now() - written.at < REWRITE_AFTER_MS) return done;
      written = undefined;
      await bridge.writeSnapshot(JSON.stringify(snapshot));
      await bridge.reloadTimelines();
      written = { content, at: now() };
      return done;
    });
  }

  const stateContent = ({ updatedAt: _updatedAt, ...state }: LiveActivityState) =>
    JSON.stringify([
      state.stage,
      state.status,
      state.gatesPassed,
      state.gatesTotal,
      state.needsApproval,
    ]);

  function endAllActivities(): Promise<WidgetResult> {
    activityGeneration++;
    followed.clear();
    return enqueue(async () => {
      await bridge.endAllLiveActivities();
      return done;
    });
  }

  return {
    /** Keeps the latest snapshot and writes it once per debounce window. */
    update(snapshot: WidgetSnapshotV1): void {
      pending = snapshot;
      // The window isn't restarted, so a steady event stream can't starve the widget.
      timer ??= setTimer(() => {
        timer = undefined;
        void flush();
      }, debounceMs);
    },
    /** Writes now. Call before the app is suspended. */
    flush,

    isFollowing: (runId: string) => followed.has(runId),
    followedRunIds: () => [...followed.keys()],

    /** Picks up activities still running from an earlier launch. */
    restoreActivities(): Promise<WidgetResult> {
      const generation = activityGeneration;
      return enqueue(async () => {
        const records = await bridge.listLiveActivities();
        if (generation !== activityGeneration) return superseded;
        for (const { runId, activityId } of records) {
          if (!followed.has(runId)) followed.set(runId, { activityId, content: "" });
        }
        return done;
      });
    },

    /** Starts an activity for one run. Only call this when the user asked to follow it. */
    followRun(run: LiveActivityRun): Promise<WidgetResult<LiveActivityHandle>> {
      const generation = activityGeneration;
      return enqueue<LiveActivityHandle>(async () => {
        if (generation !== activityGeneration) return superseded;
        if (isTerminalRunStatus(run.status)) return { ok: false, error: "run_finished" };
        const current = followed.get(run.runId);
        if (current) {
          await bridge.updateLiveActivity(current.activityId, run);
          current.content = stateContent(run);
          return { ok: true, value: { activityId: current.activityId } };
        }
        const handle = await bridge.startLiveActivity(run);
        if (!handle) return { ok: false, error: "live_activities_unavailable" };
        // A wipe queued behind this call ends the new activity; don't remember it.
        if (generation !== activityGeneration) return superseded;
        followed.set(run.runId, { activityId: handle.activityId, content: stateContent(run) });
        return { ok: true, value: handle };
      });
    },

    /** Ignores runs that aren't followed. A finished run gets its final state, then ends. */
    updateFollowedRun(run: LiveActivityRun): Promise<WidgetResult> {
      const generation = activityGeneration;
      return enqueue(async () => {
        if (generation !== activityGeneration) return superseded;
        const current = followed.get(run.runId);
        if (!current) return done;
        const content = stateContent(run);
        const finished = isTerminalRunStatus(run.status);
        if (content !== current.content) {
          await bridge.updateLiveActivity(current.activityId, run);
          current.content = content;
        }
        if (finished) {
          await bridge.endLiveActivity(current.activityId);
          followed.delete(run.runId);
        }
        return done;
      });
    },

    unfollowRun(runId: string): Promise<WidgetResult> {
      return enqueue(async () => {
        const current = followed.get(runId);
        if (!current) return done;
        await bridge.endLiveActivity(current.activityId);
        followed.delete(runId);
        return done;
      });
    },

    endAllActivities,

    setWidgetToken(credential: WidgetTokenCredential): Promise<WidgetResult> {
      const generation = snapshotGeneration;
      return enqueue(async () => {
        if (generation !== snapshotGeneration) return superseded;
        await bridge.setWidgetToken(credential);
        await bridge.reloadTimelines();
        return done;
      });
    },

    /** Workspace change: drops its snapshot and token. Followed runs keep their activities. */
    resetWorkspace(): Promise<WidgetResult> {
      snapshotGeneration++;
      cancelPending();
      written = undefined;
      return enqueue(async () => {
        await bridge.clearSnapshot();
        await bridge.reloadTimelines();
        return done;
      });
    },

    /**
     * Logout, revocation, workspace removal and account deletion. Every step runs even when an
     * earlier one fails, and the result reports the failure so the caller can retry.
     */
    clearAll(): Promise<WidgetResult> {
      snapshotGeneration++;
      activityGeneration++;
      cancelPending();
      written = undefined;
      followed.clear();
      return enqueue(async () => {
        let failure: WidgetResult | undefined;
        for (const step of [
          () => bridge.clearSnapshot(),
          () => bridge.endAllLiveActivities(),
          () => bridge.reloadTimelines(),
        ]) {
          try {
            await step();
          } catch (error) {
            failure ??= failed(error);
          }
        }
        return failure ?? done;
      });
    },
  };
}

export type WidgetSyncController = ReturnType<typeof createWidgetSyncController>;
