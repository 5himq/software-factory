/**
 * View-model types for the UI.
 *
 * Where a type means exactly what a generated read-model type in `@agentrail/contracts` means, it
 * is that type (risk tier, run status, blocked reason, stage rail, gate kind and enforcement,
 * findings, evidence links, file changes, diff stats). The rest are view types the screens are
 * built on; `data/contract-map.ts` maps API v0 read models onto them, and apps/web/README.md
 * ("UI types kept") says why each one stays.
 *
 * Plain data only: no functions, no classes, JSON-serialisable.
 */
import type {
  ApprovalView,
  ArtifactView,
  AutonomyMode,
  Binding,
  BudgetBlock,
  BlockedReason as ContractBlockedReason,
  DiffStat as ContractDiffStat,
  Enforcement as ContractEnforcement,
  EvidenceLink as ContractEvidenceLink,
  FileChange as ContractFileChange,
  GateFinding as ContractGateFinding,
  GateKind as ContractGateKind,
  GateResult as ContractGateResult,
  InboxItem as ContractInboxItem,
  RiskTier as ContractRiskTier,
  StageKind as ContractStageKind,
  CostEstimate,
  InboxAction,
  IsolationTier,
  RunStatus,
  StageInstance,
  StageRailItem,
  WorkItem,
} from "@agentrail/contracts";
import type { SpawnedChild } from "./spawn.ts";

export type RiskTier = ContractRiskTier;

/** §2.4: the main path, side states and final states (the contract's RunStatus). */
export type RunState = RunStatus;

/** §2.4 blocked reasons. Each has an owner shown in the Inbox. */
export type BlockedReason = ContractBlockedReason;

/** The UI's own vocabulary of states; every screen colors by these, never by raw run state. */
export type SemanticState =
  | "pass"
  | "fail"
  | "waiting"
  | "blocked"
  | "stale"
  | "running"
  | "neutral";

export type Domain = "software" | "perf" | "sre" | "devops" | "pm" | "meta";

export type TemplateRef = { name: string; version: number };

/**
 * A person or agent as the screens show them. Kept apart from the contract's Principal, which has
 * no handle and four kinds: the UI only needs to know whether someone is a person who could
 * approve ("user") or not ("agent": bots, agents and the system).
 */
export type Principal = {
  id: string;
  name: string;
  kind: "user" | "agent";
  /** Short handle for avatars and compact rows */
  handle: string;
};

/** §2.2: 'command', 'policy', 'external_check', 'llm_judge' or 'builtin.<name>'. */
export type GateKind = ContractGateKind;
export type Enforcement = ContractEnforcement;
/** §2.2 results plus the two live states a gate has before it has a result. */
/**
 * A gate's result as the UI shows it: the contract's results, plus "pending" and "running" for a
 * gate still to finish and "not_run" for one the pass never ran because it stopped first (§5.5).
 */
export type GateResult = ContractGateResult | "pending" | "running" | "not_run";
export type GateFinding = ContractGateFinding;
export type EvidenceLink = ContractEvidenceLink;

/**
 * One gate's result on one artifact version: the contract's GateRow, flattened so a gate that is
 * still pending or running has a result too. Verified in a fresh verifier sandbox (§5.5), never in
 * the agent's box.
 */
export type GateEvidence = {
  gate: string;
  kind: GateKind;
  enforcement: Enforcement;
  result: GateResult;
  /** One line, e.g. "412 passed · 0 flaky" */
  summary: string;
  /** Longer evidence: a log excerpt or the failing test names */
  detail?: string;
  /** The command that reproduces the result */
  reproduce?: string;
  /** Findings, e.g. from the LLM judge or a scanner */
  findings?: GateFinding[];
  /** Logs, JUnit reports, check runs and other evidence in the blob store */
  evidence?: EvidenceLink[];
  /** The artifact version this result belongs to; results for older hashes don't count */
  artifactHash: string;
  durationMs?: number;
  /** A test failed then passed on an automatic rerun (§5.5) */
  flaky?: boolean;
  /** Reused from an earlier identical pass (same gate definition, artifact and base) */
  cached?: boolean;
  judge?: { model: string; confidence?: number };
  /** Set when result is "waived" */
  waiver?: { by: string; reason: string };
};

