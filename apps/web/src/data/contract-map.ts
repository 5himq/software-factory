/**
 * Mapping from the contract read models (API v0, `@agentrail/contracts`) onto the UI's view types.
 *
 * The UI already uses the generated types where they mean the same thing (risk tier, run status,
 * stage rail, gate kind, findings, evidence links, file changes). What is mapped here are the view
 * types the screens are built on: ids instead of embedded principals, epoch ms instead of RFC 3339,
 * one flat gate list across artifact versions, and timeline entries instead of raw events.
 * apps/web/README.md ("UI types kept") lists each one and why it stays.
 *
 * Pure functions, no I/O. Every function takes the contract type exactly as API v0 sends it.
 */
import type {
  ApprovalChannel,
  ArtifactView,
  BoundArtifact,
  BudgetBlock,
  ApprovalRecord as ContractApprovalRecord,
  AttemptSummary as ContractAttemptSummary,
  Decision as ContractDecision,
  InboxItem as ContractInboxItem,
  Principal as ContractPrincipal,
  RunSummary as ContractRunSummary,
  EventType,
  EvidenceCard,
  FactoryEvent,
  FanoutBranchRow,
  FanoutView,
  GateRow,
  GateSummary,
  QuorumProgress,
  RunDetailResponse,
  SessionGuidanceDeliveredPayload,
  SpendScope,
  StageKind,
  StageRailItem,
} from "@agentrail/contracts";
import type { RunEvent } from "../model/events.ts";
import { spawnedChildren } from "../model/spawn.ts";
import type {
  ApprovalInvalidation,
  ApprovalPolicy,
  ApprovalRecord,
  ArtifactRef,
  ArtifactVersion,
  AttemptSummary,
  BlockedInfo,
  BlockedReason,
  Candidate,
  CandidateStatus,
  ChangeResolution,
  Decision,
  Domain,
  FanoutState,
  GateEvidence,
  InboxItem,
  InboxSection,
  LiveWatch,
  MergeQueued,
  Principal,
  Question,
  RevertRequest,
  RunDetail,
  RunSummary,
  StageRun,
  TimelineEntry,
  TimelineKind,
} from "../model/types.ts";

/** Epoch ms from an RFC 3339 timestamp; 0 when it is missing or unreadable. */
export const ms = (t: string | undefined): number => {
  if (t === undefined) return 0;
  const n = Date.parse(t);
  return Number.isNaN(n) ? 0 : n;
};

const MINUTE = 60_000;

/* ------------------------------------------------------------------ principals */

/**
 * People and agents. The contract has four kinds; the UI needs to know only whether someone is a
 * person who could approve: bots and the system count as agents, and a team stays a "user" so it
 * can own an Inbox row.
 */
export function toPrincipal(p: ContractPrincipal): Principal {
  const name = p.displayName ?? p.id;
  return {
    id: p.id,
    name,
    kind: p.kind === "bot" || p.kind === "system" ? "agent" : "user",
    handle: (p.displayName?.split(" ")[0] ?? p.id).toLowerCase(),
  };
}

/** Every principal a run summary names, for the people map. */
export function principalsOf(run: ContractRunSummary): ContractPrincipal[] {
  return [
    run.requester,
    run.initiator,
    run.lastPusher,
    run.waiting?.owner,
    ...(run.approvals?.eligible ?? []),
  ].filter((p): p is ContractPrincipal => p !== undefined);
}

/* ------------------------------------------------------------------ run summary */

const DOMAINS: ReadonlySet<string> = new Set(["software", "perf", "sre", "devops", "pm", "meta"]);

const domainOf = (run: ContractRunSummary): Domain => {
  const d = run.workItem.domain ?? run.workflow.name.split(".")[0];
  return d !== undefined && DOMAINS.has(d) ? (d as Domain) : "software";
};

/** Counts for list rows: the UI folds failed and error together as "failing". */
export const toGateCounts = (g: GateSummary | undefined): RunSummary["gates"] =>
  g === undefined
    ? { passed: 0, total: 0, advisoryFindings: 0, failing: 0 }
    : {
        passed: g.passed + g.waived,
        total: g.total,
        advisoryFindings: g.advisory,
        failing: g.failed + g.error,
      };

const BLOCKED_REASONS: ReadonlySet<string> = new Set<BlockedReason>([
  "gate_failed",
  "gate_error",
  "needs_connection",
  "budget_exceeded",
  "no_capacity",
  "waiting_on_dependency",
  "policy_denied",
  "conflict",
  "outcome_unknown",
]);

const isBlockedReason = (r: string | undefined): r is BlockedReason =>
  r !== undefined && BLOCKED_REASONS.has(r);

