/**
 * Decisions on an agent run's approvals (plan review and change review alike), as pure functions:
 * whether the viewer may decide and why not, what a decision must carry before it is sent, the
 * comments on a plan's lines, and the request itself, bound to exactly what the person was shown.
 *
 * The server decides who may decide (`ApprovalView.viewer`, an Inbox action's `disabledReason`);
 * nothing here re-derives eligibility. The screens use these functions to explain a disabled
 * button, and the tests use them to walk each decision flow.
 */
import type {
  ApprovalChannel,
  ApprovalView,
  ArtifactView,
  PlanComment,
} from "@agentrail/contracts";
import { REFUSAL_TEXT } from "../data/actions.ts";
import { type DecideInput, NOT_AVAILABLE } from "../data/client.ts";
import type { Decision, InboxItem, Question, RunDetail } from "./types.ts";

export type Availability = { enabled: true } | { enabled: false; reason: string };

const YES: Availability = { enabled: true };
const no = (reason: string): Availability => ({ enabled: false, reason });

/** The shortest reason a rejection or a waiver may carry (api.ts, `reason_required`). */
export const MIN_REASON = 10;

/** The artifact type of a plan. */
const PLAN_TYPE = "text/spec";

/** Artifact types representing a code change rather than a plan-only artifact. */
const CHANGE_TYPES: ReadonlySet<string> = new Set(["git/change", "text/diff"]);

/** The approval waiting for a decision, if any: the last one, when it is still open. */
export function openApprovalOf(
  run: Pick<RunDetail, "approvalViews" | "state">,
): ApprovalView | undefined {
  const last = run.approvalViews?.at(-1);
  return last?.status === "open" && run.state === "awaiting_approval" ? last : undefined;
}

/**
 * Does this approval bind a plan (and not a code change)? Plans are reviewed on their own screen;
 * hosted change reviews bind both `change` and `spec` and must stay on the change review controls.
 */
export function isPlanApproval(
  approval: Pick<ApprovalView, "bindsTo">,
  artifacts: readonly ArtifactView[] | undefined,
): boolean {
  const list = artifacts ?? [];
  const hasChange = approval.bindsTo.some(
    (b) =>
      b.name === "change" ||
      list.some((a) => a.name === b.name && a.hash === b.hash && CHANGE_TYPES.has(a.type)),
  );
  if (hasChange) return false;
  return approval.bindsTo.some((b) =>
    list.some((a) => a.name === b.name && a.hash === b.hash && a.type === PLAN_TYPE),
  );
}

const CLOSED_TEXT: Record<Exclude<ApprovalView["status"], "open">, string> = {
  satisfied: "This was approved",
  changes_requested: "Changes were requested; the agent is working on a new version",
  rejected: "This was rejected",
  expired: "This approval expired without a decision",
  invalidated: "A newer version replaced what this approval was about",
};

const WEB_DECISIONS: readonly Decision[] = ["approve", "request_changes", "reject"];
const CHANNEL_NAME: Record<ApprovalChannel, string> = {
  web: "web",
  github_review: "GitHub review",
  slack: "Slack",
  teams: "Teams",
  mobile_push: "mobile push",
};

export function webDecisions(rules: ApprovalView["rules"]) {
  return WEB_DECISIONS.filter((decision) => rules?.decisions?.includes(decision) ?? true);
}

export function webChannelRestriction(channels: readonly ApprovalChannel[] | undefined) {
  if (!channels || channels.includes("web")) return undefined;
  if (channels.length === 0) return "This approval accepts no decision channels.";
  return `Decide through ${channels.map((channel) => CHANNEL_NAME[channel]).join(" or ")}.`;
}

/** What a decision or an answer needs from the client, and why it is missing when it is. */
type DecideCaps = { decide: boolean; why?: { decide?: string; act?: string } };
type ActCaps = { actions: ReadonlySet<string>; why?: { decide?: string; act?: string } };

export function mayWithdraw(approval: ApprovalView, caps: { decide: boolean }) {
  return caps.decide && approval.status === "open" && approval.viewer.canWithdraw === true;
}

/** May the viewer decide this approval now? The reason comes from the server's refusal. */
export function approvalAvailability(
  approval: ApprovalView | undefined,
  caps: DecideCaps,
): Availability {
  if (!approval) return no("Nothing is waiting for a decision");
  if (!caps.decide) return no(caps.why?.decide ?? NOT_AVAILABLE);
  if (approval.status !== "open") return no(CLOSED_TEXT[approval.status]);
  const channel = webChannelRestriction(approval.rules?.channels);
  if (channel) return no(channel);
  if (!approval.viewer.canDecide)
    return no(REFUSAL_TEXT[approval.viewer.refusal ?? "not_eligible"]);
  return YES;
}

/**
 * May the viewer take this decision from an Inbox row? Rows from an agent-run server carry the
 * approval and the server's buttons; a button with a `disabledReason` says why not.
 */
