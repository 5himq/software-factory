import { parseIntegrateTimer } from "../fanout.ts";
import { parsePreflightTimer } from "../preflight.ts";
import { parseConflictTimer } from "../reservations.ts";
import { durationMs } from "../simple.ts";
import { parseSpawnTimer } from "../spawn.ts";
import { type ApprovalRecord, isReviewResponse, type TimerRecord } from "../state.ts";
import { ownerOf } from "./access.ts";
import { escalationTargets } from "./approvals.ts";
import { stageCompleted } from "./artifacts.ts";
import { admissionBlock, isAdmitTimer, readmit } from "./budget.ts";
import type { RunCommand } from "./commands.ts";
import { type DecisionContext, emit } from "./context.ts";
import {
  awaitReconciliation,
  failCurrentEffect,
  mergeChecksDeadline,
  mergeChecksTimeout,
  mergeChecksWait,
  requestAgain,
} from "./effects.ts";
import { queueTimedOut, rollbackTimedOut, windowClosed } from "./live-effects.ts";
import {
  expiryTimer,
  finishIterationTimer,
  iterationFinished,
  nextIterationTimer,
  startIteration,
  stopLoopForBudget,
} from "./loop.ts";
import { setTimer, status, WAITING } from "./status.ts";
import { waitTimerFired } from "./wait.ts";

/**
 * Sets the approval's next reminder once the last one listed when it opened has fired. A policy
 * lists its first reminders up front (`@agentrail/approvals` at most 100 before expiry, and only
 * the first without one), so the engine re-arms the ladder: a reminder every `remind_every` while
 * the approval stays open, before its expiry. The next one keeps the ladder's beat from the fired
 * reminder's due time; a reminder that fired late doesn't make up the ones it missed.
 */
function nextReminder(m: DecisionContext, a: ApprovalRecord, fired: TimerRecord) {
  const every = durationMs(m.config.approvals[a.policy]?.timeout?.remind_every);
  if (every === undefined) return;
  const timers = Object.values(m.s.timers).filter((x) => x.approvalId === a.approvalId);
  if (timers.some((x) => x.open && x.purpose === "approval_reminder")) return;
  let due = Date.parse(fired.fireAt) + every;
  if (Number.isNaN(due)) return;
  if (due <= m.now) due += every * (Math.floor((m.now - due) / every) + 1);
  if (a.expiresAt !== undefined && due >= Date.parse(a.expiresAt)) return;
  // After the approval's own timers (`<approvalId>:<purpose>:<n>`, numbered from 1).
  setTimer(m, `${a.approvalId}:approval_reminder:${timers.length + 1}`, "approval_reminder", due, {
    approvalId: a.approvalId,
    stage: fired.stage ?? a.stage,
  });
}