/** What the approval binds to (§2.3, §2.5). */
export type ArtifactRef = {
  type: string;
  /** sha256 of the artifact content */
  hash: string;
  /** `git patch-id` of the change. A rebase that applied cleanly keeps it (§5.5) */
  patchId?: string;
  pr?: { number: number; headSha: string; url?: string };
  base?: { ref: string; sha: string };
  repo?: string;
  /** e.g. "PR #913" */
  label?: string;
  url?: string;
  /** 1-based version counter for this run's artifact */
  version: number;
  /** Set when this version came from rebasing an earlier one onto a new base */
  rebase?: { fromHash: string; clean: boolean };
  /**
   * Earlier versions whose approvals still count for this one: each step was a rebase that applied
   * cleanly and kept the patch-id (§5.5). Filled in by `nextArtifact()` or, over the API, by the
   * server's `approval.carried_over` events and its `stale` flags.
   */
  carriedFrom?: string[];
};

/** A changed file: the contract's FileChange plus, in the fixtures, a diff excerpt. */
export type FileChange = ContractFileChange & {
  /** Unified diff body for this file (without the ---/+++ header). API v0 doesn't carry it */
  diff?: string;
};

export type DiffStat = ContractDiffStat;

/** An agent's own statement about its work. Always shown as unverified. */
export type AgentClaim = { text: string };

export type Decision = "approve" | "request_changes" | "reject";

export type ApprovalRecord = {
  id: string;
  approverId: string;
  decision: Decision;
  /** The artifact hash this decision was made on */
  artifactHash: string;
  at: number;
  reason?: string;
  channel: "web" | "slack" | "github" | "mobile";
};

/** Who excludes whom by default (§2.3 separation of duties). */
export type ExclusionRule = "requester" | "run_starter" | "agent" | "last_pusher";

export type ApprovalPolicy = {
  /** e.g. "CODEOWNERS /billing" or "platform" */
  groupLabel: string;
  /** User ids who may approve */
  eligible: string[];
  /** Approvals needed */
  required: number;
  exclude: ExclusionRule[];
  /** Epoch ms deadlines from the timeout ladder */
  remindAt?: number;
  escalateAt?: number;
  expireAt?: number;
};

export type StageKind = ContractStageKind;

export type StageState = StageRailItem["state"];

/** One dot on the stage rail: exactly the contract's StageRailItem. */
export type StageSummary = StageRailItem;

export type AttemptSummary = {
  n: number;
  outcome: "passed" | "failed_gates" | "changes_requested" | "error" | "running" | "canceled";
  failedGates?: string[];
  summary: string;
  feedbackSent?: boolean;
};

export type TimelineKind = "stage" | "gate" | "approval" | "agent" | "system" | "effect" | "human";

export type TimelineEntry = {
  id: string;
  at: number;
  kind: TimelineKind;
  actor: string;
  text: string;
  detail?: string;
  /** The raw event type it came from, for the raw view */
  event: string;
};

/** Mirrors TraceWaterfall's TraceSpan so the Trace tab can hand it over unchanged. */
export type TraceNode = {
  id: string;
  name: string;
  kind: "agent" | "subagent" | "llm" | "tool";
  status: "running" | "done" | "failed";
  /** ms from the start of the run */
  start: number;
  end?: number;
  model?: string;
  detail?: string;
  tokensIn?: number;
  tokensOut?: number;
  cost?: number;
  input?: string;
  output?: string;
  error?: string;
  children?: TraceNode[];
};

/** perf.optimize fanout (§4.1). */
export type CandidateStatus = "queued" | "running" | "kept" | "passed" | "disqualified";

export type Candidate = {
  id: string;
  generation: number;
  idea: string;
  status: CandidateStatus;
  /** quick_bench speedup, e.g. 1.34 */
  speedup?: number;
  /** half-width of the 95% CI on the speedup */
  ci?: number;
  gatesPassed: number;
  gatesTotal: number;
  /** The gate that disqualified it, with a short reason */
  disqualifiedBy?: { gate: string; reason: string };
  diffLines: number;
  /** Where it is being measured right now */
  runner?: string;
  /** What the branch reported, in its own words (unverified) */
  summary?: string;
  costUsd: number;
  startMs?: number;
  endMs?: number;
};

export type BlackboardNote = { id: string; candidateId: string; text: string; at: number };

export type FanoutState = {
  /**
   * `search`: a scored search over generations (perf.optimize, with a baseline and a score per
   * candidate). `branches`: any other fanout (independent, blackboard or partitioned), shown
   * branch by branch with what each produced.
   */
  kind?: "search" | "branches";
  /** The fanout stage */
  stageId?: string;
  share?: "none" | "blackboard";
  strategy?: "best_by" | "pareto" | "judge" | "human";
  keep?: number;
  generation: number;
  maxGenerations: number;
  width: number;
  baselineNoisePct: number;
  minEffectPct: number;
  guard: string;
  candidates: Candidate[];
  blackboard: BlackboardNote[];
  selection: string;
};

