import { record } from "../manifest.ts";

export const metaMetrics = ["acceptance", "revert_rate", "review_minutes", "cost"] as const;

export type ProposalKind = "context" | "profile" | "stage-model";

// Only one direct child, ASCII, exact case and extension. Dotted workflow names are common.
export function proposalKind(path: string): ProposalKind | null {
  if (
    /[^a-z0-9./_-]/.test(path) ||
    /(?:codeowners|team[-_]?policy|approvals?|gates?|autonomy|evals?|holdout|scorers?|mining)/i.test(
      path,
    )
  )
    return null;
  if (/^\.factory\/context\/[a-z][a-z0-9_-]*\.md$/.test(path)) return "context";
  if (/^\.factory\/profiles\/[a-z][a-z0-9_-]*\.yaml$/.test(path)) return "profile";
  return /^\.factory\/workflows\/[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)*\.yaml$/.test(path)
    ? "stage-model"
    : null;
}

export interface Proposal {
  findingId: string;
  target: string;
  kind: ProposalKind;
  hypothesis: string;
  metric: (typeof metaMetrics)[number];
  edits: readonly [{ field: string; value: string | number }];
}

export function isMetaProposal(p: unknown): p is Proposal {
  if (
    !record(p) ||
    typeof p.findingId !== "string" ||
    !p.findingId ||
    typeof p.target !== "string" ||
    typeof p.hypothesis !== "string" ||
    !metaMetrics.some((metric) => metric === p.metric) ||
    !Array.isArray(p.edits) ||
    !record(p.edits[0])
  )
    return false;
  if (!p.hypothesis.trim() || proposalKind(p.target) !== p.kind || p.edits.length !== 1)
    return false;
  const edit = p.edits[0];
  switch (p.kind) {
    case "context":
      return edit.field === "body" && typeof edit.value === "string" && !!edit.value.trim();
    case "profile":
      return (
        edit.field === "context.budget_tokens" &&
        typeof edit.value === "number" &&
        Number.isSafeInteger(edit.value) &&
        edit.value > 0
      );
    case "stage-model":
      return (
        typeof edit.field === "string" &&
        /^stages\.[a-z][a-z0-9_-]*\.model$/.test(edit.field) &&
        typeof edit.value === "string" &&
        /^[a-z0-9][a-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9.:_-]*(?:\/[A-Za-z0-9][A-Za-z0-9.:_-]*)*$/.test(
          edit.value,
        )
      );
    default:
      return false;
  }
}
