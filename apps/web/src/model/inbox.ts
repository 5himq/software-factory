/**
 * The Inbox ("Needs you") read model, derived from runs (docs/architecture-plan.md §5.10).
 * Sections are saved queries; the Inbox is team-wide with a "Mine" filter.
 */
import {
  bindingOf,
  exclusionFor,
  latestDecisions,
  quorumStatus,
  staleApprovers,
} from "./approval.ts";
import type { InboxItem, InboxSection, Principal, RunDetail } from "./types.ts";

/** §5.10's saved queries, in order. "Returned to you" rows land in Approvals. */
export const SECTIONS: { id: InboxSection; label: string }[] = [
  { id: "approvals", label: "Approvals for you" },
  { id: "stale", label: "Changed since you approved" },
  { id: "questions", label: "Questions" },
  { id: "overrides", label: "Override requests" },
  { id: "inconclusive", label: "Inconclusive" },
  { id: "blocked", label: "Blocked" },
];

/** Team-wide section label: "Approvals for you" reads wrong when the list is everyone's. */
export function sectionLabel(section: InboxSection, scope: Scope): string {
  if (scope === "team" && section === "approvals") return "Approvals";
  return SECTIONS.find((s) => s.id === section)?.label ?? section;
}

/** Quorum summary text for an Inbox approval row (e.g. `2 of codeowners · you + 1 more`). */
export function quorumSummary(quorum: NonNullable<InboxItem["quorum"]>, mine: boolean): string {
  const rest = mine
    ? `you + ${Math.max(0, quorum.need - quorum.have - 1)} more`
    : `${quorum.have}/${quorum.need}`;
  return `${quorum.need} of ${quorum.group} · ${rest}`;
}

export type Scope = "team" | "mine";

export function deriveInbox(
  runs: readonly RunDetail[],
  people: ReadonlyMap<string, Pick<Principal, "id" | "kind">>,
): InboxItem[] {
  const items: InboxItem[] = [];
  for (const run of runs) {
    const base = {
      runId: run.id,
      title: run.title,
      template: run.template,
      risk: run.risk,
      state: run.state,
      stages: run.stages,
      gates: run.gates,
      costUsd: run.costUsd,
      agentMinutes: run.agentMinutes,
      artifactHash: run.artifact?.hash,
    };
    if (run.state === "awaiting_approval" && run.artifact && run.policy) {
      const { artifact, policy } = run;
      const quorum = quorumStatus(run, policy, run.approvals, artifact, people);
      if (quorum.complete) continue;
      const stale = staleApprovers(run.approvals, artifact).filter((id) =>
        policy.eligible.includes(id),
      );
      const current = new Set(
        latestDecisions(run.approvals)
          .filter((a) => a.decision === "approve" && bindingOf(a, artifact) !== "stale")
          .map((a) => a.approverId),
      );
      const open = policy.eligible.filter((id) => {
        if (current.has(id) || stale.includes(id)) return false;
        const person = people.get(id) ?? { id, kind: "user" as const };
        return exclusionFor(person, run, policy) === null;
      });
      const shared = {
        ...base,
        quorum: { have: quorum.have, need: quorum.need, group: policy.groupLabel },
        escalateAt: policy.escalateAt,
        expireAt: policy.expireAt,
        since: run.updatedAt,
      };
      if (stale.length > 0) {
        items.push({
          ...shared,
          id: `stale:${run.id}`,
          section: "stale",
          assigneeIds: stale,
          interdiff: run.interdiff,
        });
      }
      if (open.length > 0) {
        items.push({
          ...shared,
          id: `approvals:${run.id}`,
          section: "approvals",
          assigneeIds: open,
        });
      }
    } else if (run.state === "awaiting_input" && run.question) {
      items.push({
        ...base,
        id: `questions:${run.id}`,
        section: "questions",
        assigneeIds: [run.requesterId],
        question: run.question,
        since: run.question.askedAt,
      });
    } else if (run.state === "blocked" && run.blocked) {
      items.push({
        ...base,
        id: `blocked:${run.id}`,
        section: "blocked",
        assigneeIds: [run.blocked.ownerId],
        blocked: run.blocked,
        since: run.updatedAt,
      });
    }
  }
  return items;
}

export function filterScope(
  items: readonly InboxItem[],
  scope: Scope,
  userId: string,
  /** The factory's owner, who may answer every agent's question */
  ownerId?: string,
): InboxItem[] {
  if (scope === "team") return [...items];
  return items.filter(
    (i) =>
      i.mine ||
      i.assigneeIds.includes(userId) ||
      (i.section === "questions" && ownerId !== undefined && userId === ownerId),
  );
}

export type InboxGroup = { section: InboxSection; items: InboxItem[] };

/** Sections in their fixed order, empty ones left out; high risk first, then oldest first. */
export function groupInbox(items: readonly InboxItem[]): InboxGroup[] {
  // Unclassified sorts with high: it gets high's friction too
  const rank = (r: InboxItem["risk"]) => (r === undefined ? 0 : { high: 0, medium: 1, low: 2 }[r]);
  return SECTIONS.map(({ id }) => ({
    section: id,
    items: items
      .filter((i) => i.section === id)
      .sort((a, b) => rank(a.risk) - rank(b.risk) || a.since - b.since || a.id.localeCompare(b.id)),
  })).filter((g) => g.items.length > 0);
}

/** The flat order J and K walk through. */
export const triageOrder = (groups: readonly InboxGroup[]): string[] =>
  groups.flatMap((g) => g.items.map((i) => i.id));

export type TriageAction = "next" | "prev" | "approve" | "open" | "select";

export type KeyLike = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
};

/** J/K move, A approve, O open, X select. Modified keys belong to the browser and the command menu. */
export function keyToTriage(e: KeyLike): TriageAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  switch (e.key) {
    case "j":
    case "J":
    case "ArrowDown":
      return "next";
    case "k":
    case "K":
    case "ArrowUp":
      return "prev";
    case "a":
    case "A":
      return "approve";
    case "o":
    case "O":
    case "Enter":
      return "open";
    case "x":
    case "X":
      return "select";
    default:
      return null;
  }
}

/** Moves the cursor by delta, clamped to the list; an unknown cursor starts at the top. */
export function moveCursor(
  order: readonly string[],
  cursor: string | null,
  delta: number,
): string | null {
  if (order.length === 0) return null;
  const at = cursor === null ? -1 : order.indexOf(cursor);
  if (at === -1) return order[0] ?? null;
  const next = Math.min(order.length - 1, Math.max(0, at + delta));
  return order[next] ?? null;
}

/** Keeps the cursor on a row that still exists after the list changed. */
export function reconcileCursor(
  order: readonly string[],
  cursor: string | null,
  previousOrder: readonly string[],
): string | null {
  if (cursor !== null && order.includes(cursor)) return cursor;
  if (order.length === 0) return null;
  const was = cursor === null ? -1 : previousOrder.indexOf(cursor);
  if (was === -1) return order[0] ?? null;
  // The row left (approved, answered): land on whatever now sits at its place
  return order[Math.min(was, order.length - 1)] ?? null;
}

export function toggleSelected(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