export function timerFired(m: DecisionContext, cmd: Extract<RunCommand, { type: "timer_fired" }>) {
  const t = m.s.timers[cmd.timerId];
  if (!t) return;
  if (t.timerId.includes(":stage-wait:")) return waitTimerFired(m, t);
  const loop = m.s.loop;
  if (loop && cmd.timerId === expiryTimer(m.s.runId, loop.stage, loop.iteration)) {
    if (
      loop.completed < loop.iteration &&
      (m.s.current.kind === "fanout" ||
        m.s.current.kind === "agent" ||
        m.s.current.kind === "gates" ||
        m.s.current.kind === "live")
    )
      stopLoopForBudget(m);
    return;
  }
  if (loop && cmd.timerId === finishIterationTimer(m.s.runId, loop.stage, loop.iteration))
    return iterationFinished(m);
  if (loop && cmd.timerId === nextIterationTimer(m.s.runId, loop.stage, loop.iteration + 1)) {
    const def = m.config.definition.spec.stages.find((s) => s.id === loop.stage.id);
    if (def?.kind === "loop") startIteration(m, def, loop.stage, loop.iteration + 1);
    return;
  }
  // A connection check's timer: the check itself goes through the outbox (domain.ts), and its
  // result is decided on its own.
  if (parsePreflightTimer(cmd.timerId)) return;
  // A merge's timer: the merge goes through the outbox too (domain.ts, P2-37).
  if (parseIntegrateTimer(cmd.timerId)) return;
  // A path conflict's timer: its firing alone offers the branch again (the fold, P2-40b).
  if (parseConflictTimer(cmd.timerId)) return;
  // A spawn stage's timer: its children are created through the outbox (domain.ts, P2-40b).
  if (parseSpawnTimer(cmd.timerId)) return;
  // The end of the window that refused the run's admission: admitted again by the same rule.
  if (isAdmitTimer(cmd.timerId)) {
    const refused = admissionBlock(m);
    if (refused) readmit(m, refused);
    return;
  }
  const unknown = /^(.*):unknown:\d+:(\d+):(\d+)$/.exec(cmd.timerId);
  if (unknown) {
    const fx = m.s.effects[unknown[1]!];
    if (
      fx?.status === "failed" &&
      fx.retryable &&
      fx.tries === Number(unknown[3]) &&
      fx.error?.code === "outcome_unknown"
    ) {
      if (m.now >= Number(unknown[2])) awaitReconciliation(m, fx);
      else requestAgain(m, fx);
    }
    return;
  }
  const retry = /^(.*):retry:(?:checks:-?\d+:)?\d+$/.exec(cmd.timerId);
  if (retry) {
    const fx = m.s.effects[retry[1] as string];
    const current = m.s.current.kind === "effect" && m.s.current.key === fx?.key;
    if (
      fx &&
      fx.status === "failed" &&
      fx.retryable &&
      (current || fx.stage.id === "revert" || isReviewResponse(fx, m.s.runId))
    ) {
      const wait = current ? mergeChecksWait(m, fx) : undefined;
      if (wait && m.now >= mergeChecksDeadline(m, wait.startedAt))
        failCurrentEffect(m, fx, mergeChecksTimeout(fx.error));
      else requestAgain(m, fx);
    }
    return;
  }
  if (t.purpose === "verify_live_window") return windowClosed(m, t.timerId);
  // The search itself goes through the outbox (domain.ts); its result is decided on its own.
  if (t.purpose === "revert_watch") return;
  const phase = /:(queue|rollback):\d+$/.exec(cmd.timerId);
  if (phase?.[1] === "queue") return queueTimedOut(m, t.timerId);
  if (phase?.[1] === "rollback") return rollbackTimedOut(m, t.timerId);
  if (t.approvalId !== undefined) {
    const a = m.s.approvals[t.approvalId];
    if (a?.status !== "open") return;
    const eligible = a.quorum.flatMap((q) => q.eligible ?? []);
    const to = eligible.length > 0 ? eligible : [ownerOf(m)];
    if (t.purpose === "approval_reminder") {
      emit(m, "approval.reminder_sent", { runId: m.s.runId, approvalId: a.approvalId, to });
      nextReminder(m, a, t);
    } else if (t.purpose === "approval_escalation")
      emit(m, "approval.escalated", {
        runId: m.s.runId,
        approvalId: a.approvalId,
        to: escalationTargets(m, a) ?? to,
      });
    else if (t.purpose === "approval_expiry") {
      const policy = m.config.approvals[a.policy];
      const outcome = policy?.timeout?.on_expire === "reject" ? "rejected" : "expired";
      emit(m, "approval.expired", { runId: m.s.runId, approvalId: a.approvalId, outcome });
      for (const other of Object.values(m.s.timers))
        if (other.open && other.approvalId === a.approvalId)
          emit(m, "timer.canceled", { timerId: other.timerId, reason: "approval_closed" });
      stageCompleted(m, a.stage, "failed", undefined, {
        code: "approval_expired",
        message: `Approval ${a.policy} ran out of time.`,
      });
      status(m, outcome, {
        reason: "approval_expired",
        detail: `Approval ${a.policy} ran out of time.`,
        stage: a.stage,
      });
    }
    return;
  }
  // A wait's timer is canceled when the wait ends, so one that fires ends the run.
  if (WAITING.has(m.s.status))
    status(m, "expired", {
      reason: "wait_expired",
      detail: "Nobody acted before the wait's deadline.",
    });
}
