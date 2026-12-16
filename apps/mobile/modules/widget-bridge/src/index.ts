import { requireOptionalNativeModule } from "expo";

/** `POST /api/hosted/mobile/live-activities` needs both values. */
export type NativeLiveActivityHandle = {
  activityId: string;
  /** Absent when the system gave no push token, such as on a simulator. */
  pushTokenHex?: string | null;
};

export type NativeLiveActivityState = {
  stage: string;
  status: string;
  gatesPassed: number;
  gatesTotal: number;
  needsApproval: boolean;
  /** Seconds since the Unix epoch. */
  elapsedOrigin: number;
  /** Seconds since the Unix epoch. */
  updatedAt: number;
};

export type NativeLiveActivityRequest = NativeLiveActivityState & {
  runId: string;
  workspaceId: string;
  title: string;
  harness: string;
  riskTier: string;
  redacted: boolean;
};

export type NativeLiveActivityRecord = {
  activityId: string;
  runId: string;
  workspaceId: string;
};

/** The Swift module in `../ios/AgentRailWidgetBridgeModule.swift`. */
export type AgentRailWidgetBridgeNativeModule = {
  writeSnapshot(json: string, appGroup: string): Promise<void>;
  reloadTimelines(): Promise<void>;
  clearSnapshot(appGroup: string): Promise<void>;
  setWidgetToken(
    token: string,
    serverOrigin: string,
    workspaceId: string,
    accessGroup: string,
  ): Promise<void>;
  /** Null when the system or the user has Live Activities turned off. */
  startLiveActivity(request: NativeLiveActivityRequest): Promise<NativeLiveActivityHandle | null>;
  updateLiveActivity(activityId: string, state: NativeLiveActivityState): Promise<void>;
  endLiveActivity(activityId: string): Promise<void>;
  endAllLiveActivities(): Promise<void>;
  listLiveActivities(): Promise<NativeLiveActivityRecord[]>;
};

/** Null on Android, in Expo Go and in any build without the local module. */
export function loadAgentRailWidgetBridge(): AgentRailWidgetBridgeNativeModule | null {
  return requireOptionalNativeModule<AgentRailWidgetBridgeNativeModule>("AgentRailWidgetBridge");
}