export type Question = {
  text: string;
  askedAt: number;
  askedBy: string;
  /** The id an answer must name (agent runs); absent in the older demo runs */
  questionId?: string;
  /** Suggested answers, when the agent offered some */
  options?: string[];
  /** Who is asked to answer */
  ownerId?: string;
};

/** The one line a reviewer reads first, derived by the server from gates and approvals. */
export type Readiness = { state: "ready" | "not_ready" | "pending"; headline: string };

/**
 * One attempt of one stage as the run's events tell it: where it ran (runner, pool, isolation,
 * lease) and what it spent. The Sandbox tab lists these.
 */
export type StageRun = {
  stageId: string;
  attempt: number;
  /**
   * The fanout branch this attempt ran for (`stage.branch`, `b<n>`). A branch's attempt is the
   * branch's, not the run's: it never names the run's sandbox or current artifacts.
   */
  branch?: string;
  kind: string;
  state: "running" | "succeeded" | "failed" | "canceled";
  startedAt: number;
  endedAt?: number;
  harness?: string;
  model?: string;
  runner?: string;
  pool?: string;
  isolation?: IsolationTier;
  leaseId?: string;
  /** The worker node holding the lease */
  worker?: string;
  costUsd?: number;
  activeMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
  /**
   * The worker stopped renewing its lease (`lease.expired`): the run is `stalled` until a worker
   * runs this attempt again. Cleared when a new lease is granted for it.
   */
  leaseExpiredAt?: number;
};

/** One agent stage attempt's transcript (`RunDetailResponse.transcripts`), fetched by hash. */
export type StageTranscript = {
  stageId: string;
  attempt: number;
  /** A fanout branch's attempt (`stage.branch`, `b<n>`): not the run's own */
  branch?: string;
  /** `sha256:<hex>` of the JSON lines of harness events, in the blob store */
  hash: string;
};

/** The run's budgets (`RunDetailResponse.limits`, from `run.created.limits`). */
export type RunLimits = { maxCostUsd?: number; maxMinutes?: number; maxGateRetries?: number };

/**
 * A merge the merge queue holds: the merge effect answered `queued`, and the run stays
 * `applying` until the queue merges the pull request (`change.resolved`) or the run blocks.
 */
export type MergeQueued = { since: number; number?: number; url?: string };

/** `verify_live`: the checks watched on the merge commit, until the window closes. */
export type LiveWatch = { since: number; until?: number; gates: string[]; detail?: string };

/** A revert of the merged change, asked for from the run (`revert` action, `github.revert`). */
export type RevertRequest = {
  state: "requested" | "opened" | "failed";
  at: number;
  url?: string;
  error?: string;
};

/** §2.4 blocked reason with the owner the Inbox shows. */
export type BlockedInfo = {
  reason: BlockedReason;
  ownerId: string;
  detail: string;
  /**
   * `outcome_unknown` (ADR-0018): the idempotency key of the effect nobody could settle. `retry`
   * with it re-requests that effect after a lookup. Known from the run's events, not its summary.
   */
  effect?: string;
  /**
   * `needs_connection` (P2-24): the MCP server whose connection is missing (`blocked.connection`).
   * It is connected with `factory connect <server>`; the engine then checks again.
   */
  connection?: string;
  /**
   * With `connection` (Wave 3b): whose grant it needs, the requester's own (`own`) or the team's
   * (`team`), as the server says (`blocked.connectionScope`). Absent: the server didn't say, which
   * the contract reads as the team's.
   */
  connectionScope?: "own" | "team";
  /**
   * `budget_exceeded` at admission (ADR-0019 §6): the window the run didn't fit, as the server
   * says (`blocked.budget`). Absent when a run reached its own cost limit.
   */
  budget?: BudgetBlock;
  /** `waiting_on_dependency`: the work item whose change must merge first (`blocked.dependsOn`) */
  dependsOn?: string;
};

/**
 * Run summary (read model): enough for a board card, a table row and an Inbox row.
 */
