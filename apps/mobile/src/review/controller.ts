import {
  type ApprovalAsk,
  type ApprovalView,
  buildMobileWebHandoffUrl,
  type DiffLineComment,
  type EventEnvelope,
  type MobileWorkspaceSummary,
  type PlanComment,
  parseDiffLineComments,
  type RunDetailResponse,
} from "@agentrail/contracts";
import {
  type ClientError,
  type FactoryClient,
  type Result,
  streamEventsWithReconnect,
} from "@agentrail/sdk";
import {
  createDiffViewTracker,
  evaluateMobileApproval,
  type MobileApprovalState,
} from "../model/approval.ts";
import {
  type DiffPreview,
  decodeTailPreview,
  parseArtifactBlob,
  type TextPreview,
} from "./diff-parser.ts";

import { canOperate, type OperatorAction, permits, previewTarget } from "./model.ts";

export type ReviewClient = Pick<
  FactoryClient,
  "getRun" | "listInbox" | "getBlob" | "actOnRun" | "streamEvents"
> &
  Partial<Pick<FactoryClient, "getRunPreviews" | "requestRunPreview" | "stopRunPreview">>;
export type ReviewDecision = "approve" | "request_changes" | "reject";

export interface ReviewScope {
  client: ReviewClient;
  role?: MobileWorkspaceSummary["role"] | undefined;
  authenticateOverride?: () => Promise<boolean>;
  serverOrigin: string;
  deviceSessionId: string;
  workspaceId?: string;
}

interface ReviewArtifact {
  name: string;
  hash: string;
  type?: string;
}

export interface ReviewSnapshot {
  detail?: RunDetailResponse | undefined;
  approval?: ApprovalView | undefined;
  approvalState?: MobileApprovalState | undefined;
  artifacts: ReviewArtifact[];
  diffComments: DiffLineComment[];
  planComments: PlanComment[];
  viewed: string[];
  revision: number;
  loading: boolean;
  submitting: boolean;
  requiresApprovalComment: boolean;
  loadError?: ClientError | undefined;
  refusal?: ClientError | undefined;
}

const staleError = {
  code: "stale_binding",
  message: "The artifact changed. Reload the approval and review the current diff.",
};
const staleState: MobileApprovalState = {
  mode: "stale",
  canApprove: false,
  canReject: false,
  canRequestChanges: false,
  reason: staleError.message,
};
const decisionFlags = {
  approve: "canApprove",
  request_changes: "canRequestChanges",
  reject: "canReject",
} as const;
const revisionEvents = new Set([
  "artifact.recorded",
  "artifact.tombstoned",
  "stage.submitted",
  "approval.requested",
  "approval.decided",
  "approval.auto_approved",
  "approval.satisfied",
  "approval.invalidated",
  "approval.carried_over",
  "approval.expired",
  "approval.independence_lost",
  "run.risk_classified",
]);

function refuse(error: ClientError): Result<never> {
  return { ok: false, error };
}