export function rowDecision(
  item: Pick<InboxItem, "approval" | "actions" | "section">,
  decision: Decision,
  caps: DecideCaps,
): Availability {
  if (item.section !== "approvals") return no("This row isn't an approval");
  if (!caps.decide) return no(caps.why?.decide ?? NOT_AVAILABLE);
  if (!item.approval) return no("Open the run to decide");
  const channel = webChannelRestriction(item.approval.friction?.channels);
  if (channel) return no(channel);
  const button = item.actions?.find((a) => a.id === decision);
  if (!button) return no("Open the run to decide");
  return button.disabledReason ? no(button.disabledReason) : YES;
}

/** Who is looking: the viewer, and the factory's owner (`FactoryClient.ownerId`). */
export type Viewer = { id: string; ownerId: string };

/**
 * May the viewer answer the agent's question? The person it asks may, and so may the factory's
 * owner on anyone's run (the engine's rule: a question on an issue someone else filed would
 * otherwise wait for a requester who isn't a user of this factory).
 */
export function mayAnswer(
  question: Pick<Question, "ownerId"> | undefined,
  viewer: Viewer,
  caps: ActCaps,
): Availability {
  if (!question) return no("Nothing is asked right now");
  if (!caps.actions.has("answer")) return no(caps.why?.act ?? NOT_AVAILABLE);
  if (viewer.id === viewer.ownerId) return YES;
  if (question.ownerId === undefined || question.ownerId === viewer.id) return YES;
  return no("The person asked, or the factory's owner, answers this");
}

/**
 * May the viewer answer the question on this row? The factory's owner always may; anyone else
 * follows the server's button (a `disabledReason` says why not).
 */
export function rowAnswer(
  item: Pick<InboxItem, "question" | "actions">,
  caps: ActCaps,
  viewer?: Viewer,
): Availability {
  if (!caps.actions.has("answer")) return no(caps.why?.act ?? NOT_AVAILABLE);
  if (viewer && viewer.id === viewer.ownerId) return YES;
  if (viewer && item.question?.ownerId === viewer.id) return YES;
  const button = item.actions?.find((a) => a.id === "answer");
  if (button?.disabledReason) return no(button.disabledReason);
  return YES;
}

/**
 * A written reason the contract requires (a rejection, a waiver, a revert: at least
 * `MIN_REASON` characters), checked before anything is sent, with what is still missing.
 */
export function reasonCheck(text: string, min = MIN_REASON): Availability & { count: string } {
  const length = text.trim().length;
  const count = `${Math.min(length, min)} of ${min} characters`;
  if (length >= min) return { enabled: true, count };
  const left = min - length;
  return {
    enabled: false,
    count,
    reason: `Write at least ${min} characters (${left} more)`,
  };
}

export type DecisionDraft = { decision: Decision; comment: string; comments?: PlanComment[] };

/** What must be written before a decision is sent: the server refuses it otherwise. */
export function validateDecision(
  d: DecisionDraft,
  rules?: Pick<NonNullable<ApprovalView["rules"]>, "reason">,
): Availability {
  if (rules?.reason) {
    const check = reasonCheck(d.comment);
    return check.enabled ? YES : no(check.reason);
  }
  const length = d.comment.trim().length;
  if (d.decision === "approve") return YES;
  if (d.decision === "request_changes")
    return length > 0
      ? YES
      : no(
          (d.comments?.length ?? 0) > 0
            ? "Add a sentence for the agent: your line comments go with it"
            : "Say what should change: it goes to the agent",
        );
  return length >= MIN_REASON
    ? YES
    : no(
        `Say why you reject it: at least ${MIN_REASON} characters${length > 0 ? ` (${MIN_REASON - length} more)` : ""}`,
      );
}

/** The decision as the client sends it: the approval's id and the bindings that were on screen. */
export function decisionInput(
  runId: string,
  approval: Pick<ApprovalView, "approvalId" | "bindsTo">,
  d: DecisionDraft,
): DecideInput {
  const comment = d.comment.trim();
  const comments = (d.comments ?? []).filter((c) => c.text.trim().length > 0);
  return {
    runId,
    decision: d.decision,
    artifactHash: approval.bindsTo[0]?.hash ?? "",
    approvalId: approval.approvalId,
    bindsTo: approval.bindsTo,
    ...(comment ? { reason: comment } : {}),
    ...(comments.length > 0 ? { comments } : {}),
  };
}

/** The decision from an Inbox row, bound to what the row showed. */
export function rowDecisionInput(item: InboxItem, d: DecisionDraft): DecideInput | undefined {
  if (!item.approval) return undefined;
  return decisionInput(item.runId, item.approval, d);
}

/* ------------------------------------------------------------------ plan comments */

/** A comment on one line of the plan, quoting the line so it still reads after the plan changes. */
export function lineComment(line: number, source: string, text: string): PlanComment {
  return { line, quote: source.trim(), text: text.trim() };
}

