/**
 * Pure diagnostic model for failed, blocked, rolled-back, and stalled runs.
 * Derives a clear plain-English diagnosis, structured root-cause checks, and only the recovery
 * actions the backend actually allows (respecting engine rules like no retry on gate failures).
 */
import { currentEvidence } from "./approval.ts";
import { safeHref } from "./links.ts";
import { blockedActions, noRetryReason, phaseOf, waivableGates } from "./phase.ts";
import { BLOCKED, semanticOfGate } from "./states.ts";
import type { GateEvidence, RunDetail, RunSummary, SemanticState } from "./types.ts";

export type DiagnosticStatus = "failed" | "confirmed" | "passed" | "ruled_out" | "skipped";

export type DiagnosticCheck = {
  id: string;
  title: string;
  target: string;
  detail: string;
  status: DiagnosticStatus;
  tab?: "gates" | "trace" | "sandbox" | "timeline";
};

export type FailureActionId =
  | "retry"
  | "guide"
  | "waive"
  | "cancel"
  | "connect"
  | "gates"
  | "trace"
  | "sandbox"
  | "new_run"
  | "revert_pr";

export type FailureAction = {
  id: FailureActionId;
  label: string;
  hint: string;
  href?: string;
  to?: string;
};

export type RunFailureDiagnosis = {
  kind: "blocked" | "failed" | "rejected" | "expired" | "rolled_back" | "rolling_back" | "stalled";
  tone: Extract<SemanticState, "fail" | "blocked" | "waiting">;
  headline: string;
  summary: string;
  nextStep: string;
  failedStage?: { id: string; note?: string };
  checks: DiagnosticCheck[];
  confirmedCount: number;
  ruledOutCount: number;
  primaryAction?: FailureAction;
  secondaryActions: FailureAction[];
  noRetryNote?: string;
};

export function isAttentionRun(run: Pick<RunSummary, "state">): boolean {
  return (
    run.state === "blocked" ||
    run.state === "failed" ||
    run.state === "rolled_back" ||
    run.state === "rolling_back"
  );
}

export function isFailedTerminalRun(run: Pick<RunSummary, "state">): boolean {
  return run.state === "failed" || run.state === "rolled_back" || run.state === "expired";
}

function gateDiagnosticStatus(g: GateEvidence): DiagnosticStatus {
  if (g.result === "fail" || g.result === "error") {
    return semanticOfGate(g.result, g.enforcement) === "fail" ? "confirmed" : "failed";
  }
  if (g.result === "pass" || g.result === "waived") return "ruled_out";
  return "skipped";
}

function buildGateChecks(gates: readonly GateEvidence[]): DiagnosticCheck[] {
  return gates.map((g) => {
    const firstFinding = g.findings?.[0];
    const detail = firstFinding
      ? `${firstFinding.message}${firstFinding.path ? ` (${firstFinding.path}${firstFinding.line !== undefined ? `:${firstFinding.line}` : ""})` : ""}`
      : g.summary || g.detail || `Gate result: ${g.result.replace(/_/g, " ")}`;
    return {
      id: `gate:${g.gate}`,
      title:
        g.result === "fail" || g.result === "error"
          ? `${g.gate} failed`
          : g.result === "waived"
            ? `${g.gate} waived`
            : g.result === "pass"
              ? `${g.gate} passed`
              : `${g.gate} ${g.result.replace(/_/g, " ")}`,
      target: `gates/${g.gate}`,
      detail,
      status: gateDiagnosticStatus(g),
      tab: "gates",
    };
  });
}

function buildStageChecks(run: RunDetail): DiagnosticCheck[] {
  return run.stages
    .filter((s) => s.state === "failed" || s.state === "done")
    .map((s) => ({
      id: `stage:${s.id}`,
      title: s.state === "failed" ? `Stage ${s.id} failed` : `Stage ${s.id} completed`,
      target: `stage/${s.id}`,
      detail: s.note ?? (s.state === "failed" ? "Stopped in this stage" : "Completed cleanly"),
      status: s.state === "failed" ? ("confirmed" as const) : ("ruled_out" as const),
      tab: s.id === "verify" ? ("gates" as const) : ("trace" as const),
    }));
}

function sortChecks(checks: DiagnosticCheck[]): DiagnosticCheck[] {
  const rank: Record<DiagnosticStatus, number> = {
    confirmed: 0,
    failed: 1,
    skipped: 2,
    ruled_out: 3,
    passed: 4,
  };
  return [...checks].sort((a, b) => rank[a.status] - rank[b.status]);
}

