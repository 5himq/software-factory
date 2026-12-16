import type { RunSummary } from "@agentrail/contracts";
import { useRouter } from "expo-router";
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
import { createWidgetRegistration } from "../control/controller.ts";
import { isTerminalRunStatus } from "../model/navigation.ts";
import { bindMobileLinkRouter } from "../notifications/controller.ts";
import { environment, nativePush } from "../notifications/native.ts";
import { useMobileTheme } from "../ui/theme.ts";
import type { LiveActivityHandle, WidgetResult, WidgetSyncController } from "./controller.ts";
import { createWidgetInboxFeed, type WidgetFeedData } from "./feed.ts";
import { toLiveActivityRun } from "./live-activity.ts";
import { widgetBridge, widgetsEnabled } from "./native-bridge.ts";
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
  const router = useRouter();
  const [registration] = useState(createWidgetRegistration);
  const [credentialRevision, refreshCredential] = useState(0);
  const [restored, setRestored] = useState(false);
  useEffect(
    () =>
      bindMobileLinkRouter(nativePush, (target) => {
        const current = auth.getSnapshot();
        if (current.status === "signed_in" && !current.signingOut) router.push(target);
      }),
    [auth, router],
  );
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
      if (controller.isFollowing(run.id) && registration.follows(run.id, workspace.id)) {
        void controller
          .updateFollowedRun(toLiveActivityRun(run, { workspaceId: workspace.id, privacyMode }))
          .then((result) => {
            if (result.ok && isTerminalRunStatus(run.status))
              void registration.unregister(session.client, run.id);
          });
      }
    }
  }, [auth, controller, registration]);

  const [feed] = useState(() =>
    createWidgetInboxFeed((next) => {
      data.current = next;
      publish();
    }),
  );

  // Logout, revocation, account deletion and a launch with no session all end up signed out.
  useEffect(() => {
    const wipe = () => {
      registration.clear();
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
  }, [auth, controller, registration]);

  const session = state.status === "signed_in" && !state.signingOut ? state : null;
  const workspaceId = session?.activeWorkspace?.id ?? null;
  const client = session?.workspaceClient ?? null;
  const hosted = session?.client;
  const origin = session?.serverOrigin;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Clearing a titled snapshot also removes the shared token.
  useEffect(() => {
    if (!widgetsEnabled || !hosted || !workspaceId || !origin) return;
    let active = true;
    let expiry = 0;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function current() {
      const session = auth.getSnapshot();
      return (
        active &&
        session.status === "signed_in" &&
        !session.signingOut &&
        session.client === hosted &&
        session.activeWorkspace?.id === workspaceId
      );
    }
    const refresh = async () => {
      if (!current() || busy || expiry > Date.now() + 300000) return;
      busy = true;
      expiry =
        (await registration.syncToken(hosted, controller, origin, workspaceId, current)) ?? 0;
      busy = false;
      if (!current()) return;
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), Math.max(60000, expiry - Date.now() - 300000));
    };
    void refresh();
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        registration.retryRemovals();
        void refresh();
      }
    });
    return () => {
      active = false;
      clearTimeout(timer);
      sub.remove();
    };
  }, [auth, controller, registration, hosted, origin, workspaceId, credentialRevision]);

  useEffect(() => {
    if (widgetsEnabled) void feed.setWorkspace(workspaceId, client);
  }, [feed, workspaceId, client]);

  useEffect(() => {
    if (!widgetsEnabled) return;
    let active = true;
    void controller.restoreActivities().then(async (result) => {
      if (!active) return;
      if (!result.ok) {
        setRestored(true);
        return;
      }
      const records = await widgetBridge.listLiveActivities().catch(() => []);
      if (!active) return;
      registration.restore(records.filter((a) => controller.isFollowing(a.runId)));
      setRestored(true);
      publish();
    });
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
      active = false;
      subscription.remove();
      feed.pause();
    };
  }, [controller, feed, registration, publish]);

  const { widgetPrivacy, liveActivityOptIn } = preferences;
  const applied = useRef({ widgetPrivacy, liveActivityOptIn });
  useEffect(() => {
    const before = applied.current;
    applied.current = { widgetPrivacy, liveActivityOptIn };
    const hiding = before.widgetPrivacy === "standard" && widgetPrivacy === "redacted";
    // Activity titles are fixed when they start, so hiding titles has to end them.
    if (hiding || (before.liveActivityOptIn && !liveActivityOptIn)) {
      registration.clear(hosted);
      void controller.endAllActivities();
    }
    if (!hiding) publish();
    else if (data.current) {
      publish();
      void controller.flush();
    } else {
      // Nothing to rebuild from: remove the titled snapshot rather than leave it.
      void controller.resetWorkspace();
      refreshCredential((v) => v + 1);
    }
  }, [widgetPrivacy, liveActivityOptIn, controller, publish, registration, hosted]);

  const value = useMemo<MobileWidgets>(
    () => ({
      enabled: widgetsEnabled && restored,
      async followRun(run, harness) {
        const current = auth.getSnapshot();
        const { liveActivityOptIn: optedIn, widgetPrivacy: privacyMode } = preferencesRef.current;
        const workspace =
          current.status === "signed_in" && !current.signingOut ? current.activeWorkspace : null;
        if (
          !widgetsEnabled ||
          !optedIn ||
          !workspace ||
          current.status !== "signed_in" ||
          current.client !== hosted ||
          workspace.id !== workspaceId
        ) {
          return { ok: false, error: "live_activities_disabled" };
        }
        const result = await controller.followRun(
          toLiveActivityRun(run, {
            workspaceId: workspace.id,
            privacyMode,
            ...(harness ? { harness } : {}),
          }),
        );
        if (!result.ok) return result;
        const latest = auth.getSnapshot();
        if (
          latest.status !== "signed_in" ||
          latest.signingOut ||
          latest.client !== hosted ||
          latest.activeWorkspace?.id !== workspace.id ||
          !preferencesRef.current.liveActivityOptIn ||
          preferencesRef.current.widgetPrivacy !== privacyMode
        ) {
          await controller.unfollowRun(run.id);
          return { ok: false, error: "superseded" };
        }
        const registered = await registration.register(
          hosted,
          result.value,
          run.id,
          workspace.id,
          environment,
          privacyMode === "redacted",
        );
        if (!registered) {
          if (!registration.follows(run.id, workspace.id)) await controller.unfollowRun(run.id);
          return { ok: false, error: "registration_failed" };
        }
        return result;
      },
      async unfollowRun(runId) {
        const result = await controller.unfollowRun(runId);
        if (result.ok && hosted) await registration.unregister(hosted, runId);
        return result;
      },
      isFollowing: (runId) =>
        controller.isFollowing(runId) && registration.follows(runId, workspaceId),
    }),
    [auth, controller, registration, hosted, workspaceId, restored],
  );

  return <WidgetsContext.Provider value={value}>{children}</WidgetsContext.Provider>;
}

export function useMobileWidgets(): MobileWidgets {
  const widgets = useContext(WidgetsContext);
  if (!widgets) throw new Error("MobileWidgetsProvider is required.");
  return widgets;
}
