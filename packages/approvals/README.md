# @agentrail/approvals

Approval policies: who may decide, separation of duties, quorum and timeouts, as pure functions (Milestone 1b, P1-22). Humans approve exactly the artifact that gets applied: every decision is checked against the approval's bindings (artifact hashes).

The task board is [docs/phase-1/plan.md](../../docs/phase-1/plan.md). The interface it implements is `ApprovalPolicies` in [packages/workflow/src/contract.ts](../workflow/src/contract.ts).

```ts
import { approvalPolicies, decisionFromGitHubReview, openedState, reduceApproval } from "@agentrail/approvals";

const policies = approvalPolicies(); // or approvalPolicies({ cel }) with an injected evaluator
const opened = policies.open(input); // Result<ApprovalOpened & ApprovalDetail>
if (opened.ok) {
  let state = openedState(input.approvalId, input.bindsTo, opened.value);
  const verdict = policies.decide(state, decision, parties);
  if (verdict.accepted) state = verdict.state; // verdict.closed: satisfied | changes_requested | rejected
}
```

No I/O and no clock: the engine (P1-18) passes `now` and decision times, records the events and sets the timers. The one exception is CEL: the default evaluator loads `@agentrail/cel`'s WASM module on first use. Inject `cel` to avoid that.

## `open`

- **Approvers** per quorum group (a policy's top-level `approvers` and `count` become one group named `approvers`):
  - A static list accepts user, team, group and role references. In team mode, pass the current transaction’s directory view to `approvalPolicies({ directory })`. A role expands to active holders, including implied roles. In solo mode, roles stay unresolved.
  - The `codeowners` resolver collects owners of changed paths. In team mode it records a note for each owner lacking approval rights and applies the configured fallback when no eligible owner remains.
  - `resolver: requester`: the requester (useful only when the policy doesn't exclude them).
  - `resolver: team` with `with.team`: that team's members from `resolverInputs.teams`.
  - Other resolvers (`oncall`, `service_owner`, pack resolvers) are refused with `unsupported_resolver`.
  - `policy`: a boolean CEL expression evaluated for each candidate the factory knows (the owner, the parties, every team member) with `approver: { id, teams, roles }` (team roles include implications, and the solo owner has `["owner"]`), `change: { paths, files_changed }` when paths were supplied, and `run: { id }`. An expression that reads something unbound fails closed for that candidate.
- **Fallback:** when a resolver leaves nobody eligible after exclusions, the group falls back to `fallback`, then to `resolverInputs.owner`. Static lists and policies don't fall back.
- **Exclusions:** `requester`, `run_initiator`, `agent`, `last_pusher` (all four when the policy names none), and `agent` always, whatever the policy says: the factory's own identity never approves. Each team decision carries `authenticatedBy` from the trusted channel. The policy resolves it against the directory in the action transaction. When a policy excludes the requester, a cross-channel decision requires a directory user recorded at intake. In team mode, exclusions and distinct votes use `DirectoryView.samePerson` across all recorded bindings. In solo mode, parties compare as forge accounts (`accountKey`): a person and a bot with the same login, case-insensitive, are one account, so the factory acting with a person's GitHub token (`bot:<login>`) is also excluded as `user:<login>`, the kind its reviews arrive as. Other principals compare by kind and case-insensitive id. Only users can be eligible.
- **`when`:** a group whose condition is false is dropped. A condition that can't be evaluated keeps the group (fail closed). No group left is an error (`no_required_group`).
- **Unsatisfiable policies** are errors (`approval_unsatisfiable`) that say why: each step of the resolution, who it found, and which exclusion removed them. A quorum also needs enough *distinct* people across its groups: one person counts toward one group only.
- **Timers:** `expiresAt = now + expire_after`; reminders every `remind_every` before expiry (at most `MAX_REMINDERS` are listed; without an expiry only the first. Past them, while the approval is open, the workflow engine sets each next one, `remind_every` later, as the last one fires); one escalation at `escalate_after` if before expiry; the expiry. `escalationApprovers` (and `approvalPolicies().escalation`, which the engine calls when the escalation timer fires) resolves `escalate_to` to users, without the excluded parties, and `escalate` adds them to the state.
- **Requirements:** `require.reason` makes `approve` and `edit` need a comment (`comment_required`), like `request_changes` and `reject` always do. `require.view_artifact` is the web app's to enforce: nothing here knows what a person opened.
- **Auto-approve** is set only when `autonomy.mode` is `auto` and the work is inside the autonomy scope (risk tier, and class when the scope lists classes). In `shadow` mode `wouldAutoApprove` says what auto would have done.

## `decide`

Refusals, in the order they are checked:

| Code | When |
| --- | --- |
| `not_open` | The approval is closed, or `at` is at or after `expiresAt`. |
| `stale_binding` | The decision is for another approval id, or its bindings differ from the approval's (order doesn't matter). |
| `excluded` | The actor is an excluded party: at open, or by the policy's exclusions applied to the current `parties`. |
| `not_eligible` | Not an eligible user in any group; a decision or channel the policy doesn't offer; an `edit` without `editedArtifact`; in `sequential` order, an approval that can't help fill the groups up to the current one. |
| `already_decided` | The actor already decided (`respond` doesn't count and may repeat). |
| `comment_required` | `request_changes` or `reject` without a comment; `approve` or `edit` without one when the policy has `require.reason`. |

`approve` and `edit` count toward the quorum; the approval is `satisfied` when distinct approvers can be seated in every group (a maximum matching, so the order approvals arrive in never strands a group). `request_changes` and `reject` close it at once. Kept from Phase 0's run machine: the requester may `reject` (withdraw) or `respond` even when excluded; neither can satisfy anything.

## `reduceApproval(events, { policy })`

Folds one approval's `approval.*` events into `ApprovalState`. `approval.requested` can't carry the policy's exclusions, offered decisions, channels, order or timers, so pass the policy to restore them; without it `decide` falls back to what the event recorded (the excluded principals and the quorum). Escalation adds the escalated users to every group, never an excluded one.

## CODEOWNERS

`parseCodeOwners(text)` returns the rules and the skipped lines. GitHub's rules: the last matching pattern wins; a pattern with no owners leaves files unowned; `!` and `[ ]` are invalid; `dir/*` matches direct children only; `@org/team` resolves through `resolverInputs.teams` keyed `org/team`; email owners are ignored and reported; a line with any invalid owner is skipped as a whole.

## GitHub reviews

`decisionFromGitHubReview(review, context)` turns an `APPROVED` or `CHANGES_REQUESTED` review submitted on `context.change.headSha` into an `ApprovalDecisionInput` on channel `github_review`. A review of another commit, a comment-only, dismissed or pending review, a bot's review and a deleted user's review are ignored with a reason. So is any review of an approval that binds more than the change (`compound_binding`): a forge review attests to one Git head, never to a plan or a spec bound beside it. The caller resolves each reviewer's current position (their latest substantive review) before mapping; see `packages/cli/src/up-reviews.ts`. A changes request with no body gets a comment pointing at the review. The decision still goes through `decide`.

## What the engine passes beyond the contract

- `open(input)` accepts `ApprovalOpenInput & { autonomy?: AutonomyInput }` (the contract has no autonomy field).
- `open` returns `ApprovalOpened & ApprovalDetail` (`exclude`, `decisions`, `channels`, `order`, `require`, `wouldAutoApprove`, `notes`). Keep the object as the state's `opened`, or rebuild it from the pinned policy (the engine does, for every decision); record only the schema's fields on `approval.requested`.
- `approvalPolicies()` also has `escalation(input)`, which resolves the policy's `escalate_to` (see Timers).