/** Adds a comment, or replaces the one already on that line; an empty text removes it. */
export function putComment(list: readonly PlanComment[], c: PlanComment): PlanComment[] {
  const rest = list.filter((x) => x.line !== c.line);
  if (c.text.trim().length === 0) return rest;
  return [...rest, c].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

export const removeComment = (list: readonly PlanComment[], line: number): PlanComment[] =>
  list.filter((c) => c.line !== line);

export function commentsByLine(list: readonly PlanComment[]): Map<number, PlanComment[]> {
  const out = new Map<number, PlanComment[]>();
  for (const c of list) {
    if (c.line === undefined) continue;
    out.set(c.line, [...(out.get(c.line) ?? []), c]);
  }
  return out;
}

/* ------------------------------------------------------------------ plan versions */

export type PlanVersions = {
  /** The plan the open (or latest) plan approval binds */
  current?: ArtifactView;
  /** The plan it replaced, when this is a revision */
  previous?: ArtifactView;
  /** Every plan version, oldest first */
  all: ArtifactView[];
};

export function planVersions(
  run: Pick<RunDetail, "artifactViews" | "approvalViews">,
): PlanVersions {
  const all = (run.artifactViews ?? []).filter((a) => a.type === PLAN_TYPE);
  const bound = run.approvalViews
    ?.findLast((a) => isPlanApproval(a, all))
    ?.bindsTo.map((b) => b.hash);
  const current = all.findLast((a) => bound?.includes(a.hash)) ?? all.at(-1);
  const previous = current ? all.findLast((a) => a.supersededBy === current.hash) : undefined;
  return { ...(current ? { current } : {}), ...(previous ? { previous } : {}), all };
}

/** The approval a plan version was (or is) decided under. */
export function approvalOfPlan(
  run: Pick<RunDetail, "approvalViews">,
  plan: Pick<ArtifactView, "hash"> | undefined,
): ApprovalView | undefined {
  if (!plan) return undefined;
  return run.approvalViews?.findLast((a) => a.bindsTo.some((b) => b.hash === plan.hash));
}

export type Feedback = {
  by: string;
  at: string;
  comment?: string;
  comments: PlanComment[];
};

/** What reviewers asked for on a plan version: the request-changes decisions and their comments. */
export function feedbackOn(approval: ApprovalView | undefined): Feedback[] {
  return (approval?.decisions ?? [])
    .filter((d) => d.decision === "request_changes")
    .map((d) => ({
      by: d.actor.displayName ?? d.actor.id,
      at: d.at,
      ...(d.comment ? { comment: d.comment } : {}),
      comments: d.comments ?? [],
    }));
}

/* ------------------------------------------------------------------ quorum */

export type QuorumView = {
  group: string;
  have: number;
  need: number;
  eligible: string[];
  done: boolean;
};

export function quorumOf(approval: Pick<ApprovalView, "quorum">): QuorumView[] {
  return approval.quorum.map((g) => ({
    group: g.group,
    have: Math.min(g.approvals, g.required),
    need: g.required,
    eligible: g.eligible.map((p) => p.displayName ?? p.id),
    done: g.approvals >= g.required,
  }));
}

/** Why someone is on an approval's excluded list, as far as the run can tell. */
export function exclusionReason(
  person: { id: string; kind: string },
  run: Pick<RunDetail, "requesterId" | "startedById" | "lastPusherId">,
): string {
  if (person.id === run.requesterId) return "requested the work";
  if (person.kind === "bot" || person.kind === "system") return "the agent's identity";
  if (person.id === run.lastPusherId) return "pushed the last change";
  if (person.id === run.startedById) return "started the run";
  return "separation of duties";
}

/* ------------------------------------------------------------------ plan review history */

export type PlanDecisionView = {
  by: string;
  at: string;
  decision: ApprovalView["decisions"][number]["decision"];
  channel: string;
  comment?: string;
  comments: PlanComment[];
};

export type PlanVersionHistory = {
  /** 1-based */
  version: number;
  plan: ArtifactView;
  status?: ApprovalView["status"];
  decisions: PlanDecisionView[];
};

/**
 * Every plan version, newest first, with the decisions taken on it and their line comments
 * (`ApprovalView.decisions[].comments`): the plan review's history.
 */
export function planHistory(
  run: Pick<RunDetail, "artifactViews" | "approvalViews">,
): PlanVersionHistory[] {
  const { all } = planVersions(run);
  return all
    .map((plan, i) => {
      const approval = approvalOfPlan(run, plan);
      return {
        version: i + 1,
        plan,
        ...(approval ? { status: approval.status } : {}),
        decisions: (approval?.decisions ?? []).map((d) => ({
          by: d.actor.displayName ?? d.actor.id,
          at: d.at,
          decision: d.decision,
          channel: d.channel,
          ...(d.comment ? { comment: d.comment } : {}),
          comments: [...(d.comments ?? [])].sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
        })),
      };
    })
    .reverse();
}
