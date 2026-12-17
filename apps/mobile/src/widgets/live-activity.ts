import type { RunStatus, RunSummary } from "@agentrail/contracts";
import type { WidgetPrivacyMode } from "../model/preferences.ts";

/** The stage rail a Live Activity draws: Plan, Code, Verify, Approve. */
export type LiveActivityStage = "plan" | "code" | "verify" | "approve";

/** The parts of an activity that change while it runs. Timestamps are ISO 8601. */
export type LiveActivityState = {
  stage: LiveActivityStage;
  status: RunStatus;
  gatesPassed: number;
  gatesTotal: number;
  needsApproval: boolean;
  elapsedOrigin: string;
  updatedAt: string;
};

/** State plus the parts fixed when the activity starts. */
export type LiveActivityRun = LiveActivityState & {
  runId: string;
  workspaceId: string;
  title: string;
  harness: string;
  riskTier: "low" | "medium" | "high" | "unclassified";
  redacted: boolean;
};

const TITLE_MAX = 120;

function stageOf(run: RunSummary): LiveActivityStage {
  switch (run.status) {
    case "queued":
    case "provisioning":
      return "plan";
    case "verifying":
      return "verify";
    case "awaiting_approval":
    case "approved":
    case "applying":
    case "verifying_live":
    case "succeeded":
      return "approve";
    default:
      break;
  }
  const stage =
    run.stages.find(({ id }) => id === run.currentStage) ??
    run.stages.find(({ state }) => state === "running" || state === "waiting");
  if (stage?.kind === "approval" || stage?.kind === "effect") return "approve";
  if (stage?.kind === "gate" || stage?.kind === "verify_live") return "verify";
  return stage?.id.includes("plan") ? "plan" : "code";
}

/**
 * Maps a run onto Live Activity content. A redacted activity never receives the title, so
 * nothing on the Lock Screen depends on the system hiding it.
 */
export function toLiveActivityRun(
  run: RunSummary,
  options: { workspaceId: string; privacyMode: WidgetPrivacyMode; harness?: string },
): LiveActivityRun {
  const redacted = options.privacyMode !== "standard";
  const title = run.workItem.title.trim().slice(0, TITLE_MAX);
  return {
    runId: run.id,
    workspaceId: options.workspaceId,
    title: redacted || !title ? "Factory run" : title,
    harness: options.harness?.trim().slice(0, 40) || "Agent",
    riskTier: run.riskTier ?? "unclassified",
    redacted,
    stage: stageOf(run),
    status: run.status,
    gatesPassed: run.gates.passed,
    gatesTotal: run.gates.total,
    needsApproval: run.status === "awaiting_approval",
    elapsedOrigin: run.createdAt,
    updatedAt: run.updatedAt,
  };
}