export type RunSummary = {
  id: string;
  template: TemplateRef;
  domain: Domain;
  title: string;
  workItem: { id: string; source: string; ref: string; repo?: string };
  state: RunState;
  blocked?: BlockedInfo;
  /** Absent until the run is classified; verify-only runs may never be */
  risk?: RiskTier;
  requesterId: string;
  startedById: string;
  lastPusherId?: string;
  stages: StageSummary[];
  gates: { passed: number; total: number; advisoryFindings: number; failing: number };
  costUsd: number;
  agentMinutes: number;
  wallMinutes: number;
  startedAt: number;
  updatedAt: number;
  autonomy: AutonomyMode;
  parentRunId?: string;
  /** Runs a spawn stage of this run created (`RunSummary.childRunIds`) */
  childRunIds?: string[];
  /**
   * The run only verifies an existing change (a PR from any agent or person): no agent stage and
   * no approval stage. Gates, Artifact and Timeline apply; Decision, Approvals, Sandbox and Trace
   * don't (§9 Milestone 1a).
   */
  verifyOnly?: boolean;
  /**
   * For a verify-only run, where it stands with the forge, in a few words: "waiting for a merge
   * on GitHub", "merged on GitHub", "closed on GitHub without merging".
   */
  forgeStatus?: string;
  /** Where the run stands, in one plain sentence from the server */
  statusDetail?: string;
  /** The machine-readable reason for the status (`RunSummary.reason`), such as `lease_expired` */
  statusReason?: string;
  /** Who a waiting status waits on (`RunSummary.waiting.owner`) */
  waitingOnId?: string;
  /** Current artifact hash, so list views can check approval freshness without the detail */
  artifactHash?: string;
  /** Who may approve (from the policy), so list views can check bulk approval without the detail */
  eligibleApproverIds?: string[];
};

export type InterdiffSummary = {
  fromHash: string;
  toHash: string;
  added: number;
  removed: number;
  files: number;
  why: string;
  diff?: string;
};

/**
 * One version of the run's change as its evidence card recorded it: the commits it pointed at and
 * the files it touched. Over the API there is one per evidence card; the fixtures set them directly.
 */
export type ArtifactVersion = {
  hash: string;
  version?: number;
  /** The commit at the head of the change */
  headSha?: string;
  base?: { ref: string; sha: string };
  /** `git patch-id` of the change; equal patch-ids mean the same code change */
  patchId?: string;
  repo?: string;
  /** The pull request's page, when one was open for this version */
  prUrl?: string;
  files?: FileChange[];
  diffStat?: DiffStat;
};

/** Why earlier decisions on an approval stopped counting (`approval.invalidated`). */
export type ApprovalInvalidation = {
  approvalId: string;
  cause: "new_artifact_version" | "base_changed" | "approver_ineligible";
  fromHash: string;
  toHash: string;
  at: number;
};

/** How a verified pull request ended on the forge. */
export type ChangeResolution = {
  kind: "merged" | "closed";
  at: number;
  /** Who merged or closed it, by name */
  by?: string;
  url?: string;
  /** Set when a revert of the merged change was found later */
  reverted?: { at: number; by?: string; url?: string };
};

/** Everything the run detail screen shows. */
export type AttemptContextProvenance = {
  stage: StageInstance;
  leaseId: string;
  records: { id: string; revision: number }[];
};

