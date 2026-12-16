import type { RunSummary } from "@agentrail/contracts";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { useMobileSession } from "../auth/context.tsx";
import { useMobileTheme } from "../ui/theme.ts";
import type { LiveActivityHandle, WidgetResult, WidgetSyncController } from "./controller.ts";
import { createWidgetInboxFeed, type WidgetFeedData } from "./feed.ts";
import { toLiveActivityRun } from "./live-activity.ts";
import { widgetsEnabled } from "./native-bridge.ts";
import { buildWidgetSnapshotFromState } from "./snapshot-builder.ts";

export type MobileWidgets = {
  /** False off iOS and in builds without the widget extension. */
  enabled: boolean;
  /** "Follow on Lock Screen". Needs the Live Activity preference turned on. */
  followRun(run: RunSummary, harness?: string): Promise<WidgetResult<LiveActivityHandle>>;
  unfollowRun(runId: string): Promise<WidgetResult>;
  isFollowing(runId: string): boolean;
};

const WidgetsContext = createContext<MobileWidgets | null>(null);

/** Keeps the widgets and Live Activities in step with the signed-in workspace. */
export function MobileWidgetsProvider({
  controller,
  children,
}: PropsWithChildren<{ controller: WidgetSyncController }>) {
  const { state, controller: auth } = useMobileSession();
  const { preferences } = useMobileTheme();
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const data = useRef<WidgetFeedData | undefined>(undefined);

  const publish = useCallback(() => {
    const latest = data.current;
    const session = auth.getSnapshot();
    if (!latest || session.status !== "signed_in" || session.signingOut) return;
    const workspace = session.activeWorkspace;
    if (workspace?.id !== latest.workspaceId) return;
    const privacyMode = preferencesRef.current.widgetPrivacy;
    const snapshot = buildWidgetSnapshotFromState({
      workspace,
      inbox: latest.inbox,
      runs: latest.runs,
      privacyMode,
    });
    if (snapshot) controller.update(snapshot);
    for (const run of latest.runs) {
      if (controller.isFollowing(run.id)) {
        void controller.updateFollowedRun(
          toLiveActivityRun(run, { workspaceId: workspace.id, privacyMode }),
        );
      }
    }
  }, [auth, controller]);

  const [feed] = useState(() =>
    createWidgetInboxFeed((next) => {
      data.current = next;
      publish();
    }),
  );

  // Logout, revocation, account deletion and a launch with no session all end up signed out.
  useEffect(() => {
    const wipe = () => {
      data.current = undefined;
      void controller.clearAll();
    };
    let previous = auth.getSnapshot();
    if (previous.status === "signed_out") wipe();
    return auth.subscribe(() => {
      const next = auth.getSnapshot();
      const before = previous;
      previous = next;
      if (next.status === "signed_out") {
        if (before.status !== "signed_out") wipe();
        return;
      }
      if (before.status !== "signed_in" || next.status !== "signed_in") return;
      const left = before.activeWorkspace?.id;
      if (!left || left === next.activeWorkspace?.id) return;
      if (next.workspaces.some(({ id }) => id === left)) {
        data.current = undefined;
        void controller.resetWorkspace();
      } else {
        wipe();
      }
    });
  }, [auth, controller]);

  const session = state.status === "signed_in" && !state.signingOut ? state : null;
  const workspaceId = session?.activeWorkspace?.id ?? null;
  const client = session?.workspaceClient ?? null;

  useEffect(() => {
    if (widgetsEnabled) void feed.setWorkspace(workspaceId, client);
  }, [feed, workspaceId, client]);

  useEffect(() => {
    if (!widgetsEnabled) return;
    void controller.restoreActivities();
    if (AppState.currentState === "active") feed.start();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        void feed.resume();
        return;
      }
      // Timers stop in the background, so write what is waiting now.
      void controller.flush();
      feed.pause();
    });
    return () => {
      subscription.remove();
      feed.pause();
    };
  }, [controller, feed]);

  const { widgetPrivacy, liveActivityOptIn } = preferences;
  const applied = useRef({ widgetPrivacy, liveActivityOptIn });
  useEffect(() => {
    const before = applied.current;
    applied.current = { widgetPrivacy, liveActivityOptIn };
    const hiding = before.widgetPrivacy === "standard" && widgetPrivacy === "redacted";
    // Activity titles are fixed when they start, so hiding titles has to end them.
    if (hiding || (before.liveActivityOptIn && !liveActivityOptIn)) {
      void controller.endAllActivities();
    }
    if (!hiding) publish();
    else if (data.current) {
      publish();
      void controller.flush();
    } else {
      // Nothing to rebuild from: remove the titled snapshot rather than leave it.
      void controller.resetWorkspace();
    }
  }, [widgetPrivacy, liveActivityOptIn, controller, publish]);

  const value = useMemo<MobileWidgets>(
    () => ({
      enabled: widgetsEnabled,
      async followRun(run, harness) {
        const current = auth.getSnapshot();
        const { liveActivityOptIn: optedIn, widgetPrivacy: privacyMode } = preferencesRef.current;
        const workspace =
          current.status === "signed_in" && !current.signingOut ? current.activeWorkspace : null;
        if (!widgetsEnabled || !optedIn || !workspace) {
          return { ok: false, error: "live_activities_disabled" };
        }
        return controller.followRun(
          toLiveActivityRun(run, {
            workspaceId: workspace.id,
            privacyMode,
            ...(harness ? { harness } : {}),
          }),
        );
      },
      unfollowRun: (runId) => controller.unfollowRun(runId),
      isFollowing: (runId) => controller.isFollowing(runId),
    }),
    [auth, controller],
  );

  return <WidgetsContext.Provider value={value}>{children}</WidgetsContext.Provider>;
}

export function useMobileWidgets(): MobileWidgets {
  const widgets = useContext(WidgetsContext);
  if (!widgets) throw new Error("MobileWidgetsProvider is required.");
  return widgets;
}
