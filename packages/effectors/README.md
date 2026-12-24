# @agentrail/effectors

GitHub App writes for Milestone 1b. The coordinator registers the array returned
by `createEffectors({ client, owner, botLogin, runBaseUrl })` by effector name.
Supply a GitHub client backed by the App installation token provider, the
installation's repository owner, the App's bot login (such as `factory[bot]`),
and the Factory web app base URL. The same GitHub client serves REST and
GraphQL.

| Effector | Parameters | Result |
| --- | --- | --- |
| `github.open_pull_request` | Optional `readinessHeadline`. Requires a git change. | Draft PR, the PR this effect opened earlier in any state, or an existing open PR for the change's head and base branches |
| `github.comment` | Required `body`, optional `number` defaulting to the GitHub issue or PR work item | Comment `id`, target `number`, and comment `url` |
| `github.mark_ready` | Optional PR `number` | Ready PR |
| `github.merge_pull_request` | Optional PR `number` and `method` (`squash` by default, `merge`, or `rebase`). Requires approval of the change. | PR with `status: "queued"` (with `queueEntryId` for a merge queue), or `status: "merged"` and `mergeSha` |
| `github.revert` | Source `pullRequest.number` (preferred) or `number`, and optional `reason` for the body | Draft revert PR for a merged PR |
| `github.submit_review` | Required `event` (`COMMENT`, `APPROVE` or `REQUEST_CHANGES`), `body` (optional for `APPROVE`), optional PR `number`, `commit_id` (required for `APPROVE`) and `comments` | Review `id`, PR `number`, review `url` and GitHub's review `state` |
| `github.add_labels` | Required `labels`, optional `number` defaulting to the GitHub issue or PR work item | Target `number` and the `labels` it now has |
| `github.remove_labels` | The same | The same |
| `github.approve_workflow_run` | Required `run_id` and `head_sha`. Requires approval of the artifact the stage applies. | `runId`, `url`, `headSha`, and `status: "approved"`, or `status: "not_waiting"` with the run's `runStatus` and `conclusion` |

With `mode: "update_in_place"`, `github.comment` uses a stable marker for the run and a positive integer `revision`. It creates the comment on first delivery and edits the bot's existing comment on subsequent revisions. Redelivering an older revision preserves the newer status.

### Reviews

Each entry of `comments` is `{ path, line, side, start_line?, body }`. `side` is `LEFT` or
`RIGHT` (the default), `null` counts as absent, and other fields are dropped. GitHub refuses the
whole review when a line isn't in the PR's diff (`review_refused`).

- **`APPROVE` can reach GitHub with no person involved.** A `lookup` effector can't require
  approval (ADR-0018), and an approval by an App with `contents: write` (preset `1b`) can satisfy
  a branch's required reviews. To put a person in front of every review, list
  `github.submit_review` in the team policy's `floors.approvals.before_effectors`.
- `APPROVE` is refused (`head_moved`) when the PR's head is no longer `commit_id`. That check and the
  review are two GitHub calls, so a push between them can still leave an approval on the older
  commit. Turn on GitHub's "Dismiss stale pull request approvals when new commits are pushed" for
  the branch. GitHub doesn't document whether that covers an approval that lands just after the push.
- GitHub doesn't let an account approve or request changes on its own PR, so the factory can only
  `COMMENT` on PRs it opened (`own_pull_request`).
- A factory never counts its own reviews as an approval of its runs. A second factory on the same
  repository doesn't recognize them: it counts a review posted with an approver's personal token as
  that person's vote. Use an App there, whose reviews never count.

### Labels

GitHub compares label names without case, and can create a label the repository doesn't have yet
when one is added. Removing a label that isn't there succeeds. GitHub's API can't remove a label
named `.` or `..`, so those are refused. A label the factory adds comes from a bot, which issue
intake ignores unless the source's admission sets `ignore_bots: false`. A factory running with
`--github-token` labels as that token's user instead, so there it can start a run.

### Workflow runs

Approving a fork's workflow run executes a stranger's code on the repository's CI. The approval
binds the artifact the effect stage applies, so have an agent write `run_id` and `head_sha` into
an artifact, bind the approval to it, and read both parameters from it. A run of another commit is
refused (`head_moved`). A run that isn't waiting for approval succeeds with
`status: "not_waiting"` whatever its conclusion, so check `conclusion` if it matters.

As with a merge, an approval that earned autonomy gave counts. List the effector in
`before_effectors` to require a person's. The App needs `actions: write`, which no preset includes
(`factory github-app create --actions-write`). Without it the effect fails with
`actions_permission_required`. To change an existing App, edit its permissions on GitHub, then
accept the change on the installation.

### Results

PR results include `number`, `url` and `headSha`. Successful results set
`externalUrl` to the URL of the PR, comment, review or workflow run. PR-number defaults use the
change's branch, then the GitHub PR work item. A queued result means GitHub
accepted the PR into the merge queue. The coordinator waits for the observed
merge before starting post-merge checks.

On a branch without a merge queue, a direct merge refused for pending required
checks returns the retryable code `checks_pending`. The coordinator retries
the direct merge once a minute for up to 60 minutes. The effector reads the
PR's merge and review state and paginates required check results. A required
failure ends the merge attempt. If it finds an existing auto-merge request,
the effector disables it before attempting the merge.

Before a new merge or enqueue, the effector compares the PR's head, base branch
and base SHA with the approved change, marks drafts ready, and passes the
approved head SHA to GitHub. The coordinator checks the head again when it
observes a merge queue result. GitHub's merge endpoints cannot pin the base SHA
atomically. Strict required checks or merge queue checks can cover base movement
after that comparison.

Each delivery reconciles with GitHub before writing. Comment, review and revert recovery
checks the configured bot's marker. Revert recovery scans PRs created since
the source PR merged. Keep the marker in the GitHub body for
recovery. One factory instance serializes overlapping deliveries of a key.
The outbox should keep one active writer per key across processes because GitHub
does not offer an atomic marker lookup and create for comments, reviews and revert PRs.

## Guarantees

Each effector declares what a repeated delivery may do (`Effector.guarantee`, ADR-0018):

| Effector | Guarantee | Why |
| --- | --- | --- |
| `github.open_pull_request` | `lookup` | GitHub refuses a second open PR for a head and base, but not one after the first was closed. The lookup finds the PR carrying this effect's marker in any state, closed included |
| `github.comment` | `lookup` | It looks for its marker before posting; GitHub has no conditional create |
| `github.revert` | `lookup` | It looks for a PR carrying its marker, newest first back to the original merge |
| `github.mark_ready` | `idempotent` | It sets a state |
| `github.merge_pull_request` | `idempotent` | The merge is guarded by the head SHA |
| `github.submit_review` | `lookup` | It looks for its marker before submitting; GitHub takes the same review twice |
| `github.add_labels`, `github.remove_labels` | `idempotent` | They set a state |
| `github.approve_workflow_run` | `idempotent` | It approves only a run that is waiting for approval, at the expected head SHA |

A `lookup` effect can still duplicate when GitHub commits the first call after the lookup of a
redelivery. The coordinator waits `EffectAmbiguityMs` (two minutes) on its own clock before
redelivering one, and an outcome three lookups couldn't settle blocks the run (`outcome_unknown`)
until a person retries it under the same key. An effector that requires approval must be
`idempotent`; the scheduler refuses any other at startup.

The shared [workflow contract](../workflow/src/contract.ts) defines the request,
result, and approval binding.