function blockedOf(run: ContractRunSummary): BlockedInfo | undefined {
  if (run.blocked === undefined) return undefined;
  const b = run.blocked;
  const parts = [
    run.detail,
    b.gate && `gate ${b.gate}`,
    b.retries && `retries ${b.retries.used}/${b.retries.max}`,
    b.connection && `connection ${b.connection}`,
    b.pool && `pool ${b.pool}`,
    b.dependsOn && `waits on ${b.dependsOn}`,
    b.conflictsWith && `conflicts with ${b.conflictsWith}`,
  ].filter((x): x is string => typeof x === "string" && x.length > 0);
  return {
    reason: b.reason,
    ownerId: run.waiting?.owner.id ?? "",
    detail: parts.join(" · ") || b.reason,
    ...(b.connection ? { connection: b.connection } : {}),
    ...(b.connection && isScope(b.connectionScope) ? { connectionScope: b.connectionScope } : {}),
    ...(b.reason === "budget_exceeded" && isBudgetBlock(b.budget) ? { budget: b.budget } : {}),
    ...(b.dependsOn ? { dependsOn: b.dependsOn } : {}),
  };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const SPEND_SCOPES = new Set(["workflow", "group", "factory", "team"]);

/** `blocked.budget` as sent, checked: a block that doesn't read as one is dropped, never guessed. */
export function isBudgetBlock(v: unknown): v is BudgetBlock {
  if (typeof v !== "object" || v === null) return false;
  const b = v as Record<string, unknown>;
  const scope = b.scope as Record<string, unknown> | undefined;
  return (
    typeof scope === "object" &&
    scope !== null &&
    SPEND_SCOPES.has(String(scope.kind)) &&
    (b.window === "daily" || b.window === "monthly") &&
    isNum(b.limitUsd) &&
    isNum(b.spentUsd) &&
    isNum(b.reservedUsd) &&
    isNum(b.expectedUsd)
  );
}

/** `blocked.connectionScope` as sent: anything else is dropped (read as the team's). */
const isScope = (v: unknown): v is "own" | "team" => v === "own" || v === "team";

/** Kinds of stage that only a run with an agent or a person in the loop has. */
const NOT_VERIFY_ONLY: ReadonlySet<string> = new Set(["agent", "approval", "fanout", "loop"]);

/**
 * A verify-only run checks an existing change: no agent stage and no approval stage (§9, 1a).
 * With the run's events, a `gate.pass_started` with trigger `verify_only` also says so.
 */
export function isVerifyOnly(
  stages: readonly StageRailItem[],
  events: readonly FactoryEvent[] = [],
): boolean {
  if (events.some((e) => e.type === "gate.pass_started" && e.payload.trigger === "verify_only"))
    return true;
  return stages.length > 0 && stages.every((s) => !NOT_VERIFY_ONLY.has(s.kind));
}

/**
 * Where a verify-only run stands with the forge, from its status and the reason the server gave:
 * passing verifications wait for a person to merge on GitHub (there is no factory approval), and
 * `change.resolved` ends the run as `succeeded` (merged) or `rejected` (closed).
 */
export function forgeStatusOf(
  status: ContractRunSummary["status"],
  reason: string | undefined,
): string | undefined {
  if (status === "awaiting_approval") return "waiting for someone to merge it on GitHub";
  if (status === "succeeded" && reason === "change_merged") return "merged on GitHub";
  if (status === "rejected" && reason === "change_closed")
    return "closed on GitHub without merging";
  return undefined;
}

export function toRunSummary(run: ContractRunSummary): RunSummary {
  const requester = run.requester ?? run.initiator;
  const out: RunSummary = {
    id: run.id,
    template: { name: run.workflow.name, version: run.workflow.version },
    domain: domainOf(run),
    title: run.workItem.title,
    workItem: {
      id: run.workItem.id,
      source: run.workItem.sourceType ?? "",
      ref: run.workItem.externalId ?? run.workItem.id,
    },
    state: run.status,
    requesterId: requester?.id ?? "system",
    startedById: run.initiator?.id ?? requester?.id ?? "system",
    stages: run.stages,
    gates: toGateCounts(run.gates),
    costUsd: run.cost.usd,
    agentMinutes: Math.round(run.time.activeMs / MINUTE),
    wallMinutes: Math.round(run.time.wallMs / MINUTE),
    startedAt: ms(run.createdAt),
    updatedAt: ms(run.updatedAt),
    autonomy: run.autonomyMode ?? "approve",
  };
  const blocked = blockedOf(run);
  if (blocked) out.blocked = blocked;
  if (run.riskTier) out.risk = run.riskTier;
  if (run.detail) out.statusDetail = run.detail;
  if (run.reason) out.statusReason = run.reason;
  if (run.waiting) out.waitingOnId = run.waiting.owner.id;
  if (run.lastPusher) out.lastPusherId = run.lastPusher.id;
  if (run.parentRunId) out.parentRunId = run.parentRunId;
  if (run.childRunIds && run.childRunIds.length > 0) out.childRunIds = [...run.childRunIds];
  if (run.artifact) out.artifactHash = run.artifact.hash;
  if (run.approvals?.eligible) out.eligibleApproverIds = run.approvals.eligible.map((p) => p.id);
  if (isVerifyOnly(run.stages)) {
    out.verifyOnly = true;
    const forge = forgeStatusOf(run.status, run.reason);
    if (forge) out.forgeStatus = forge;
  }
  return out;
}

/* ------------------------------------------------------------------ artifacts and gates */

export function toArtifactRef(a: BoundArtifact): ArtifactRef {
  const out: ArtifactRef = { type: a.type, hash: a.hash, version: a.version ?? 1 };
  if (a.label) out.label = a.label;
  if (a.url) out.url = a.url;
  const git = a.git;
  if (git) {
    if (git.patchId) out.patchId = git.patchId;
    if (git.repo) out.repo = git.repo;
    if (git.pullRequest) {
      out.pr = { number: git.pullRequest.number, headSha: git.commit };
      if (git.pullRequest.url) out.pr.url = git.pullRequest.url;
    }
    if (git.baseRef && git.baseCommit) out.base = { ref: git.baseRef, sha: git.baseCommit };
  }
  return out;
}

/** Why a pass did not run a gate: its tier (from the plan, when it had one) and where it stopped. */
export type NotRun = { stoppedAt?: string; tier?: string };

/** The engine's words for a gate the pass did not run (packages/gates `runGatePass`). */
export function notRunText(info: NotRun, kind: string): string {
  if (info.stoppedAt === undefined)
    return "Not run: the pass ended without a result for this gate.";
  return info.tier === "judge" || (info.tier === undefined && kind === "llm_judge")
    ? `Not run: the judge runs only once every mandatory gate has passed, and ${info.stoppedAt} did not.`
    : `Not run: the pass stopped at ${info.stoppedAt}.`;
}

/**
 * Gates that the latest pass over each artifact version did not run, keyed `gate@hash`: the pass
 * completed (`gate.pass_completed`) and they have no result, because the engine stopped after a
 * tier with a mandatory failure (§5.5). The contract's GateRow has no "not run" state, so a pending
 * row alone can't tell; the run's events can.
 */
export function notRunGates(events: readonly FactoryEvent[]): Map<string, NotRun> {
  const open = new Map<string, Map<string, string | undefined>>();
  const out = new Map<string, NotRun>();
  for (const e of events) {
    if (e.type === "gate.pass_started") {
      const tiers = new Map((e.payload.plan ?? []).map((g) => [g.gate, g.tier] as const));
      const hash = e.payload.artifactHash;
      open.set(hash, new Map(e.payload.gates.map((g) => [g, tiers.get(g)])));
      for (const key of [...out.keys()]) if (key.endsWith(`@${hash}`)) out.delete(key);
    } else if (e.type === "gate.result_recorded") {
      open.get(e.payload.artifactHash)?.delete(e.payload.gate);
    } else if (e.type === "gate.pass_completed") {
      const hash = e.payload.artifactHash;
      for (const [gate, tier] of open.get(hash) ?? []) {
        out.set(`${gate}@${hash}`, {
          ...(e.payload.stoppedAt === undefined ? {} : { stoppedAt: e.payload.stoppedAt }),
          ...(tier === undefined ? {} : { tier }),
        });
      }
      open.delete(hash);
    }
  }
  return out;
}

/**
 * One gate row: a pending or running gate takes its state as its result; a gate the pass did not
 * run (`notRun`) is "not_run", with the reason.
 */
export function toGateEvidence(row: GateRow, notRun?: NotRun): GateEvidence {
  const skipped = notRun !== undefined && row.state !== "done";
  const out: GateEvidence = {
    gate: row.name,
    kind: row.kind,
    enforcement: row.enforcement,
    result: skipped ? "not_run" : row.state === "done" ? (row.result ?? "error") : row.state,
    summary: skipped
      ? "Not run"
      : (row.summary ?? (row.state === "done" ? (row.result ?? "") : row.state)),
    artifactHash: row.artifactHash,
  };
  if (skipped) out.detail = row.detail ?? notRunText(notRun, row.kind);
  else if (row.detail) out.detail = row.detail;
  else if (row.kind === "builtin.agentrail_simulation" && row.metrics) {
    const { attempt, cost_usd: costUsd } = row.metrics;
    out.detail = [attempt && `Attempt ${attempt}`, costUsd !== undefined && `Cost $${costUsd}`]
      .filter(Boolean)
      .join(" · ");
  }
  if (row.reproduce) out.reproduce = row.reproduce;
  if (row.findings) out.findings = row.findings;
  if (row.evidence) out.evidence = row.evidence;
  if (row.durationMs !== undefined) out.durationMs = row.durationMs;
  if (row.flaky) out.flaky = true;
  if (row.cached) out.cached = true;
  if (row.judge) out.judge = row.judge;
  if (row.waiver) out.waiver = { by: row.waiver.by.id, reason: row.waiver.reason };
  return out;
}

/** Every card's gate rows, newest card first, one row per (gate, artifact hash). */
export function flattenEvidence(
  cards: readonly EvidenceCard[],
  notRun: ReadonlyMap<string, NotRun> = new Map(),
): GateEvidence[] {
  const seen = new Set<string>();
  const out: GateEvidence[] = [];
  for (const card of cards) {
    for (const row of card.gates) {
      const key = `${row.name}@${row.artifactHash}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(toGateEvidence(row, notRun.get(key)));
    }
  }
  return out;
}

/**
 * Each version of the run's change, newest first: one per evidence card (the server renders a card
 * per artifact version), then any version of the same artifact that has no card yet. A card gives
 * the commits and the files; the run's artifact list fills in commits a card lacks.
 */
export function versionsOf(
  cards: readonly EvidenceCard[],
  artifacts: readonly ArtifactView[] | undefined,
  name: string | undefined,
): ArtifactVersion[] {
  const out: ArtifactVersion[] = [];
  const view = (hash: string) => artifacts?.find((a) => a.hash === hash);
  for (const card of cards) {
    const bound =
      card.approving.find((b) => b.name === name) ??
      card.approving.find((b) => b.type !== "evidence/bundle");
    if (!bound || out.some((v) => v.hash === bound.hash)) continue;
    const git = bound.git;
    const fallback = view(bound.hash)?.git;
    const head = git?.commit ?? fallback?.headSha;
    const baseSha = git?.baseCommit ?? fallback?.baseSha;
    const v: ArtifactVersion = { hash: bound.hash };
    if (bound.version !== undefined) v.version = bound.version;
    if (head) v.headSha = head;
    if (baseSha) v.base = { ref: git?.baseRef ?? "base", sha: baseSha };
    if (git?.patchId) v.patchId = git.patchId;
    if (git?.repo ?? fallback?.repo) v.repo = git?.repo ?? fallback?.repo;
    if (git?.pullRequest?.url) v.prUrl = git.pullRequest.url;
    if (card.files) v.files = card.files;
    if (card.diffStat) v.diffStat = card.diffStat;
    out.push(v);
  }
  for (const a of [...(artifacts ?? [])].reverse()) {
    if (a.name !== name || !a.git || out.some((v) => v.hash === a.hash)) continue;
    out.push({
      hash: a.hash,
      headSha: a.git.headSha,
      base: { ref: "base", sha: a.git.baseSha },
      repo: a.git.repo,
      ...(a.pullRequest?.url ? { prUrl: a.pullRequest.url } : {}),
    });
  }
  return out;
}

/** Why approvals stopped counting, from `approval.invalidated`, in log order. */
export function invalidationsOf(events: readonly FactoryEvent[]): ApprovalInvalidation[] {
  return events.flatMap((e) =>
    e.type === "approval.invalidated"
      ? [
          {
            approvalId: e.payload.approvalId,
            cause: e.payload.cause,
            fromHash: e.payload.stale.hash,
            toHash: e.payload.currentHash,
            at: ms(e.occurredAt),
          },
        ]
      : [],
  );
}

/* ------------------------------------------------------------------ approvals */

/** The UI shows three decisions. An edit or a response asks for something other than approval. */
const DECISION: Record<ContractDecision, Decision> = {
  approve: "approve",
  reject: "reject",
  request_changes: "request_changes",
  edit: "request_changes",
  respond: "request_changes",
};

const CHANNEL: Record<ApprovalChannel, ApprovalRecord["channel"]> = {
  web: "web",
  github_review: "github",
  slack: "slack",
  teams: "slack",
  mobile_push: "mobile",
};

export function toApprovalRecord(a: ContractApprovalRecord, i: number): ApprovalRecord {
  const out: ApprovalRecord = {
    id: `${a.by.id}:${a.hash}:${i}`,
    approverId: a.by.id,
    decision: DECISION[a.decision],
    artifactHash: a.hash,
    at: ms(a.at),
    channel: a.channel ? CHANNEL[a.channel] : "web",
  };
  if (a.comment) out.reason = a.comment;
  return out;
}

/**
 * The earlier hashes whose approvals the server carried over to `current`: the chain of
 * `approval.carried_over` events ending at it, plus any decision the server still counts
 * (`stale: false`) on another hash. The server's word is final (§5.5).
 */
export function carriedFromOf(
  current: string,
  events: readonly FactoryEvent[],
  approvals: readonly ContractApprovalRecord[],
): string[] {
  const back = new Map<string, string>();
  for (const e of events)
    if (e.type === "approval.carried_over") back.set(e.payload.to.hash, e.payload.from.hash);
  const out: string[] = [];
  let h = back.get(current);
  while (h !== undefined && !out.includes(h) && h !== current) {
    out.unshift(h);
    h = back.get(h);
  }
  for (const a of approvals)
    if (!a.stale && a.hash !== current && !out.includes(a.hash)) out.push(a.hash);
  return out;
}

function policyOf(q: QuorumProgress | undefined): ApprovalPolicy | undefined {
  if (q === undefined) return undefined;
  const group = q.groups?.[0];
  return {
    groupLabel: group?.label ?? group?.group ?? "approvers",
    eligible: (q.eligible ?? []).map((p) => p.id),
    required: q.required,
    exclude: ["requester", "run_starter", "agent", "last_pusher"],
  };
}

const ATTEMPT_OUTCOME: Record<ContractAttemptSummary["outcome"], AttemptSummary["outcome"]> = {
  passed: "passed",
  gate_failed: "failed_gates",
  changes_requested: "changes_requested",
  error: "error",
  running: "running",
  canceled: "canceled",
};

export function toAttempt(a: ContractAttemptSummary): AttemptSummary {
  const out: AttemptSummary = {
    n: a.attempt,
    outcome: ATTEMPT_OUTCOME[a.outcome],
    summary: a.summary,
  };
  if (a.failedGates) out.failedGates = a.failedGates;
  if (a.feedbackSent) out.feedbackSent = true;
  return out;
}

/* ------------------------------------------------------------------ fanout */

const BRANCH_STATUS: Record<FanoutBranchRow["state"], CandidateStatus> = {
  queued: "queued",
  running: "running",
  candidate: "passed",
  kept: "kept",
  dropped: "passed",
  disqualified: "disqualified",
  failed: "disqualified",
  canceled: "disqualified",
};

/**
 * A scored search (perf.optimize: a baseline to beat, a score per candidate, generations) or any
 * other fanout (independent, blackboard or partitioned branches), which has neither.
 */
export const fanoutKind = (f: FanoutView): "search" | "branches" =>
  f.baseline !== undefined || f.branches.some((b) => b.score !== undefined) ? "search" : "branches";

export function toFanout(f: FanoutView, runStartedAt: number): FanoutState {
  const candidates: Candidate[] = f.branches.map((b) => {
    const c: Candidate = {
      id: b.branch,
      generation: b.iteration ?? f.iteration ?? 1,
      idea: b.summary ?? b.branch,
      status: BRANCH_STATUS[b.state],
      gatesPassed: b.gates.passed,
      gatesTotal: b.gates.total,
      diffLines: b.diffLines ?? 0,
      costUsd: b.cost?.usd ?? 0,
    };
    if (b.summary) c.summary = b.summary;
    if (b.score) {
      c.speedup = b.score.value;
      if (b.score.plusMinus !== undefined) c.ci = b.score.plusMinus;
    }
    if (b.failedGate)
      c.disqualifiedBy = { gate: b.failedGate.name, reason: b.failedGate.detail ?? "" };
    if (b.worker) c.runner = b.worker;
    if (b.startedAt) c.startMs = ms(b.startedAt) - runStartedAt;
    if (b.endedAt) c.endMs = ms(b.endedAt) - runStartedAt;
    return c;
  });
  return {
    kind: fanoutKind(f),
    stageId: f.stageId,
    share: f.share,
    ...(f.strategy ? { strategy: f.strategy } : {}),
    ...(f.keep !== undefined ? { keep: f.keep } : {}),
    generation: f.iteration ?? 1,
    maxGenerations: f.maxIterations ?? f.iteration ?? 1,
    width: f.width,
    baselineNoisePct: +((f.baseline?.noise ?? 0) * 100).toFixed(2),
    minEffectPct: +((f.baseline?.minEffect ?? 0) * 100).toFixed(2),
    guard: f.guards?.join("; ") ?? "",
    candidates,
    blackboard: f.blackboard.map((n) => ({
      id: n.id,
      candidateId: n.branch,
      text: n.text,
      at: ms(n.at),
    })),
    selection: f.next ?? f.strategy ?? "",
  };
}

/**
 * A run's artifacts split into its own and its fanout branches' (`stage.branch`). A branch's
 * change is a candidate until selection and `integrate` record the run's own artifact, so it is
 * never the run's current plan, change or "what the run produced" (Wave 3's carried item).
 */
export function splitBranchArtifacts<T extends { stage: { branch?: string } }>(
  artifacts: readonly T[],
): { own: T[]; branches: T[] } {
  const own: T[] = [];
  const branches: T[] = [];
  for (const a of artifacts) (a.stage.branch ? branches : own).push(a);
  return { own, branches };
}

/* ------------------------------------------------------------------ events */

/** The run an event belongs to: its payload's runId, or a `run:<id>` stream. */
export function runIdOf(e: FactoryEvent): string {
  const p = e.payload as { runId?: unknown };
  if (typeof p.runId === "string") return p.runId;
  return e.stream.startsWith("run:") ? e.stream.slice(4) : "";
}

function actorOf(e: FactoryEvent, people?: ReadonlyMap<string, Principal>): string {
  const a = e.actor;
  switch (a.kind) {
    case "user":
      return people?.get(a.id)?.name ?? a.id;
    case "agent":
      return a.harness;
    case "system":
      return a.component;
    case "effector":
      return a.name;
  }
}

type Narrative = { kind: TimelineKind; text: string; detail?: string };

const stage = (s: { id: string; attempt: number }) =>
  s.attempt > 1 ? `${s.id} (attempt ${s.attempt})` : s.id;
const hashShort = (h: string) => {
  const hex = h.includes(":") ? (h.split(":")[1] ?? h) : h;
  return hex.slice(0, 7);
};

/** A context event reads as its writer's: a person's, an agent's or the factory's own. */
const contextKind = (e: FactoryEvent): TimelineKind =>
  e.actor.kind === "user" ? "human" : e.actor.kind === "agent" ? "agent" : "system";
const recordKind = (kind: string) => kind.replace("_", " ");
const contextScope = (
  scope:
    | { level: "team" }
    | { level: "repository" | "paths"; repository: string; paths?: string[] },
) =>
  scope.level === "team"
    ? "the whole team"
    : scope.paths
      ? `${scope.paths.join(", ")} in ${scope.repository}`
      : scope.repository;
const reservationHolder = (
  holder: { kind: "run"; runId: string; branch?: string } | { kind: "user"; id: string },
) =>
  holder.kind === "run"
    ? `Run ${holder.runId}${holder.branch ? ` (branch ${holder.branch})` : ""}`
    : holder.id;

/** Every catalog event type `narrate` has a sentence for; a test checks it against the schema. */
export const NARRATED_EVENT_TYPES = [
  "intake.event_received",
  "work_item.created",
  "work_item.classified",
  "run.created",
  "run.status_changed",
  "run.risk_classified",
  "run.input_requested",
  "run.input_received",
  "stage.started",
  "stage.skipped",
  "stage.submitted",
  "stage.completed",
  "stage.retry_scheduled",
  "gate.pass_started",
  "gate.result_recorded",
  "gate.waived",
  "gate.inconclusive_resolved",
  "gate.pass_completed",
  "approval.requested",
  "approval.decided",
  "approval.auto_approved",
  "approval.satisfied",
  "approval.invalidated",
  "approval.carried_over",
  "approval.reminder_sent",
  "approval.escalated",
  "approval.expired",
  "artifact.recorded",
  "artifact.tombstoned",
  "effect.requested",
  "effect.started",
  "effect.succeeded",
  "effect.failed",
  "lease.granted",
  "lease.renewed",
  "lease.released",
  "lease.expired",
  "lease.conflict_detected",
  "coordinator.epoch_bumped",
  "timer.set",
  "timer.fired",
  "timer.canceled",
  "fanout.started",
  "fanout.branch_completed",
  "fanout.selected",
  "fanout.integrated",
  "loop.iteration_started",
  "loop.completed",
  "loop.iteration_completed",
  "wait.entered",
  "wait.signal_received",
  "wait.calendar_observed",
  "wait.override_granted",
  "wait.completed",
  "autonomy.promoted",
  "autonomy.demoted",
  "autonomy.switch_changed",
  "autonomy.audit_sampled",
  "autonomy.audit_completed",
  "autonomy.incident_recorded",
  "judge.calibration_recorded",
  "effect.fenced",
  "directory.scim_synced",
  "directory.user_tombstoned",
  "directory.revocation_bumped",
  "blackboard.note_appended",
  "change.resolved",
  "change.reverted",
  "node.joined",
  "node.retired",
  "directory.initialized",
  "directory.identity_bound",
  "directory.identity_unbound",
  "directory.org_materialized",
  "directory.users_merged",
  "directory.sso_provisioned",
  "directory.forge_group_set",
  "user.added",
  "user.updated",
  "user.roles_set",
  "user.identity_bound",
  "user.identity_unbound",
  "user.deactivated",
  "user.reactivated",
  "group.put",
  "group.removed",
  "directory.default_role_set",
  "context.record_created",
  "context.record_revised",
  "context.record_retired",
  "context.paths_reserved",
  "context.reservation_renewed",
  "context.reservation_released",
  "context.reservation_expired",
  "team_policy.set",
  "budget.reserved",
  "budget.released",
  "preview.opened",
  "preview.closed",
  "review.queued",
  "review.joined",
  "review.claimed",
  "review.ended",
  "review.cleaned",
  "review.stop_acknowledged",
  "session.control_requested",
  "session.control_taken",
  "session.control_renewed",
  "session.control_closing",
  "session.control_lost",
  "session.control_released",
  "session.control_restored",
  "session.control_resumed",
  "session.command_admitted",
  "session.command_dispatched",
  "session.command_incomplete",
  "session.command_acknowledged",
  "approval.independence_lost",
  "session.guidance_sent",
  "session.guidance_delivered",
  "spawn.planned",
  "findings.reported",
  "ledger.entry_imported",
] as const satisfies readonly EventType[];

/** Fails the typecheck if the catalog gains a type the list above lacks. */
type Unlisted = Exclude<EventType, (typeof NARRATED_EVENT_TYPES)[number]>;
const allListed: [Unlisted] extends [never] ? true : Unlisted = true;
void allListed;

const usd = (n: number) => `$${n.toFixed(2)}`;

const spendScope = (scope: SpendScope): string => {
  switch (scope.kind) {
    case "workflow":
      return `workflow ${scope.name}`;
    case "group":
      return `group ${scope.id}`;
    case "factory":
      return "repository";
    case "team":
      return "team";
  }
};

const GUIDANCE_OUTCOME: Record<SessionGuidanceDeliveredPayload["outcome"], string> = {
  interrupted: "Stopped its turn and took the guidance",
  next_turn: "Took the guidance in its next turn",
  injected: "Took the guidance in its running turn",
  unsupported: "Couldn't take the guidance: its harness can't continue a session",
  not_delivered: "The attempt ended before the guidance reached it",
};

const PREVIEW_CLOSED: Record<string, string> = {
  attempt_ended: "the attempt ended",
  lease_lost: "the lease was lost",
  canceled: "canceled",
  failed: "failed",
};

/**
 * One sentence per catalog event, for the Timeline. The switch is exhaustive over the catalog, so a
 * new event type fails the typecheck here until it has a sentence.
 */
export function narrate(e: FactoryEvent): Narrative {
  switch (e.type) {
    case "loop.iteration_completed":
      return { kind: "system", text: "Loop iteration finished" };
    case "wait.entered":
      return { kind: "system", text: "Wait started" };
    case "wait.signal_received":
      return { kind: "system", text: "Wait signal received" };
    case "wait.calendar_observed":
      return { kind: "system", text: "Change calendar checked" };
    case "wait.override_granted":
      return { kind: "system", text: "Calendar override granted" };
    case "wait.completed":
      return { kind: "system", text: "Wait finished" };
    case "autonomy.promoted":
      return { kind: "system", text: "Autonomy promoted" };
    case "autonomy.demoted":
      return { kind: "system", text: "Autonomy demoted" };
    case "autonomy.switch_changed":
      return { kind: "system", text: "Autonomy switch changed" };
    case "autonomy.audit_sampled":
      return { kind: "system", text: "Audit sample drawn" };
    case "autonomy.audit_completed":
      return { kind: "system", text: "Human audit completed" };
    case "autonomy.incident_recorded":
      return { kind: "system", text: "Incident recorded" };
    case "judge.calibration_recorded":
      return { kind: "system", text: "Judge calibration recorded" };
    case "effect.fenced":
      return { kind: "system", text: "Effect returned for human approval" };
    case "directory.scim_synced":
      return { kind: "system", text: "Directory synchronized through SCIM" };
    case "directory.user_tombstoned":
      return { kind: "system", text: "Directory user tombstoned" };
    case "directory.revocation_bumped":
      return { kind: "system", text: "Directory revocation generation advanced" };
    case "intake.event_received":
      return {
        kind: "system",
        text: `Intake ${e.payload.outcome}: ${e.payload.sourceType}${e.payload.externalId ? ` ${e.payload.externalId}` : ""}`,
        detail: e.payload.reason,
      };
    case "work_item.created":
      return { kind: "system", text: `Work item created: ${e.payload.workItem.title}` };
    case "work_item.classified":
      return {
        kind: "system",
        text: `Work item classified${e.payload.riskTier ? ` as ${e.payload.riskTier} risk` : ""}`,
        ...(e.payload.class ? { detail: e.payload.class } : {}),
      };
    case "run.created":
      return {
        kind: "system",
        text: `Run created from ${e.payload.template.name} v${e.payload.template.version}`,
      };
    case "run.status_changed":
      return {
        kind: "system",
        text: `Run is ${e.payload.to.replace(/_/g, " ")}${e.payload.reason ? `: ${e.payload.reason}` : ""}`,
        ...(e.payload.detail ? { detail: e.payload.detail } : {}),
      };
    case "run.risk_classified":
      return { kind: "system", text: `Risk classified as ${e.payload.tier}` };
    case "run.input_requested":
      return { kind: "agent", text: "Asked a question", detail: e.payload.question };
    case "run.input_received":
      return { kind: "human", text: "Answered the question", detail: e.payload.answer };
    case "stage.started":
      return { kind: "stage", text: `${stage(e.payload.stage)} started` };
    case "stage.skipped":
      return { kind: "stage", text: `${stage(e.payload.stage)} skipped`, detail: e.payload.reason };
    case "stage.submitted":
      return {
        kind: "agent",
        text: `${stage(e.payload.stage)} submitted ${e.payload.artifacts.map((a) => a.name).join(", ")}`,
      };
    case "stage.completed":
      return {
        kind: "stage",
        text: `${stage(e.payload.stage)} ${e.payload.outcome}`,
        ...(e.payload.error ? { detail: e.payload.error.message } : {}),
      };
    case "stage.retry_scheduled":
      return {
        kind: "system",
        text: `Retry ${e.payload.retriesUsed}/${e.payload.retriesMax} scheduled: ${e.payload.cause}${e.payload.gate ? ` (${e.payload.gate})` : ""}`,
      };
    case "gate.pass_started":
      return {
        kind: "gate",
        text: `Gate pass started (${e.payload.trigger.replace(/_/g, " ")}) on ${hashShort(e.payload.artifactHash)}`,
        detail: e.payload.gates.join(", "),
      };
    case "gate.result_recorded":
      return {
        kind: "gate",
        text: `${e.payload.gate}: ${e.payload.result}${e.payload.cached ? " (cached)" : ""}${e.payload.flaky ? " · flaky" : ""}`,
        ...(e.payload.summary ? { detail: e.payload.summary } : {}),
      };
    case "gate.waived":
      return { kind: "human", text: `Waived ${e.payload.gate}`, detail: e.payload.reason };
    case "gate.inconclusive_resolved":
      return {
        kind: "human",
        text: `Resolved ${e.payload.gate} as ${e.payload.resolution}`,
        detail: e.payload.reason,
      };
    case "gate.pass_completed":
      return {
        kind: "gate",
        text: `Gate pass ${e.payload.outcome}${e.payload.stoppedAt ? `: stopped at ${e.payload.stoppedAt}` : ""}`,
      };
    case "approval.requested":
      return { kind: "approval", text: `Approval requested (${e.payload.policy})` };
    case "approval.decided":
      return {
        kind: "approval",
        text: `${e.payload.decision.replace(/_/g, " ")} on ${e.payload.bindsTo.map((b) => hashShort(b.hash)).join(", ")}`,
        ...(e.payload.comment ? { detail: e.payload.comment } : {}),
      };
    case "approval.auto_approved":
      return {
        kind: "approval",
        text: `Auto-approved by ${e.payload.policy}${e.payload.sampledForAudit ? " (sampled for audit)" : ""}`,
      };
    case "approval.satisfied":
      return { kind: "approval", text: "Approval policy met" };
    case "approval.invalidated":
      return {
        kind: "approval",
        text: `Approvals on ${hashShort(e.payload.stale.hash)} no longer count`,
        detail:
          e.payload.cause === "base_changed"
            ? "the base changed"
            : e.payload.cause === "approver_ineligible"
              ? "an approver is no longer eligible"
              : "a new version",
      };
    case "approval.carried_over":
      return {
        kind: "approval",
        text: `Approvals carried over from ${hashShort(e.payload.from.hash)} to ${hashShort(e.payload.to.hash)}`,
        detail: "the rebase applied cleanly and the patch-id is unchanged; gates re-run",
      };
    case "approval.reminder_sent":
      return { kind: "system", text: "Reminded the approvers" };
    case "approval.escalated":
      return {
        kind: "system",
        text: `Escalated to ${e.payload.to.map((p) => p.displayName ?? p.id).join(", ")}`,
      };
    case "approval.expired":
      return { kind: "system", text: `Approval ${e.payload.outcome}` };
    case "artifact.recorded":
      if (e.typeVersion === 2) return { kind: "agent", text: "Restricted artifact recorded" };
      return {
        kind: "agent",
        text: `Artifact recorded: ${e.payload.manifest.name ?? e.payload.manifest.type}`,
      };
    case "artifact.tombstoned":
      return { kind: "system", text: `Artifact bytes deleted (${e.payload.reason})` };
    case "effect.requested":
      return { kind: "effect", text: `${e.payload.effect} requested` };
    case "effect.started":
      return { kind: "effect", text: `${e.payload.effect} started` };
    case "effect.succeeded":
      return {
        kind: "effect",
        text: `${e.payload.effect} succeeded`,
        ...(e.payload.externalUrl ? { detail: e.payload.externalUrl } : {}),
      };
    case "effect.failed":
      return {
        kind: "effect",
        text: `${e.payload.effect} failed`,
        detail: e.payload.error.message,
      };
    case "lease.granted":
      return {
        kind: "system",
        text: `Lease granted to ${e.payload.worker} (pool ${e.payload.pool})`,
      };
    case "lease.renewed":
      return { kind: "system", text: "Lease renewed" };
    case "lease.released":
      return { kind: "system", text: `Lease released (${e.payload.reason})` };
    case "lease.expired":
      return { kind: "system", text: "Lease expired" };
    case "lease.conflict_detected":
      return { kind: "system", text: "Lease conflict: the work ran twice; both results are kept" };
    case "coordinator.epoch_bumped":
      return { kind: "system", text: `Coordinator epoch ${e.payload.epoch}` };
    case "timer.set":
      return { kind: "system", text: `Timer set: ${e.payload.purpose.replace(/_/g, " ")}` };
    case "timer.fired":
      return { kind: "system", text: `Timer fired: ${e.payload.purpose.replace(/_/g, " ")}` };
    case "timer.canceled":
      return { kind: "system", text: "Timer canceled" };
    case "fanout.started":
      return { kind: "stage", text: `Fanout started with ${e.payload.branches.length} branches` };
    case "fanout.branch_completed":
      return {
        kind: "stage",
        text: `Branch ${e.payload.branch}: ${e.payload.outcome}`,
        ...(e.payload.summary ? { detail: e.payload.summary } : {}),
      };
    case "fanout.selected":
      return {
        kind: "stage",
        text: `Selected ${e.payload.kept.map((k) => k.branch).join(", ") || "nothing"} (${e.payload.strategy})`,
      };
    case "fanout.integrated":
      return { kind: "stage", text: `Branches integrated: ${e.payload.outcome}` };
    case "loop.iteration_started":
      return { kind: "stage", text: `Iteration ${e.payload.iteration} started` };
    case "loop.completed":
      return {
        kind: "stage",
        text: `Loop stopped after ${e.payload.iterations} iterations (${e.payload.stoppedBy.replace(/_/g, " ")})`,
      };
    case "blackboard.note_appended":
      return { kind: "agent", text: `Note from ${e.payload.branch}`, detail: e.payload.text };
    case "change.resolved":
      return {
        kind: "system",
        text: `Pull request ${e.payload.resolution} at ${e.payload.headSha.slice(0, 7)}${e.payload.by ? ` by ${e.payload.by.displayName ?? e.payload.by.id}` : ""}`,
        detail: `Seen via ${e.payload.observedVia}`,
      };
    case "change.reverted":
      return {
        kind: "system",
        text: `Change reverted${e.payload.revertSha ? ` in ${e.payload.revertSha.slice(0, 7)}` : ""}`,
        detail: `Detected by ${e.payload.detectedBy.replace("_", " ")}${e.payload.reason ? `: ${e.payload.reason}` : ""}`,
      };
    case "node.joined":
      return { kind: "system", text: `Node ${e.payload.node} joined as a ${e.payload.role}` };
    case "node.retired":
      return { kind: "system", text: `Node ${e.payload.node} was ${e.payload.reason}` };
    case "directory.identity_bound":
      return {
        kind: e.actor.kind === "user" ? "human" : "system",
        text: `Linked a ${e.payload.identity.kind} account to ${e.payload.id}`,
      };
    case "directory.identity_unbound":
      return {
        kind: e.actor.kind === "user" ? "human" : "system",
        text: `Unlinked a ${e.payload.identity.kind} account from ${e.payload.id}`,
      };
    case "directory.org_materialized":
      return {
        kind: e.actor.kind === "user" ? "human" : "system",
        text: `Applied organization revision ${e.payload.revision} to ${e.payload.teamId}`,
      };
    case "directory.users_merged":
      return {
        kind: e.actor.kind === "user" ? "human" : "system",
        text: `Merged ${e.payload.from} into ${e.payload.into}`,
      };
    case "directory.sso_provisioned":
      return {
        kind: e.actor.kind === "user" ? "human" : "system",
        text: `Created ${e.payload.id} through single sign-on`,
      };
    case "directory.forge_group_set":
      return {
        kind: e.actor.kind === "user" ? "human" : "system",
        text: `Mapped ${e.payload.forge.kind} group ${e.payload.handle} to ${e.payload.groupId}`,
      };
    case "directory.initialized":
      return { kind: "human", text: `Initialized the directory with owner ${e.payload.owner}` };
    case "user.added":
      return { kind: "human", text: `Added ${e.payload.user.id} to the directory` };
    case "user.updated":
      return { kind: "human", text: `Updated the display name for ${e.payload.id}` };
    case "user.roles_set":
      return {
        kind: "human",
        text: `Set roles for ${e.payload.id} to ${e.payload.roles.join(", ")}`,
      };
    case "user.identity_bound":
      return {
        kind: "human",
        text: `Bound a ${e.payload.identity.kind} identity to ${e.payload.id}`,
      };
    case "user.identity_unbound":
      return {
        kind: "human",
        text: `Unbound a ${e.payload.identity.kind} identity from ${e.payload.id}`,
      };
    case "user.deactivated":
      return { kind: "human", text: `Deactivated ${e.payload.id}` };
    case "user.reactivated":
      return { kind: "human", text: `Reactivated ${e.payload.id}` };
    case "group.put":
      return { kind: "human", text: `Saved directory group ${e.payload.group.id}` };
    case "group.removed":
      return { kind: "human", text: `Removed directory group ${e.payload.id}` };
    case "directory.default_role_set":
      return {
        kind: "human",
        text: `${e.payload.role ? "Set the default role to viewer" : "Cleared the default role"}`,
      };
    case "context.record_created":
      if (e.typeVersion === 2)
        return { kind: contextKind(e), text: "Restricted context record created" };
      return {
        kind: contextKind(e),
        text: `Wrote the ${recordKind(e.payload.kind)} "${e.payload.content.title}"`,
        detail: `${e.payload.recordId}, for ${contextScope(e.payload.content.scope)}`,
      };
    case "context.record_revised":
      if (e.typeVersion === 2)
        return { kind: contextKind(e), text: "Restricted context record revised" };
      return {
        kind: contextKind(e),
        text: `Revised the ${recordKind(e.payload.kind)} "${e.payload.content.title}" (revision ${e.payload.revision})`,
        detail: `${e.payload.recordId}, replacing ${hashShort(e.payload.previousDigest)} with ${hashShort(e.payload.digest)}`,
      };
    case "context.record_retired":
      return {
        kind: contextKind(e),
        text: `Retired the ${recordKind(e.payload.kind)} ${e.payload.recordId}`,
        ...(e.typeVersion === 1 && e.payload.reason ? { detail: e.payload.reason } : {}),
      };
    case "context.paths_reserved":
      return {
        kind: contextKind(e),
        text: `${reservationHolder(e.payload.holder)} reserved ${e.payload.paths.join(", ")} in ${e.payload.repository}`,
        detail: `${e.payload.purpose ? `${e.payload.purpose}. ` : ""}Held until ${e.payload.expiresAt} unless renewed`,
      };
    case "context.reservation_renewed":
      return {
        kind: "system",
        text: `Path reservation ${e.payload.reservationId} in ${e.payload.repository} renewed`,
        detail: `Now held until ${e.payload.expiresAt}`,
      };
    case "context.reservation_released":
      return {
        kind: contextKind(e),
        text: `Path reservation ${e.payload.reservationId} in ${e.payload.repository} released`,
        ...(e.payload.reason ? { detail: e.payload.reason } : {}),
      };
    case "context.reservation_expired":
      return {
        kind: "system",
        text: `Path reservation ${e.payload.reservationId} in ${e.payload.repository} expired`,
        detail: `No heartbeat arrived before ${e.payload.expiresAt}`,
      };
    case "team_policy.set":
      return {
        kind: "human",
        text: `Set the team policy to version ${e.payload.version}`,
        ...(e.payload.reason ? { detail: e.payload.reason } : {}),
      };
    case "budget.reserved":
      return e.payload.override
        ? {
            kind: "human",
            text: `Started over the ${spendScope(e.payload.override.scope)} ${e.payload.override.window} budget, holding ${usd(e.payload.usd)}`,
            detail: e.payload.override.reason,
          }
        : { kind: "system", text: `Admitted under its budgets, holding ${usd(e.payload.usd)}` };
    case "budget.released":
      return {
        kind: "system",
        text: `Released its budget hold of ${usd(e.payload.usd)}`,
        detail: `Spent ${usd(e.payload.spentUsd)} in all`,
      };
    case "preview.opened":
      return {
        kind: "system",
        text: `Preview of ${stage(e.payload.stage)} opened`,
        detail: e.payload.url,
      };
    case "preview.closed":
      return {
        kind: "system",
        text: `Preview of ${stage(e.payload.stage)} closed: ${PREVIEW_CLOSED[e.payload.reason] ?? e.payload.reason}`,
        ...(e.payload.detail ? { detail: e.payload.detail } : {}),
      };
    case "review.queued":
      return { kind: "system", text: "Review queued" };
    case "review.joined":
      return { kind: "system", text: "Review joined" };
    case "review.claimed":
      return { kind: "system", text: "Review claimed" };
    case "review.ended":
      return { kind: "system", text: "Review ended" };
    case "review.cleaned":
      return { kind: "system", text: "Review cleaned" };
    case "review.stop_acknowledged":
      return { kind: "system", text: "Review stop acknowledged" };
    case "session.control_requested":
      return { kind: "system", text: "Session control requested" };
    case "session.control_taken":
      return { kind: "system", text: "Session control taken" };
    case "session.control_renewed":
      return { kind: "system", text: "Session control renewed" };
    case "session.control_closing":
      return { kind: "system", text: "Session control closing" };
    case "session.control_lost":
      return { kind: "system", text: "Session control lost" };
    case "session.control_released":
      return { kind: "system", text: "Session control released" };
    case "session.control_restored":
      return { kind: "system", text: "Session control restored" };
    case "session.control_resumed":
      return { kind: "system", text: "Session control resumed" };
    case "session.command_admitted":
      return { kind: "system", text: "Session command admitted" };
    case "session.command_dispatched":
      return { kind: "system", text: "Session command dispatched" };
    case "session.command_incomplete":
      return { kind: "system", text: "Session command incomplete" };
    case "session.command_acknowledged":
      return { kind: "system", text: "Session command acknowledged" };
    case "approval.independence_lost":
      return { kind: "system", text: "Approval independence lost" };
    case "session.guidance_sent":
      return {
        kind: "human",
        text: `Sent guidance to ${stage(e.payload.stage)}${e.payload.mode === "interrupt" ? ", interrupting its turn" : ""}`,
        detail: e.payload.message,
      };
    case "session.guidance_delivered":
      return { kind: "agent", text: GUIDANCE_OUTCOME[e.payload.outcome] };
    case "spawn.planned":
      return {
        kind: "stage",
        text: `Spawning ${e.payload.children.length} ${e.payload.children.length === 1 ? "child run" : "child runs"} of ${e.payload.template}`,
        detail: e.payload.children
          .map((c) => c.title)
          .join("; ")
          .slice(0, 500),
      };
    case "findings.reported":
      return {
        kind: "system",
        text: `Findings report: ${e.payload.findings} ${e.payload.findings === 1 ? "finding" : "findings"}`,
        detail: `${e.payload.window.from} to ${e.payload.window.to}`,
      };
    case "ledger.entry_imported":
      return {
        kind: "system",
        text: "Ledger entry imported",
        ...(e.payload.file ? { detail: `From ${e.payload.file}` } : {}),
      };
  }
}

export function toTimelineEntry(
  e: FactoryEvent,
  people?: ReadonlyMap<string, Principal>,
): TimelineEntry {
  const n = narrate(e);
  const out: TimelineEntry = {
    id: e.id,
    at: ms(e.occurredAt),
    kind: n.kind,
    actor: actorOf(e, people),
    text: n.text,
    event: e.type,
  };
  if (n.detail) out.detail = n.detail;
  return out;
}

/** The open question, if the agent asked one that hasn't been answered. */
function openQuestion(events: readonly FactoryEvent[]): Question | undefined {
  const answered = new Set<string>();
  for (const e of events) if (e.type === "run.input_received") answered.add(e.payload.questionId);
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e?.type === "run.input_requested" && !answered.has(e.payload.questionId))
      return {
        text: e.payload.question,
        askedAt: ms(e.occurredAt),
        askedBy: e.payload.stage.id,
        questionId: e.payload.questionId,
        ...(e.payload.options ? { options: e.payload.options } : {}),
      };
  }
  return undefined;
}

/**
 * A live event as the UI's subscribers receive it. Status changes and gate results keep their
 * meaning; everything else arrives as a timeline line (subscribers refetch the snapshot anyway).
 */
export function toRunEvent(e: FactoryEvent, people?: ReadonlyMap<string, Principal>): RunEvent {
  const runId = runIdOf(e);
  const at = ms(e.occurredAt);
  if (e.type === "run.status_changed") {
    const p = e.payload;
    const blocked: BlockedInfo | undefined =
      p.to === "blocked" && isBlockedReason(p.reason)
        ? {
            reason: p.reason,
            ownerId: p.waiting?.owner.id ?? "",
            detail: p.detail ?? p.reason,
            ...(p.blocked?.effect ? { effect: p.blocked.effect } : {}),
            ...(p.blocked?.connection ? { connection: p.blocked.connection } : {}),
            ...(p.blocked?.connection && isScope(p.blocked.connectionScope)
              ? { connectionScope: p.blocked.connectionScope }
              : {}),
          }
        : undefined;
    return { type: "run.state_changed", runId, at, state: p.to, ...(blocked ? { blocked } : {}) };
  }
  if (e.type === "gate.result_recorded") {
    const p = e.payload;
    const card: GateEvidence = {
      gate: p.gate,
      kind: p.kind,
      enforcement: p.enforcement,
      result: p.result,
      summary: p.summary ?? p.result,
      artifactHash: p.artifactHash,
    };
    if (p.durationMs !== undefined) card.durationMs = p.durationMs;
    if (p.flaky) card.flaky = true;
    if (p.cached) card.cached = true;
    if (p.findings) card.findings = p.findings;
    if (p.evidence.length > 0) card.evidence = p.evidence;
    if (p.judge) card.judge = p.judge;
    return { type: "gate.result", runId, at, card };
  }
  return { type: "timeline.appended", runId, at, entry: toTimelineEntry(e, people) };
}

/* ------------------------------------------------------------------ run detail */

/** How the run's pull request ended on the forge: the latest `change.resolved`, and any revert. */
export function resolutionOf(
  events: readonly FactoryEvent[],
  people?: ReadonlyMap<string, Principal>,
): ChangeResolution | undefined {
  let out: ChangeResolution | undefined;
  const name = (p: ContractPrincipal | undefined) =>
    p === undefined ? undefined : (people?.get(p.id)?.name ?? p.displayName ?? p.id);
  for (const e of events) {
    if (e.type === "change.resolved") {
      const by = name(e.payload.by);
      out = {
        kind: e.payload.resolution,
        at: ms(e.occurredAt),
        ...(by === undefined ? {} : { by }),
        ...(e.payload.url === undefined ? {} : { url: e.payload.url }),
      };
    } else if (e.type === "change.reverted" && out) {
      const by = name(e.payload.by);
      out.reverted = {
        at: ms(e.occurredAt),
        ...(by === undefined ? {} : { by }),
        ...(e.payload.url === undefined ? {} : { url: e.payload.url }),
      };
    }
  }
  return out;
}

/** Every principal a run detail names beyond its summary: approvers, deciders, the asked owner. */
export function principalsOfDetail(res: RunDetailResponse): ContractPrincipal[] {
  const out: ContractPrincipal[] = [...principalsOf(res.run)];
  if (res.workItem?.requester) out.push(res.workItem.requester);
  for (const a of res.approvals ?? []) {
    for (const g of a.quorum) out.push(...g.eligible);
    out.push(...a.excluded, ...a.decisions.map((d) => d.actor));
  }
  if (res.question) out.push(res.question.owner);
  return out;
}

const AGENT_STAGE: ReadonlySet<StageKind> = new Set<StageKind>(["agent"]);

/**
 * Stage attempts as the events tell them: `stage.started` says where an attempt runs (harness,
 * model, runner, pool, isolation, lease), `lease.granted` names the worker, and `stage.completed`
 * what it spent. Agent stages only: the Sandbox tab is about the agent's box.
 */
export function stageRunsOf(events: readonly FactoryEvent[]): StageRun[] {
  const out: StageRun[] = [];
  // A fanout's branches share their stage's id and attempt: the branch tells them apart
  const find = (s: { id: string; attempt: number; branch?: string }) =>
    out.find((r) => r.stageId === s.id && r.attempt === s.attempt && r.branch === s.branch);
  for (const e of events) {
    if (e.type === "stage.started") {
      const p = e.payload;
      if (!AGENT_STAGE.has(p.kind)) continue;
      const run: StageRun = {
        stageId: p.stage.id,
        attempt: p.stage.attempt,
        kind: p.kind,
        state: "running",
        startedAt: ms(e.occurredAt),
      };
      if (p.stage.branch) run.branch = p.stage.branch;
      if (p.harness) run.harness = p.harness;
      if (p.model) run.model = p.model;
      if (p.runner) run.runner = p.runner;
      if (p.pool) run.pool = p.pool;
      if (p.isolation) run.isolation = p.isolation;
      if (p.leaseId) run.leaseId = p.leaseId;
      out.push(run);
    } else if (e.type === "lease.granted") {
      const run = find(e.payload.stage);
      if (run) {
        run.worker = e.payload.worker;
        run.leaseId = e.payload.leaseId;
        run.pool ??= e.payload.pool;
        // A new lease on the same attempt: a worker picked it up again
        delete run.leaseExpiredAt;
      }
    } else if (e.type === "lease.expired") {
      const run = out.findLast((r) => r.leaseId === e.payload.leaseId);
      if (run && run.state === "running") run.leaseExpiredAt = ms(e.occurredAt);
    } else if (e.type === "stage.completed") {
      const run = find(e.payload.stage);
      if (!run) continue;
      run.state = e.payload.outcome;
      run.endedAt = ms(e.occurredAt);
      const u = e.payload.usage;
      if (u) {
        run.costUsd = u.costUsd;
        if (u.activeMs !== undefined) run.activeMs = u.activeMs;
        if (u.inputTokens !== undefined) run.inputTokens = u.inputTokens;
        if (u.outputTokens !== undefined) run.outputTokens = u.outputTokens;
      }
      if (e.payload.error) run.error = e.payload.error.message;
    }
  }
  return out;
}

const MERGE_EFFECT = "github.merge_pull_request";

/**
 * A merge the merge queue holds: the latest merge effect answered `{ status: "queued" }`, no
 * `change.resolved` came after it, and the run is still `applying` (packages/workflow, "After the
 * merge"). The run's status doesn't change for it, so only the events tell.
 */
export function mergeQueuedOf(
  events: readonly FactoryEvent[],
  status: string,
): MergeQueued | undefined {
  if (status !== "applying") return undefined;
  let out: MergeQueued | undefined;
  for (const e of events) {
    if (e.type === "effect.succeeded" && e.payload.effect === MERGE_EFFECT) {
      const r = e.payload.result;
      if (r?.status !== "queued") {
        out = undefined;
        continue;
      }
      const number = typeof r.number === "number" ? r.number : undefined;
      const url =
        typeof r.url === "string" && /^https?:\/\//i.test(r.url) ? r.url : e.payload.externalUrl;
      out = {
        since: ms(e.occurredAt),
        ...(number === undefined ? {} : { number }),
        ...(url === undefined ? {} : { url }),
      };
    } else if (e.type === "change.resolved") out = undefined;
  }
  return out;
}

/**
 * `verify_live`: the latest post-merge pass (`gate.pass_started`, trigger `post_effect`) and the
 * end of its window (`timer.set`, `verify_live_window`), while the run is `verifying_live`.
 */
export function liveWatchOf(
  events: readonly FactoryEvent[],
  status: string,
  detail?: string,
): LiveWatch | undefined {
  if (status !== "verifying_live") return undefined;
  const pass = events.findLast(
    (e) => e.type === "gate.pass_started" && e.payload.trigger === "post_effect",
  );
  if (pass?.type !== "gate.pass_started") return undefined;
  const window = events.findLast(
    (e) => e.type === "timer.set" && e.payload.purpose === "verify_live_window",
  );
  return {
    since: ms(pass.occurredAt),
    gates: [...pass.payload.gates],
    ...(window?.type === "timer.set" ? { until: ms(window.payload.fireAt) } : {}),
    ...(detail ? { detail } : {}),
  };
}

/** Gate retries used: the latest `stage.retry_scheduled` a gate failure caused. */
export function gateRetriesUsedOf(events: readonly FactoryEvent[]): number | undefined {
  const last = events.findLast(
    (e) => e.type === "stage.retry_scheduled" && e.payload.cause === "gate_failed",
  );
  return last?.type === "stage.retry_scheduled" ? last.payload.retriesUsed : undefined;
}

/** The latest `github.revert` effect the run asked for, if any. */
export function revertOf(events: readonly FactoryEvent[]): RevertRequest | undefined {
  let out: RevertRequest | undefined;
  for (const e of events) {
    if (
      (e.type !== "effect.requested" &&
        e.type !== "effect.succeeded" &&
        e.type !== "effect.failed") ||
      e.payload.effect !== "github.revert"
    )
      continue;
    const at = ms(e.occurredAt);
    if (e.type === "effect.requested") out = { state: "requested", at };
    else if (e.type === "effect.succeeded")
      out = {
        state: "opened",
        at,
        ...(e.payload.externalUrl ? { url: e.payload.externalUrl } : {}),
      };
    else out = { state: "failed", at, error: e.payload.error.message };
  }
  return out;
}

/**
 * The idempotency key of the effect a run blocked as `outcome_unknown` waits on (ADR-0018). The
 * run summary doesn't carry it; the block's `run.status_changed` does (`blocked.effect`).
 */
export function blockedEffectOf(events: readonly FactoryEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e?.type === "run.status_changed" && e.payload.to === "blocked")
      return e.payload.reason === "outcome_unknown" ? e.payload.blocked?.effect : undefined;
  }
  return undefined;
}

export function toRunDetail(
  res: RunDetailResponse & Pick<RunDetail, "contextProvenance">,
  people?: ReadonlyMap<string, Principal>,
): RunDetail {
  const summary = toRunSummary(res.run);
  const effect =
    summary.blocked?.reason === "outcome_unknown" ? blockedEffectOf(res.events) : undefined;
  if (summary.blocked && effect) summary.blocked = { ...summary.blocked, effect };
  const card = res.evidence[0];
  const bound =
    res.run.artifact ??
    card?.approving.find((a) => a.type !== "evidence/bundle") ??
    card?.approving[0];
  const detail: RunDetail = {
    ...summary,
    ...(res.contextProvenance && { contextProvenance: res.contextProvenance }),
    evidence: flattenEvidence(res.evidence, notRunGates(res.events)),
    claims: (card?.claims ?? []).map((c) => ({ text: c.text })),
    files: card?.files ?? [],
    attempts: (card?.history ?? []).map(toAttempt),
    approvals: (card?.approvals ?? []).map(toApprovalRecord),
    timeline: res.events.map((e) => toTimelineEntry(e, people)),
  };
  if (bound) {
    const artifact = toArtifactRef(bound);
    const carried = carriedFromOf(artifact.hash, res.events, card?.approvals ?? []);
    if (carried.length > 0) {
      artifact.carriedFrom = carried;
      const last = carried[carried.length - 1];
      if (last !== undefined) artifact.rebase = { fromHash: last, clean: true };
    }
    detail.artifact = artifact;
    detail.artifactHash = artifact.hash;
  }
  const versions = versionsOf(res.evidence, res.artifacts, bound?.name);
  if (versions.length > 0) detail.versions = versions;
  const invalidations = invalidationsOf(res.events);
  if (invalidations.length > 0) detail.invalidations = invalidations;
  const policy = policyOf(card?.quorum ?? res.run.approvals);
  if (policy) detail.policy = policy;
  if (card?.diffStat) detail.diffStat = card.diffStat;
  if (card?.verifier) {
    detail.verifier = { isolation: card.verifier.isolation };
    if (card.verifier.pool) detail.verifier.pool = card.verifier.pool;
  }
  if (card) detail.evidenceHash = card.evidenceHash;
  if (card?.verifiedAt) detail.verifiedAt = ms(card.verifiedAt);
  const attachments = [
    ...(card?.attachments ?? []),
    ...(card?.transcript ? [card.transcript] : []),
  ];
  if (attachments.length > 0) detail.attachments = attachments;
  if (res.run.fanout) detail.fanout = toFanout(res.run.fanout, summary.startedAt);
  const question: Question | undefined = res.question
    ? {
        text: res.question.question,
        askedAt: ms(res.question.askedAt),
        askedBy: res.question.stage.id,
        questionId: res.question.questionId,
        ownerId: res.question.owner.id,
        ...(res.question.options ? { options: res.question.options } : {}),
      }
    : openQuestion(res.events);
  if (question) detail.question = question;
  if (res.workItem) detail.request = res.workItem;
  const createdWorkItem = res.events.find((e) => e.type === "work_item.created")?.payload.workItem;
  const workItemRepo = res.workItem?.repo ?? createdWorkItem?.repo;
  if (workItemRepo) detail.workItem = { ...detail.workItem, repo: workItemRepo };
  if (res.artifacts) {
    // A branch's artifacts are candidates, not the run's (P2-R3a): only the Fanout tab shows them
    const { own, branches } = splitBranchArtifacts(res.artifacts);
    detail.artifactViews = own;
    if (branches.length > 0) detail.branchArtifacts = branches;
  }
  if (res.approvals) {
    detail.approvalViews = res.approvals;
    const escalated = new Map<string, Set<string>>();
    for (const e of res.events) {
      if (e.type !== "approval.escalated") continue;
      const ids = escalated.get(e.payload.approvalId) ?? new Set<string>();
      for (const p of e.payload.to) if (p.kind === "user") ids.add(p.id.toLowerCase());
      escalated.set(e.payload.approvalId, ids);
    }
    if (escalated.size)
      detail.escalatedApprovers = Object.fromEntries(
        [...escalated].map(([id, ids]) => [id, [...ids]]),
      );
  }
  if (res.estimate) detail.estimate = res.estimate;
  if (card?.readiness) detail.readiness = card.readiness;
  if (res.transcripts) {
    // Wave 8: one transcript per agent stage attempt, in the server's order
    detail.stageTranscripts = res.transcripts.map((t) => ({
      stageId: t.stage.id,
      attempt: t.stage.attempt,
      ...(t.stage.branch ? { branch: t.stage.branch } : {}),
      hash: t.hash,
    }));
  } else {
    // An older server links a transcript from an evidence card only
    const transcripts = res.evidence
      .flatMap((c) => [
        ...(c.transcript ? [c.transcript] : []),
        ...(c.attachments ?? []).filter((a) => a.kind === "transcript"),
      ])
      .filter((t, i, all) => all.findIndex((x) => x.hash === t.hash) === i);
    if (transcripts.length > 0) detail.transcripts = transcripts;
  }
  if (res.limits) detail.limits = { ...res.limits };
  const retriesUsed = gateRetriesUsedOf(res.events);
  if (retriesUsed !== undefined) detail.gateRetriesUsed = retriesUsed;
  const queued = mergeQueuedOf(res.events, res.run.status);
  if (queued) detail.mergeQueued = queued;
  const live = liveWatchOf(res.events, res.run.status, res.run.detail);
  if (live) detail.liveWatch = live;
  const stageRuns = stageRunsOf(res.events);
  if (stageRuns.length > 0) {
    detail.stageRuns = stageRuns;
    // The run's own sandbox: a fanout branch's sandbox is the branch's (the Fanout tab lists it)
    const last = stageRuns.findLast(
      (r) => r.branch === undefined && (r.runner !== undefined || r.leaseId !== undefined),
    );
    if (last)
      detail.sandbox = {
        runner: last.runner ?? "",
        pool: last.pool ?? res.run.pool ?? "",
        lease: last.leaseId ?? "",
        ...(res.sandbox?.leaseId === last.leaseId && res.sandbox
          ? {
              commandControl: true as const,
              ...(res.sandbox.control && { control: res.sandbox.control }),
            }
          : {}),
        heldBy: last.state === "running" ? "agent" : "none",
        ...((last.isolation ?? res.run.isolation)
          ? { isolation: last.isolation ?? res.run.isolation }
          : {}),
      };
  }
  const deadline = res.events.findLast(
    (e) => e.type === "timer.set" && e.payload.purpose === "budget_wall_clock",
  );
  if (deadline?.type === "timer.set") detail.budgetDeadline = ms(deadline.payload.fireAt);
  const revert = revertOf(res.events);
  if (revert) detail.revert = revert;
  if (isVerifyOnly(res.run.stages, res.events)) {
    detail.verifyOnly = true;
    const forge = forgeStatusOf(res.run.status, res.run.reason);
    if (forge) detail.forgeStatus = forge;
  }
  const resolution = resolutionOf(res.events, people);
  if (resolution) detail.resolution = resolution;
  const spawned = spawnedChildren(res.events, new Map(), res.run.childRunIds ?? []);
  if (spawned.length > 0) detail.spawned = spawned;
  return detail;
}

/* ------------------------------------------------------------------ inbox */

/** The artifact type of a plan (packages/workflow/src/contract.ts, `ProducedArtifact`). */
export const PLAN_TYPE = "text/spec";

const SECTION: Record<ContractInboxItem["kind"], InboxSection> = {
  approval: "approvals",
  returned: "approvals",
  stale_approval: "stale",
  question: "questions",
  override_request: "overrides",
  inconclusive: "inconclusive",
  blocked: "blocked",
};

export function toInboxItem(item: ContractInboxItem): InboxItem {
  const out: InboxItem = {
    id: item.id,
    section: SECTION[item.kind],
    runId: item.run.id,
    title: item.title,
    template: { name: item.workflow.name, version: item.workflow.version },
    state: item.run.status,
    stages: item.stages,
    gates: toGateCounts(item.gates),
    costUsd: item.cost?.usd ?? 0,
    agentMinutes: Math.round((item.time?.activeMs ?? 0) / MINUTE),
    assigneeIds: (item.assignees ?? [item.owner]).map((p) => p.id),
    since: ms(item.since),
    why: item.why,
    actions: item.actions,
  };
  if (item.riskTier) out.risk = item.riskTier;
  if (item.deadline?.action === "escalates") out.escalateAt = ms(item.deadline.at);
  if (item.deadline?.action === "expires") out.expireAt = ms(item.deadline.at);
  if ("approval" in item) {
    const a = item.approval;
    const first = a.approving.find((b) => b.type !== "evidence/bundle") ?? a.approving[0];
    if (first) out.artifactHash = first.hash;
    const group = a.quorum.groups?.[0];
    out.quorum = {
      have: a.quorum.received,
      need: a.quorum.required,
      group: group?.label ?? group?.group ?? a.policy,
    };
    if (a.ladder?.escalateAt) out.escalateAt = ms(a.ladder.escalateAt);
    if (a.ladder?.expireAt) out.expireAt = ms(a.ladder.expireAt);
    if (item.mine) out.mine = true;
    out.approval = {
      approvalId: a.approvalId,
      policy: a.policy,
      // Exactly what the row shows as under decision: the server compares these with the
      // approval's own bindings and refuses a decision made on anything else
      bindsTo: a.approving.map((b) => ({ name: b.name, hash: b.hash })),
      plan:
        a.approving.some((b) => b.type === PLAN_TYPE) &&
        !a.approving.some(
          (b) => b.name === "change" || b.type === "git/change" || b.type === "text/diff",
        ),
      ...(a.friction ? { friction: a.friction } : {}),
    };
  } else if ("stale" in item) {
    const s = item.stale;
    out.artifactHash = s.currentHash;
    out.interdiff = {
      fromHash: s.previousHash,
      toHash: s.currentHash,
      added: s.interdiff?.added ?? 0,
      removed: s.interdiff?.removed ?? 0,
      files: s.interdiff?.files ?? 0,
      why:
        s.cause === "base_changed"
          ? "the base changed"
          : (s.cause as string) === "approver_ineligible"
            ? "an approver is no longer eligible"
            : "a new version was pushed",
    };
  } else if ("question" in item) {
    out.question = {
      text: item.question.text,
      askedAt: ms(item.question.askedAt),
      askedBy: item.question.stageId ?? item.owner.id,
      questionId: item.question.questionId,
      ownerId: item.owner.id,
      ...(item.question.options ? { options: item.question.options } : {}),
    };
  } else if ("gate" in item) {
    out.gate = { ...item.gate };
    out.artifactHash = item.gate.artifactHash;
  } else if ("blocked" in item) {
    const b = item.blocked;
    out.blocked = {
      reason: b.reason,
      ownerId: item.owner.id,
      detail: item.why,
      ...(b.connection ? { connection: b.connection } : {}),
      ...(b.connection && isScope(b.connectionScope) ? { connectionScope: b.connectionScope } : {}),
      ...(b.reason === "budget_exceeded" && isBudgetBlock(b.budget) ? { budget: b.budget } : {}),
    };
  } else if ("returned" in item) {
    out.artifactHash = item.returned.currentHash;
  }
  return out;
}