export type RunDetail = RunSummary & {
  contextProvenance?: AttemptContextProvenance[];
  artifact?: ArtifactRef;
  /** Results for the current and earlier artifact versions; the UI shows the current ones */
  evidence: GateEvidence[];
  claims: AgentClaim[];
  files: FileChange[];
  attempts: AttemptSummary[];
  approvals: ApprovalRecord[];
  policy?: ApprovalPolicy;
  timeline: TimelineEntry[];
  trace?: TraceNode;
  fanout?: FanoutState;
  question?: Question;
  /** Set when the artifact changed after someone approved an earlier version */
  interdiff?: InterdiffSummary;
  /** Every version of the change, newest first, with its commits and files */
  versions?: ArtifactVersion[];
  /** Approvals whose decisions stopped counting, in log order */
  invalidations?: ApprovalInvalidation[];
  /** A verify-only run's pull request was merged or closed on the forge (`change.resolved`) */
  resolution?: ChangeResolution;
  /** Artifact-type specific payloads, rendered by the Artifact tab */
  plan?: { resource: string; action: "create" | "update" | "replace" | "delete"; detail: string }[];
  hypotheses?: {
    id: string;
    text: string;
    confidence: "low" | "medium" | "high";
    citations: string[];
  }[];
  sandbox?: {
    commandControl?: true;
    control?: import("@agentrail/contracts").ControlView;
    runner: string;
    pool: string;
    lease: string;
    heldBy: "agent" | "human" | "none";
    isolation?: IsolationTier;
  };
  /** Agent runs (Milestone 1b): the work item as it was requested */
  request?: WorkItem;
  /**
   * Every artifact the run itself produced, oldest first: triage results, plans, changes. A fanout
   * branch's artifacts (`stage.branch`) are never among them: they are candidates, kept in
   * `branchArtifacts` until selection and `integrate` make one the run's (Wave 3, P2-R3a).
   */
  artifactViews?: ArtifactView[];
  /** Artifacts the fanout's branches produced, oldest first, for the Fanout tab */
  branchArtifacts?: ArtifactView[];
  /** Children a spawn stage planned (`spawn.planned`), in order; states come from the runs list */
  spawned?: SpawnedChild[];
  /** Every approval the run opened, oldest first, with what the viewer may do; the open one is last */
  approvalViews?: ApprovalView[];
  /** Reviewer IDs added by escalation, keyed by approval ID. */
  escalatedApprovers?: Record<string, string[]>;
  /** The estimate made before the run started */
  estimate?: CostEstimate;
  /** The readiness headline of the current evidence card */
  readiness?: Readiness;
  /**
   * Agent transcripts linked from evidence cards, newest card first. Only for a server that
   * doesn't send `stageTranscripts` (from before Wave 8).
   */
  transcripts?: EvidenceLink[];
  /** One transcript per agent stage attempt, in the order the server lists them */
  stageTranscripts?: StageTranscript[];
  /** The run's budgets, to show spend against them */
  limits?: RunLimits;
  /** Gate retries used so far (the latest `stage.retry_scheduled` after a gate failure) */
  gateRetriesUsed?: number;
  /** The merge waits in the merge queue */
  mergeQueued?: MergeQueued;
  /** Post-merge checks being watched (`verifying_live`) */
  liveWatch?: LiveWatch;
  /** Stage attempts with where they ran and what they spent, oldest first */
  stageRuns?: StageRun[];
  /** When the run's wall-clock budget runs out (`timer.set`, budget_wall_clock) */
  budgetDeadline?: number;
  revert?: RevertRequest;
  /** Files, lines added and removed for the current version */
  diffStat?: DiffStat;
  /** Where the gates ran (never the agent's sandbox), from the evidence card */
  verifier?: { isolation: IsolationTier; pool?: string };
  /** The content-addressed evidence bundle the current card was rendered from */
  evidenceHash?: string;
  verifiedAt?: number;
  /** Card-level evidence: check runs, reports, screenshots */
  attachments?: EvidenceLink[];
};

export type InboxSection =
  | "approvals"
  | "stale"
  | "questions"
  | "overrides"
  | "inconclusive"
  | "blocked";

/** The gate an override request or an inconclusive result is about. */
export type GateAsk = {
  name: string;
  enforcement: Enforcement;
  result: GateResult;
  summary: string;
  artifactHash: string;
};

/**
 * Inbox item (view): one row in "Needs you". The fixtures derive it from runs with deriveInbox();
 * over the API it is mapped from the server's InboxItem read model.
 */
export type InboxItem = {
  /** `${section}:${runId}` */
  id: string;
  section: InboxSection;
  runId: string;
  title: string;
  template: TemplateRef;
  risk?: RiskTier;
  state: RunState;
  stages: StageSummary[];
  gates: RunSummary["gates"];
  costUsd: number;
  agentMinutes: number;
  /** Who must act; "Mine" filters on this */
  assigneeIds: string[];
  /** The server identifies this approval as actionable for the current viewer. */
  mine?: boolean;
  /** Current artifact hash, the one an approval would bind to */
  artifactHash?: string;
  quorum?: { have: number; need: number; group: string };
  escalateAt?: number;
  expireAt?: number;
  blocked?: BlockedInfo;
  question?: Question;
  interdiff?: InterdiffSummary;
  gate?: GateAsk;
  /** Why it needs someone, in plain language (from the server's Inbox read model) */
  why?: string;
  /**
   * The approval a decision from this row lands on, with the exact bindings shown (agent runs).
   * `plan` is true when it binds a plan (`text/spec`), which is reviewed on its own screen.
   */
  approval?: {
    approvalId: string;
    policy: string;
    bindsTo: Binding[];
    plan: boolean;
    friction?: Extract<ContractInboxItem, { kind: "approval" }>["approval"]["friction"];
  };
  /** The server's buttons for the row; a `disabledReason` says why the viewer can't use one */
  actions?: InboxAction[];
  /** Ordering inside a section: older first */
  since: number;
};