function newAttemptKey() {
  // This key identifies a write attempt. It carries no authorization.
  return (
    globalThis.crypto?.randomUUID?.() ??
    `review-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

function bindingKey(approval: ApprovalView | undefined) {
  return JSON.stringify([
    approval?.approvalId,
    approval?.bindsTo.map(({ name, hash }) => JSON.stringify([name, hash])).sort(),
  ]);
}

function reviewArtifacts(detail: RunDetailResponse, approval?: ApprovalView, ask?: ApprovalAsk) {
  const change = detail.artifacts?.findLast(
    (artifact) =>
      !artifact.supersededBy &&
      !artifact.stage.branch &&
      ["text/diff", "git/change"].includes(artifact.type),
  );
  const candidates = approval?.bindsTo.length
    ? approval.bindsTo
    : change
      ? [change]
      : detail.run.artifact
        ? [detail.run.artifact]
        : (detail.evidence[0]?.approving ?? []);
  const artifacts = new Map<string, ReviewArtifact>();
  for (const { name, hash } of candidates) {
    const described =
      ask?.approving.find((artifact) => artifact.hash === hash) ??
      detail.artifacts?.find((artifact) => artifact.hash === hash) ??
      detail.evidence[0]?.approving.find((artifact) => artifact.hash === hash) ??
      (detail.run.artifact?.hash === hash ? detail.run.artifact : undefined);
    artifacts.set(hash, { name, hash, ...(described ? { type: described.type } : {}) });
  }
  for (const artifact of detail.artifacts ?? []) {
    if (
      !artifact.supersededBy &&
      !artifact.stage.branch &&
      ["text/spec", "text/diff", "git/change"].includes(artifact.type) &&
      !artifacts.has(artifact.hash)
    ) {
      artifacts.set(artifact.hash, artifact);
    }
  }
  return [...artifacts.values()];
}

export function createRunReviewController(
  options: ReviewScope & { runId: string; newIdempotencyKey?: () => string },
) {
  const { client, runId, newIdempotencyKey = newAttemptKey } = options;
  const diffViews = createDiffViewTracker();
  const loaded = new Set<string>();
  const truncatedHashes = new Set<string>();
  const bufferedEvents: EventEnvelope[] = [];
  const listeners = new Set<() => void>();
  let ask: ApprovalAsk | undefined;
  let attempt: { signature: string; key: string } | undefined;
  let acceptedBinding: string | undefined;
  let reviewAfterUpdate = false;
  let snapshot: ReviewSnapshot = {
    artifacts: [],
    diffComments: [],
    planComments: [],
    viewed: [],
    revision: 0,
    loading: false,
    submitting: false,
    requiresApprovalComment: false,
  };

  function update(patch: Partial<ReviewSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }

  function evaluate(
    detail: RunDetailResponse,
    approval: ApprovalView,
    current: ApprovalAsk,
    refusal?: ClientError,
  ): MobileApprovalState {
    const code = refusal?.code;
    const excluded = code === "separation_of_duties" || code === "already_decided";
    // The action API can acknowledge a decision before the read model projects it.
    const submitted = acceptedBinding === bindingKey(approval);
    const { channels, viewArtifact } = current.friction;
    const evaluated = evaluateMobileApproval({
      ...options,
      run: detail.run,
      approval:
        excluded || submitted
          ? {
              ...approval,
              viewer: { canDecide: false, refusal: excluded ? code : "already_decided" },
            }
          : approval,
      ask: {
        ...current,
        friction: {
          ...current.friction,
          channels:
            code === "channel_not_allowed"
              ? channels.filter((channel) => channel !== "mobile_push")
              : channels,
          // A stale review must inspect its replacement even on a one-tap policy.
          viewArtifact: viewArtifact || detail.run.riskTier === "medium" || reviewAfterUpdate,
        },
      },
      diffViews,
      ...(code === "stale_binding" ? { refusal: code } : {}),
    });
    const hasTruncated =
      (evaluated.mode === "require_diff" || evaluated.mode === "approve_ready") &&
      approval.bindsTo.some(({ hash }) => truncatedHashes.has(hash));
    if (hasTruncated) {
      const webHandoffUrl = buildMobileWebHandoffUrl(options.serverOrigin, {
        runId: detail.run.id,
        ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      });
      return {
        mode: "web_only",
        canApprove: false,
        canReject: evaluated.canReject,
        canRequestChanges: evaluated.canRequestChanges,
        reason:
          "This artifact was truncated on mobile. Review the full diff in the web app before approving.",
        ...(webHandoffUrl ? { webHandoffUrl } : {}),
      };
    }
    return evaluated;
  }

  function stale(error: ClientError = staleError, clearAttempt = false) {
    const { detail, approval } = snapshot;
    diffViews.clear();
    loaded.clear();
    truncatedHashes.clear();
    if (clearAttempt) attempt = undefined;
    reviewAfterUpdate = true;
    update({
      approvalState:
        detail && approval && ask ? evaluate(detail, approval, ask, staleError) : staleState,
      revision: snapshot.revision + 1,
      viewed: [],
      diffComments: [],
      planComments: [],
      loading: false,
      refusal: error,
    });
  }

  async function reload() {
    if (snapshot.loading) return;
    const previousStale =
      snapshot.approvalState?.mode === "stale" ? snapshot.approvalState : undefined;
    const previousRefusal = previousStale ? snapshot.refusal : undefined;
    const previousBinding = bindingKey(snapshot.approval);
    const revision = snapshot.revision + 1;
    // Clear previews when the user asks to review a fresh snapshot.
    diffViews.clear();
    loaded.clear();
    truncatedHashes.clear();
    bufferedEvents.length = 0;
    ask = undefined;
    update({
      revision,
      viewed: [],
      loading: true,
      loadError: undefined,
      refusal: undefined,
      approvalState: undefined,
    });
    const [run, inbox] = await Promise.all([client.getRun(runId), client.listInbox()]);
    if (snapshot.revision !== revision) return;
    if (!run.ok) {
      update({
        loading: false,
        loadError: run.error,
        approvalState: previousStale,
        refusal: previousRefusal,
      });
      return;
    }
    const detail = run.value;
    const open = detail.approvals?.findLast((item) => item.status === "open");
    const approval = open ?? detail.approvals?.at(-1);
    ask =
      inbox.ok && open
        ? inbox.value
            .filter((row) => "approval" in row)
            .find(
              (row) =>
                row.run.id === runId &&
                row.kind === "approval" &&
                row.approval.approvalId === open.approvalId,
            )?.approval
        : undefined;
    if (previousBinding !== bindingKey(approval)) attempt = undefined;
    const unavailableOpenState = (): MobileApprovalState => {
      const highOrUnclassified =
        detail.run.riskTier === undefined || detail.run.riskTier === "high";
      const webHandoffUrl = highOrUnclassified
        ? buildMobileWebHandoffUrl(options.serverOrigin, {
            runId: detail.run.id,
            ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
          })
        : undefined;
      return {
        mode: highOrUnclassified ? "web_only" : "not_eligible",
        canApprove: false,
        canReject: false,
        canRequestChanges: false,
        reason: highOrUnclassified
          ? "Decisions for this run require the web app."
          : "Decisions are currently unavailable on mobile for this run.",
        ...(webHandoffUrl ? { webHandoffUrl } : {}),
      };
    };
    const approvalState =
      open && ask
        ? evaluate(detail, open, ask)
        : inbox.ok && open
          ? unavailableOpenState()
          : inbox.ok
            ? undefined
            : previousStale;
    if (approvalState?.mode === "stale") {
      attempt = undefined;
      reviewAfterUpdate = true;
    }
    const artifacts = reviewArtifacts(detail, open, ask);
    const keepDrafts = previousBinding === bindingKey(approval) && approvalState?.mode !== "stale";
    update({
      detail,
      approval,
      approvalState,
      artifacts,
      diffComments: keepDrafts
        ? snapshot.diffComments.filter((c) => artifacts.some((a) => a.hash === c.artifactHash))
        : [],
      planComments: keepDrafts && open ? snapshot.planComments : [],
      requiresApprovalComment: ask?.friction.reason === true,
      loading: false,
      loadError: inbox.ok ? undefined : inbox.error,
      refusal: inbox.ok ? undefined : previousRefusal,
    });
  }

  async function loadDiff(hash: string): Promise<Result<DiffPreview>> {
    const artifact = snapshot.artifacts.find((item) => item.hash === hash);
    if (snapshot.loading || snapshot.approvalState?.mode === "stale" || !artifact)
      return refuse({ message: "This artifact is unavailable in the current review." });
    const revision = snapshot.revision;
    const blob = await client.getBlob(hash);
    if (revision !== snapshot.revision) return refuse(staleError);
    if (!blob.ok) return blob;
    const preview = parseArtifactBlob(blob.value, artifact.type);
    if (preview.truncated) {
      truncatedHashes.add(hash);
      loaded.delete(hash);
      update({ viewed: snapshot.viewed.filter((item) => item !== hash) });
      const { detail, approval, refusal } = snapshot;
      if (detail && approval && ask) {
        update({ approvalState: evaluate(detail, approval, ask, refusal) });
      }
    } else {
      truncatedHashes.delete(hash);
      loaded.add(hash);
    }
    return { ok: true, value: preview };
  }

  function markDiffViewed(approvalId: string, hash: string) {
    const { detail, approval, approvalState, refusal } = snapshot;
    if (
      loaded.has(hash) &&
      snapshot.artifacts.some(
        (a) =>
          a.hash === hash &&
          (a.name === "change" || a.type === "text/diff" || a.type === "git/change"),
      ) &&
      !snapshot.viewed.includes(hash) &&
      approvalId === (approval?.approvalId ?? "")
    )
      update({ viewed: [...snapshot.viewed, hash] });
    if (
      !detail ||
      !ask ||
      !approval ||
      approval.approvalId !== approvalId ||
      approvalState?.mode === "stale" ||
      truncatedHashes.has(hash) ||
      !loaded.has(hash) ||
      !approval.bindsTo.some((binding) => binding.hash === hash)
    )
      return;
    diffViews.markViewed(approvalId, hash);
    update({ approvalState: evaluate(detail, approval, ask, refusal) });
  }

  async function loadGateLog(hash: string): Promise<Result<TextPreview>> {
    if (
      snapshot.loading ||
      snapshot.approvalState?.mode === "stale" ||
      !snapshot.detail?.evidence[0]?.gates.some((gate) =>
        gate.evidence?.some((evidence) => evidence.kind === "log" && evidence.hash === hash),
      )
    )
      return refuse({ message: "This log is unavailable in the current review." });
    const revision = snapshot.revision;
    const blob = await client.getBlob(hash);
    if (revision !== snapshot.revision) return refuse(staleError);
    return blob.ok
      ? { ok: true, value: decodeTailPreview(blob.value, { maxBytes: 64 * 1024, maxLines: 500 }) }
      : blob;
  }

  async function submit(decision: ReviewDecision, comment = ""): Promise<Result<{ ok: true }>> {
    const { detail, approval, approvalState, revision } = snapshot;
    if (
      !detail ||
      !approval ||
      !ask ||
      snapshot.loading ||
      snapshot.submitting ||
      approvalState?.mode === "web_only" ||
      !approvalState?.[decisionFlags[decision]]
    )
      return refuse({ message: "This decision is unavailable. Review the current approval." });
    const reason = comment.trim();
    if ((decision !== "approve" || snapshot.requiresApprovalComment) && !reason) {
      const error = { code: "reason_required", message: "Enter a comment before submitting." };
      update({ refusal: error });
      return refuse(error);
    }
    const { diffComments, planComments } = snapshot;
    if (
      decision !== "reject" &&
      diffComments.some((c) => !approval.bindsTo.some((b) => b.hash === c.artifactHash))
    )
      return refuse({ message: "This diff is outside the approval." });
    const signature = JSON.stringify([
      bindingKey(approval),
      decision,
      reason,
      diffComments,
      planComments,
    ]);
    if (attempt?.signature !== signature) attempt = { signature, key: newIdempotencyKey() };
    const idempotencyKey = attempt.key;
    bufferedEvents.length = 0;
    update({ submitting: true, refusal: undefined });
    let replayEvents: EventEnvelope[] = [];
    try {
      const result = await client.actOnRun(
        runId,
        {
          kind: "decide",
          approvalId: approval.approvalId,
          bindsTo: approval.bindsTo,
          decision,
          ...(decision !== "reject" && diffComments.length ? { diffComments } : {}),
          ...(decision !== "reject" && planComments.length ? { comments: planComments } : {}),
          ...(reason ? { comment: reason } : {}),
        },
        { idempotencyKey },
      );
      if (result.ok) acceptedBinding = bindingKey(approval);
      if (revision !== snapshot.revision) return result;
      if (result.ok) {
        attempt = undefined;
        update({ diffComments: [], planComments: [] });
        bufferedEvents.length = 0;
        await reload();
      } else if (result.error.code === "stale_binding") {
        bufferedEvents.length = 0;
        stale(result.error, true);
      } else {
        replayEvents = bufferedEvents.splice(0);
        const error = result.error;
        update({
          refusal: error,
          requiresApprovalComment:
            snapshot.requiresApprovalComment ||
            (decision === "approve" && error.code === "reason_required"),
          approvalState: evaluate(detail, approval, ask, error),
        });
      }
      return result;
    } finally {
      update({ submitting: false });
      for (const pending of replayEvents) handleEvent(pending);
    }
  }

  function ready() {
    return (
      !snapshot.loading &&
      !snapshot.submitting &&
      snapshot.approvalState?.mode !== "stale" &&
      !snapshot.loadError
    );
  }

  function addDiffComment(comment: DiffLineComment) {
    const diffComments = parseDiffLineComments([...snapshot.diffComments, comment]);
    if (
      !ready() ||
      !diffComments ||
      !comment.artifactHash ||
      !loaded.has(comment.artifactHash) ||
      !snapshot.artifacts.some(
        (a) =>
          a.hash === comment.artifactHash &&
          (a.type === "git/change" || a.type === "text/diff" || a.name === "change"),
      )
    )
      return false;
    update({ diffComments });
    return true;
  }

  function addPlanComment(hash: string, line: number, text: string) {
    if (
      !ready() ||
      !loaded.has(hash) ||
      !Number.isSafeInteger(line) ||
      line < 1 ||
      !text.trim() ||
      text.length > 4000 ||
      snapshot.planComments.length >= 100 ||
      !snapshot.artifacts.some((a) => a.hash === hash && a.type === "text/spec") ||
      snapshot.approval?.status !== "open" ||
      !snapshot.approval.bindsTo.some((b) => b.hash === hash)
    )
      return false;
    update({ planComments: [...snapshot.planComments, { line, text: text.trim() }] });
    return true;
  }

  function removeComment(kind: "diff" | "plan", index: number) {
    if (!ready()) return;
    if (kind === "diff")
      update({ diffComments: snapshot.diffComments.filter((_, i) => i !== index) });
    else update({ planComments: snapshot.planComments.filter((_, i) => i !== index) });
  }

  async function act(input: OperatorAction): Promise<Result<{ ok: true }>> {
    const { detail, revision, diffComments } = snapshot;
    if (
      !ready() ||
      !canOperate(options.role) ||
      !detail ||
      !permits(detail, input, snapshot.viewed)
    )
      return refuse({ message: "This action is unavailable for the current role or revision." });
    const action =
      input.kind === "guide"
        ? {
            kind: input.kind,
            message: input.message.trim(),
            ...(input.live ? { live: input.live } : {}),
            ...(diffComments.length ? { diffComments } : {}),
          }
        : input;
    update({ submitting: true });
    try {
      if (action.kind === "resolve_gate" || action.kind === "waive_gate") {
        if (!(await options.authenticateOverride?.()))
          return refuse({
            message: "Device authentication required. Try again or use the web app.",
          });
        if (snapshot.revision !== revision || bufferedEvents.length) return refuse(staleError);
      }
      const signature = JSON.stringify([revision, action]);
      if (attempt?.signature !== signature) attempt = { signature, key: newIdempotencyKey() };
      const result = await client.actOnRun(runId, action, { idempotencyKey: attempt.key });
      if (revision !== snapshot.revision) return result;
      if (result.ok) {
        attempt = undefined;
        if (action.kind === "guide") update({ diffComments: [] });
        await reload();
      } else if (result.error.code === "stale_binding") stale(result.error, true);
      return result;
    } finally {
      update({ submitting: false });
      for (const event of bufferedEvents.splice(0)) handleEvent(event);
    }
  }

  async function requestPreview() {
    const target = snapshot.detail && previewTarget(snapshot.detail);
    if (!ready() || !target || !canOperate(options.role) || !client.requestRunPreview)
      return refuse({ message: "No current change available for preview." });
    return client.requestRunPreview(runId, { ...target, key: newIdempotencyKey() });
  }

  async function stopPreview(reviewId: string) {
    if (!ready() || !canOperate(options.role) || !client.stopRunPreview)
      return refuse({ message: "Cannot stop this review preview." });
    return client.stopRunPreview(runId, reviewId);
  }

  function handleEvent(event: EventEnvelope) {
    if (
      event.stream !== `run:${runId}` ||
      !revisionEvents.has(event.type) ||
      snapshot.approvalState?.mode === "stale" ||
      snapshot.detail?.events.some(({ id }) => id === event.id)
    )
      return;
    if (
      event.type === "approval.decided" &&
      snapshot.approval &&
      acceptedBinding === bindingKey(snapshot.approval)
    )
      return;
    if (snapshot.submitting) {
      bufferedEvents.push(event);
      return;
    }
    stale();
  }

  async function watch(signal: AbortSignal) {
    const detail = snapshot.detail;
    if (!detail || signal.aborted) return;
    const after = detail.events.at(-1)?.id;
    const onLost = () => {
      if (
        !signal.aborted &&
        snapshot.detail === detail &&
        !snapshot.loading &&
        snapshot.approvalState?.mode !== "stale"
      ) {
        stale({
          code: "event_stream_unavailable",
          message: "Live updates stopped. Reload the review.",
        });
      }
    };
    try {
      await streamEventsWithReconnect(client, {
        runId,
        signal,
        ...(after ? { lastEventId: after } : {}),
        onEvent: (event) => {
          if (!signal.aborted && snapshot.detail === detail && !snapshot.loading)
            handleEvent(event);
        },
        onStatus: (status) => {
          if (status === "unauthorized") onLost();
        },
        onEnd: onLost,
      });
    } catch {
      onLost();
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload,
    loadDiff,
    markDiffViewed,
    loadGateLog,
    submit,
    act,
    addDiffComment,
    addPlanComment,
    removeComment,
    requestPreview,
    stopPreview,
    handleEvent,
    watch,
  };
}

export type ReviewController = ReturnType<typeof createRunReviewController>;
