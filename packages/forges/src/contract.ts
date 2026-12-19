import type { EffectGuarantee, EffectRequest } from "@agentrail/workflow";

export type ForgeKind = "github" | "gitlab" | "bitbucket" | "azure_devops" | "forgejo";
export type ForgeIdentity =
  | { kind: "gitlab"; origin: string; userId: string; login: string }
  | { kind: "bitbucket"; accountUuid: string; login: string }
  | { kind: "azure_devops"; origin: string; userId: string; login: string; uniqueName?: string }
  | { kind: "forgejo"; origin: string; userId: string; login: string };
export type ForgeBinding = {
  tenantId: string;
  teamId: string;
  projectId: string;
  sourceId: string;
  /** Canonical HTTPS web origin. */
  origin: string;
  /** GitLab numeric project ID or Bitbucket repository UUID. */
  repoId: string;
  repo: string;
};
export type ChangeKey = { repoId: string; number: number };
export type ForgeChange = ChangeKey & {
  head: string;
  base: string;
  headRef: string;
  baseRef: string;
  sourceRepoId: string | null;
  state: "open" | "closed" | "merged";
  title: string;
  body: string;
  url: string;
  draft: boolean;
  autoMerge: boolean;
  checks: "pending" | "passed" | "failed" | "unknown";
  approvals: readonly string[];
  author?: ForgeIdentity;
  landed?: string;
  revision?: string;
};
export type ForgeCommit = {
  sha: string;
  /** Only set for independently authenticated committer provenance. */
  committer?: ForgeIdentity;
  committerEmail?: string;
};
export type ForgeFile = {
  path: string;
  status: "added" | "removed" | "modified" | "renamed";
  previousPath?: string;
  added?: number;
  removed?: number;
  patch?: string;
};
export interface ForgeChangeReader {
  readChange(key: ChangeKey, signal?: AbortSignal): Promise<ForgeChange>;
  listCommits(key: ChangeKey, signal?: AbortSignal): Promise<ForgeCommit[]>;
  listFiles(key: ChangeKey, signal?: AbortSignal): Promise<ForgeFile[]>;
  findByHead(ref: string, signal?: AbortSignal): Promise<ForgeChange[]>;
}

export type ForgeReviewEvent = {
  id: string;
  change: ChangeKey;
  head: string;
  actor: ForgeIdentity;
  kind: "approved" | "changes_requested" | "comment";
  body?: string;
  occurredAt?: string;
};
export interface ForgeReviewBridge {
  reviews(key: ChangeKey, signal?: AbortSignal): Promise<ForgeReviewEvent[]>;
}

export type ForgeStatus = {
  sha: string;
  runId: string;
  stageId: string;
  name: string;
  state: "pending" | "passed" | "failed";
  url: string;
  description?: string;
  /** GitLab requires both to pin status updates to the intended pipeline. */
  ref?: string;
  pipelineId?: number;
};
export interface ForgeStatusPublisher {
  readonly statusGuarantee: EffectGuarantee;
  publishStatus(status: ForgeStatus, signal?: AbortSignal): Promise<string>;
}

export type OpenChange = { headRef: string; baseRef: string; title: string; body: string };
export type ForgeComment = { id: number; body: string; author?: ForgeIdentity; revision?: string };
export type ForgeOutcome =
  | { state: "applied"; externalId: string }
  | { state: "blocked" | "unknown"; reason: string };
export type ForgeWrite = { change: ChangeKey; approvedHead: string; effectKey: string } & (
  | { op: "status"; status: ForgeStatus }
  | { op: "comment"; text: string }
  | { op: "merge"; approvedBase: string }
  | { op: "revert"; mergedCommit: string; approvedBase: string }
);

/** Provider operations used by the workflow effectors. Approval and recovery belong to the caller. */
export interface ForgeEffectorOperations {
  readonly guarantees: Readonly<
    Record<"openChange" | "comment" | "merge" | "revert", EffectGuarantee> & {
      markReady?: EffectGuarantee;
    }
  >;
  readBranch(ref: string, signal?: AbortSignal): Promise<string>;
  openChange(change: OpenChange, signal?: AbortSignal): Promise<ForgeChange>;
  markReady?(change: ForgeChange, signal?: AbortSignal): Promise<ForgeChange>;
  listComments(key: ChangeKey, signal?: AbortSignal): Promise<ForgeComment[]>;
  comment(key: ChangeKey, body: string, signal?: AbortSignal): Promise<ForgeComment>;
  merge(change: ForgeChange, signal?: AbortSignal): Promise<ForgeChange>;
  /** Revert preparation uses openChange after an inverse commit is staged. */
  revert(change: OpenChange, signal?: AbortSignal): Promise<ForgeChange>;
}
export interface ForgeAdapter<Webhook, Observation, Cursor>
  extends ForgeChangeReader,
    ForgeReviewBridge,
    ForgeStatusPublisher,
    ForgeEffectorOperations {
  readonly kind: ForgeKind;
  readonly binding: Readonly<ForgeBinding>;
  readonly webhook: Webhook;
  poll(
    cursor?: Cursor,
    signal?: AbortSignal,
  ): Promise<{ observations: Observation[]; next: Cursor }>;
}

export type ForgeClient = Omit<ForgeAdapter<never, never, never>, "webhook" | "poll">;

/**
 * Coordinator-side merge policy. A permit is issued only after verifying separation of duties,
 * protected destination, required checks and FF-only configuration for this exact approval.
 * Bitbucket's permit also requires provider restrictions on source writes, deletes and force pushes.
 * The durable fence must survive transport ambiguity and restart until reconciliation.
 */
export type MergePermit = {
  /** Explicitly accept the ADR-0024 base race, or certify a provider-fenced destination. */
  base: "compatible_ff_race" | "provider_fenced";
  /** Required for Bitbucket. Bound to this run, exact source ref and source SHA. */
  source?: "durably_fenced_factory_only";
};
/**
 * Who can change a source branch, as the provider's own branch rules state it. `writers` is
 * undefined when the rules don't limit pushes to a known set of accounts (no push rule, or a
 * group that could hold anyone).
 */
export type SourceFence = {
  writers?: ForgeIdentity[] | undefined;
  forcePushBlocked: boolean;
  deleteBlocked: boolean;
};
export type PrepareRevert = (
  input: {
    binding: Readonly<ForgeBinding>;
    original: ForgeChange;
    mergedCommit: string;
    baseSha: string;
    headRef: string;
    effectKey: string;
  },
  signal: AbortSignal,
) => Promise<{ headSha: string }>;
export type ForgeEffectorOptions = {
  bot: ForgeIdentity;
  authorizeMerge?: (
    request: EffectRequest,
    change: ForgeChange,
    signal: AbortSignal,
  ) => Promise<MergePermit | undefined>;
  /**
   * Trusted Git backend. Prepare the inverse of the original change on the deterministic branch,
   * conditional on the exact base. Must recover that branch on retry and verify the inverse
   * against the approved change. Never writes the target ref.
   */
  prepareRevert?: PrepareRevert;
};
