// @agentrail/approvals: approval policies as pure functions (P1-22). See the README.
export { approvalCelVariables, type CelPredicate, celPredicate } from "./cel.ts";
export {
  type CodeOwner,
  type CodeOwners,
  type CodeOwnersIssue,
  type CodeOwnersRule,
  codeOwnerPrincipals,
  compilePattern,
  matchingRule,
  ownersOf,
  type PathMatcher,
  parseCodeOwners,
} from "./codeowners.ts";
export { durationMs } from "./duration.ts";
export {
  decisionFromGitHubReview,
  type GitHubReview,
  type GitHubReviewContext,
  type GitHubReviewMapping,
} from "./github-review.ts";
export {
  ALL_EXCLUSIONS,
  type ApprovalDetail,
  type ApprovalOpenRequest,
  type ApprovalPoliciesOptions,
  type AuthenticatedDecisionInput,
  type AutonomyInput,
  approvalPolicies,
  approvalTimers,
  autonomyAllows,
  DEFAULT_DECISIONS,
  DEFAULT_GROUP,
  type DetailedApprovalOpened,
  effectiveExclusions,
  escalate,
  escalationApprovers,
  excludedParties,
  MAX_REMINDERS,
  nextReminder,
  openedState,
  quorumMet,
  sameBindings,
} from "./policies.ts";
export {
  accountKey,
  includesAccount,
  includesPrincipal,
  principalKey,
  sameAccount,
  samePrincipal,
} from "./principal.ts";
export { assignSeats, currentSequentialGroup } from "./quorum.ts";
export { type ApprovalEvent, type ReduceOptions, reduceApproval } from "./reduce.ts";
export { resolveApprovers } from "./resolve.ts";