function blockedNextStep(run: RunDetail, gates: readonly GateEvidence[]): string {
  const b = run.blocked;
  if (!b) return "Inspect the run details to see what stopped it.";
  switch (b.reason) {
    case "gate_failed":
      return waivableGates(gates).length > 0
        ? "Guide the agent with what to fix, inspect the failing gate, or waive a soft-mandatory gate."
        : "Inspect the failing gate and send guidance to the agent for another attempt.";
    case "gate_error":
      return "Re-run the gate or try again once the verifier issue is resolved.";
    case "needs_connection":
      return b.connection
        ? `Connect ${b.connection}, then check again to resume the run automatically.`
        : "Connect the required server, then check again to resume.";
    case "budget_exceeded":
      return "Review limits or raise the budget before trying again.";
    case "no_capacity":
      return "Try again when a worker is free or cancel if no longer needed.";
    case "waiting_on_dependency":
      return "This run starts automatically once the dependency it waits for merges.";
    case "policy_denied":
      return "Review the policy rule that blocked this run or guide the agent to stay within bounds.";
    case "conflict":
      return "Guide the agent to rebase or resolve the path conflict.";
    case "outcome_unknown":
      return "Check whether the external effect already happened, then retry under the same idempotency key.";
  }
}

export function diagnoseRun(
  run: RunDetail,
  capsActions: ReadonlySet<string>,
  options: { canCreateWork?: boolean; canConnect?: boolean } = {},
): RunFailureDiagnosis | null {
  const gates = run.artifact ? currentEvidence(run.evidence, run.artifact.hash) : [];
  const failingGates = gates.filter((g) => g.result === "fail" || g.result === "error");
  const failedStage = run.stages.find((s) => s.state === "failed");

  if (run.state === "blocked" && run.blocked) {
    const meta = BLOCKED[run.blocked.reason];
    const allowed = blockedActions(run, capsActions, gates);
    const checks: DiagnosticCheck[] = [];

    if (run.blocked.reason === "gate_failed" && gates.length > 0) {
      checks.push(...buildGateChecks(gates));
    } else {
      checks.push({
        id: `block:${run.blocked.reason}`,
        title: meta.label.charAt(0).toUpperCase() + meta.label.slice(1),
        target: run.blocked.connection
          ? `connections/${run.blocked.connection}`
          : run.blocked.effect
            ? `effect/${run.blocked.effect}`
            : `block/${run.blocked.reason}`,
        detail: run.blocked.detail,
        status: "confirmed",
        tab:
          run.blocked.reason === "budget_exceeded"
            ? "sandbox"
            : run.blocked.reason === "gate_error"
              ? "gates"
              : "timeline",
      });
      checks.push(
        ...buildStageChecks(run).filter((c) => c.status === "ruled_out"),
        ...buildGateChecks(gates).filter((c) => c.status === "ruled_out"),
      );
    }

    const actions: FailureAction[] = [];
    if (run.blocked.reason === "needs_connection" && run.blocked.connection && options.canConnect) {
      actions.push({
        id: "connect",
        label: `Connect ${run.blocked.connection}`,
        hint: "Grant access to the required MCP server so this run can continue.",
      });
    }
    for (const a of allowed) {
      actions.push({ id: a.id, label: a.label, hint: a.hint });
    }
    if (failingGates.length > 0 && !actions.some((a) => a.id === "gates")) {
      actions.push({
        id: "gates",
        label: `Inspect failing ${failingGates.length === 1 ? "gate" : "gates"}`,
        hint: "Open the Gates tab to see the exact failure output and reproduce command.",
      });
    }
    if (run.blocked.reason === "budget_exceeded") {
      actions.push({
        id: "sandbox",
        label: "View limits",
        hint: "Check spend, time, and retry limits on the Sandbox tab.",
      });
    }

    const sorted = sortChecks(checks);
    const confirmedCount = sorted.filter(
      (c) => c.status === "confirmed" || c.status === "failed",
    ).length;
    const ruledOutCount = sorted.filter(
      (c) => c.status === "ruled_out" || c.status === "passed",
    ).length;

    const [primaryAction, ...secondaryActions] = actions;
    return {
      kind: "blocked",
      tone: "blocked",
      headline: `Blocked: ${meta.label}`,
      summary: run.blocked.detail,
      nextStep: blockedNextStep(run, gates),
      ...(failedStage ? { failedStage: { id: failedStage.id, note: failedStage.note } } : {}),
      checks: sorted,
      confirmedCount,
      ruledOutCount,
      primaryAction,
      secondaryActions,
      noRetryNote: noRetryReason(run),
    };
  }

  if (run.state === "failed") {
    const checks = sortChecks(
      gates.length > 0
        ? [...buildGateChecks(gates), ...buildStageChecks(run)]
        : buildStageChecks(run),
    );
    if (checks.length === 0) {
      checks.push({
        id: "run:failed",
        title: "Run exited with an error",
        target: failedStage ? `stage/${failedStage.id}` : `run/${run.id}`,
        detail: run.statusDetail ?? "No additional error detail was recorded.",
        status: "confirmed",
        tab: "trace",
      });
    }
    const summary =
      failingGates[0]?.summary ??
      run.statusDetail ??
      failedStage?.note ??
      "The run stopped because an unrecoverable error occurred.";
    const actions: FailureAction[] = [];
    if (failingGates.length > 0) {
      actions.push({
        id: "gates",
        label: "Inspect failing gates",
        hint: "See the exact command output and findings from the verifier sandbox.",
      });
    }
    if (!run.verifyOnly) {
      actions.push({
        id: "trace",
        label: "Inspect trace",
        hint: "Review the agent's transcript and last tool calls before the run failed.",
      });
    }
    if (options.canCreateWork) {
      actions.push({
        id: "new_run",
        label: "Start a new run",
        hint: "Submit a new work item with updated context or instructions.",
        to: "/work-items/new",
      });
    }
    const [primaryAction, ...secondaryActions] = actions;
    return {
      kind: "failed",
      tone: "fail",
      headline: failedStage ? `Failed in ${failedStage.id}` : "Run failed",
      summary,
      nextStep:
        failingGates.length > 0
          ? "Check the failing gate output below, fix the underlying issue, or start a new run with updated instructions."
          : "Inspect the trace and timeline to see what went wrong, then start a new run when ready.",
      ...(failedStage ? { failedStage: { id: failedStage.id, note: failedStage.note } } : {}),
      checks,
      confirmedCount: checks.filter((c) => c.status === "confirmed" || c.status === "failed")
        .length,
      ruledOutCount: checks.filter((c) => c.status === "ruled_out" || c.status === "passed").length,
      primaryAction,
      secondaryActions,
    };
  }

  if (run.state === "rolling_back" || run.state === "rolled_back") {
    const phase = phaseOf(run);
    const checks = sortChecks(gates.length > 0 ? buildGateChecks(gates) : buildStageChecks(run));
    const actions: FailureAction[] = [];
    const revertHref = safeHref(run.revert?.url);
    if (revertHref) {
      actions.push({
        id: "revert_pr",
        label: "Review revert PR",
        hint: "Open the revert pull request on the forge to review and merge it.",
        href: revertHref,
      });
    }
    if (gates.length > 0) {
      actions.push({
        id: "gates",
        label: "Inspect gates",
        hint: "See which post-merge check failed.",
      });
    }
    const [primaryAction, ...secondaryActions] = actions;
    return {
      kind: run.state,
      tone: run.state === "rolling_back" ? "waiting" : "fail",
      headline: run.state === "rolling_back" ? "Rolling back after merge" : "Rolled back",
      summary:
        run.statusDetail ??
        phase?.headline ??
        "A check failed after the change merged and a revert was opened.",
      nextStep:
        run.state === "rolling_back"
          ? "Review and merge the revert pull request on the forge. The factory never merges its own revert."
          : "Review the failed check and start a new run once the root cause is fixed.",
      checks,
      confirmedCount: checks.filter((c) => c.status === "confirmed" || c.status === "failed")
        .length,
      ruledOutCount: checks.filter((c) => c.status === "ruled_out" || c.status === "passed").length,
      primaryAction,
      secondaryActions,
    };
  }

  if (run.state === "rejected" || run.state === "expired") {
    const isRejected = run.state === "rejected";
    const checks = sortChecks(buildStageChecks(run));
    const actions: FailureAction[] = [];
    if (options.canCreateWork) {
      actions.push({
        id: "new_run",
        label: "Start a new run",
        hint: "Start fresh with updated requirements.",
        to: "/work-items/new",
      });
    }
    if (!run.verifyOnly) {
      actions.push({
        id: "trace",
        label: "View trace",
        hint: "Inspect what the agent did during this run.",
      });
    }
    const [primaryAction, ...secondaryActions] = actions;
    return {
      kind: run.state,
      tone: "fail",
      headline: isRejected ? "Run rejected" : "Run expired",
      summary:
        run.statusDetail ??
        (isRejected
          ? "A reviewer rejected this change and ended the run."
          : "This run expired before receiving the required decision."),
      nextStep: isRejected
        ? "Review the rejection reason in Approvals, or start a new run with revised scope."
        : "Start a new run if this change is still needed.",
      checks,
      confirmedCount: checks.filter((c) => c.status === "confirmed" || c.status === "failed")
        .length,
      ruledOutCount: checks.filter((c) => c.status === "ruled_out" || c.status === "passed").length,
      primaryAction,
      secondaryActions,
    };
  }

  if (run.state === "stalled") {
    const phase = phaseOf(run);
    const checks = sortChecks(buildStageChecks(run));
    return {
      kind: "stalled",
      tone: "waiting",
      headline: "Worker stalled",
      summary:
        run.statusDetail ??
        phase?.headline ??
        "The worker running this attempt stopped renewing its lease.",
      nextStep:
        "No action needed — the factory automatically retries the attempt when a worker is free.",
      checks,
      confirmedCount: 1,
      ruledOutCount: checks.filter((c) => c.status === "ruled_out").length,
      primaryAction: !run.verifyOnly
        ? { id: "trace", label: "View trace", hint: "Inspect the last recorded steps." }
        : undefined,
      secondaryActions: [],
    };
  }

  return null;
}
