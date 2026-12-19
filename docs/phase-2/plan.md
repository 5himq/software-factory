# Phase 2: team on peer machines, release 0.2

**Status:** engineering complete on recorded/synthetic fixtures — Waves 1–5 merged to `main` (PRs #19–#23; Wave 5 merged at `ed600b8`, 2026-11-29). Originally designed (P2-00), revised (P2-00b) to answer P2-R0, and revised again (P2-00c) to answer P2-R0b.

**P2-00c's scope decision (the lead's):** Phase 2 has exactly **one coordinator per team**, the only writer; **workers**; and **trusted read-only replicas**, which browse offline but never promote. `factory coordinator promote`, standby promotion, the planned handoff, operator-fenced recovery, equal-epoch conflicts and standby blob readiness moved to **Phase 3** ([docs/phase-3/plan.md](../phase-3/plan.md)). ADR-0018's appendix keeps the deferred design.

**Exit still open:** live checks (Phase 0/1/2 real services, two machines on a tailnet, Slack app reinstall with `channels:history`/`groups:history`/`im:history`) and the 4-week design-partner pilot (3–5 teams). All Phase 2 carry-over fixes, missing wires, and technical debt are tracked in [docs/phase-3/plan.md](../phase-3/plan.md).

The goal, scope and exit criteria are in [architecture-plan §9, Phase 2](../architecture-plan.md#phase-2-team-on-peer-machines-release-02-8-weeks--code-built-on-fixtures-prs-1922-merged-pr-23-ready-live-checks--pilot-still-open). The design behind them is in §5.2, §5.3, §5.6–§5.9, §2.5, §3.3 and §5.12. This file is the task board.

The lead (Opus 5.5) owns this board:

- writes the shared contracts and briefs every task;
- reviews and merges each branch through a pull request;
- runs the checks across processes and machines.

## Kickoff decisions

- **v1beta1 stays unfrozen.** The schema `$id` domain is still the owner's open question. Phase 2 may add to v1beta1 schemas and records each addition in `schemas/v1beta1/CHANGELOG.md`; no existing field changes.
- **One coordinator per team, for its whole life** (ADR-0018). It is the only writer; its writer id is its store's node id, never derived. Recovery means restarting it. Promotion, handoff and recovery are Phase 3.
- **Trusted replicas pull the coordinator's log as commits** (ADR-0013). One store transaction is one commit, with its events, receipts and queue changes, chained. A replica ingests each commit whole, binds the coordinator's authority on the first, and serves nothing until it holds the whole migrated baseline. Only trusted nodes replicate: tagged replica nodes, and the machines of maintainers and admins, where the replica serves only its owner's socket and `factory login` sessions. Everyone else uses the coordinator's HTTP API.
- **Workers report through a fenced RPC, not their own event streams** (ADR-0014). This reads §5.9 differently: a worker never writes events. It calls `WorkerService`, and the coordinator records what it reports after checking it against the request it kept and the proxy's push record. Offline reports wait in the worker's local outbox. A report that already landed gets its first answer; a new one under a lost lease is refused, and recorded as `lease.conflict_detected` if the attempt ran again.
- **Credentials stay at the coordinator** (ADR-0014). The forge token, the model key and MCP grants never reach a worker host. A worker gets a git session and a model token per lease. Every grant lapses at the lease's expiry on the clock of the process that enforces it (factory-net's data plane and git proxy, the broker), so none outlives a coordinator that has stopped. The worker relays its sandboxes' git and model traffic to the coordinator's data plane.
- **Effects say what they guarantee** (ADR-0018): `idempotent`, `lookup` or `at least once`. Opening a pull request is `lookup`. Every delivery attempt is persisted before it runs. A lookup redelivery waits two minutes on the delivering process's own clock before it looks, and an outcome it can't settle blocks the run for a person, whose `retry` re-requests it under the same key. An effect that needs an approval must be idempotent at its receiver.
- **Gate passes stay on the coordinator** in Phase 2.
- **Solo mode doesn't change** until `factory team init` (ADR-0015). With no directory, everything behaves as in Phase 1, `role:` references included.
- **In team mode, loopback is not the owner** (ADR-0015). Owner actions need the owner's socket or a `factory login` session, on the coordinator and on a replica. Requesters from Slack and Linear must be directory users.
- **The present grants, the past excludes** (ADR-0015). Owning a run is an exact comparison with its recorded requester; historical aliases only add exclusions. A privileged user is reached only by a stable provider subject. The authenticated proof is checked again inside the action's transaction.
- **The directory moves into Wave 1.** 2a's "WhoIs → user" needs a directory to map to, so users and roles start in Wave 1, beside sync. The people-facing features (approvals by role across channels, notifications) stay in 2b.
- **"Per-team budgets" means budgets on directory groups:** a run counts against the groups owning its repository. factory.yaml's repository budgets stay, and per-workflow budgets are added (`budgets.workflows`). Spend is summed from deltas, and each run reserves its estimate at admission. A team-wide total in team policy is an open question for the owner.
- **The relay is trusted with what it carries** (ADR-0017). It reads deliveries in plaintext; the coordinator trusts only provider signatures and signed times. Only Sentry and PagerDuty use it.
- **ARR defaults to the git catalog plus the content-addressed mirror** (ADR-0003). A self-hosted ARR stays an optional backend. Hosted ARR is Phase 3.
- **The composition root is the lead's.** `packages/cli/src/up-agents.ts` wires everything, and several tasks per wave need it. A task puts its wiring in its own `packages/cli/src/up-<task>.ts` and exports one `wire…` function; the lead calls it at integration. Only P2-20 (2a assembly) edits `up-agents.ts` itself.
- **New event types come with their Timeline sentence.** `apps/web/src/data/contract-map.ts` fails the typecheck until every catalog type has one. So the one task per wave that adds events also adds their sentences and their examples; otherwise the lead adds them in the wave's contracts. In Wave 1 that task was P2-03 (the directory's events). Commits, receipts, delivery attempts and the authority record are sync records, not catalog events, so P2-01a adds none. The same goes for blocked reasons, which the web app keeps one entry per: `outcome_unknown` lands with P2-02's brief (see "Contract changes for running builders").
- **Live checks need the owner,** as in Phase 1. Tasks use fakes and recorded fixtures only (AGENTS.md rule 6). Fixtures made from vendor documentation are marked synthetic in their header until a live check replaces them.

## Milestones and when you can test

| Checkpoint | What you can test | Still a stub |
| --- | --- | --- |
| **Now (P2-00c)** | Nothing new runs beyond the merged leaf tasks. The contracts typecheck, and their tests pass on Node and Bun | Everything else |
| **Wave 1a done (P2-01a)** | Core's commit journal with its chain, receipts before fences (worker reports by request digest), the authority gates for one writer, delivery attempts and the own-clock ambiguity hold, and the one-transaction migration with its baseline, on one machine in tests | Replication, workers |
| **Wave 1 done** | Libraries with their suites: sync across processes on one machine (a Unix socket), with stubs, authority binding, baselines and rebuilds; workers through `WorkerService` in tests, with claim replays, push evidence, frozen sessions and accepted heads; the directory and roles; the push intake adapters; the relay; the broker's durable vault; the gateway config generator; egress allowlists; git session `extend` and `freeze`; budgets per workflow and group; the findings report (`factory findings`); the OpenCode and Pi mappers on fixtures | No new `factory` command except `findings`; nothing across machines |
| **2a done (end of Wave 2): the multi-machine core** | The commands are `factory up --serve-workers` on an always-on coordinator, `factory worker --coordinator mini` on a laptop, and `factory replica --coordinator mini` on a maintainer's laptop. Over the tailnet: **(1)** label an issue; the attempt runs in the laptop's Docker. **(2)** Kill the worker mid-attempt: the run shows `stalled`, then finishes on another worker with one PR. **(3)** Restart the coordinator mid-run, with an attempt running and a comment in flight: it recovers, with one PR and one comment; a coordinator down for longer than a lease leaves the worker's grants dead on factory-net's clock alone. **(4)** Take a maintainer's laptop offline: it browses its replica through its owner socket or a `factory login` session, and the banner shows how stale it is. A viewer's laptop has no replica; it browses the coordinator while online, and never sees identity events. **(5)** The coordinator's web UI over the tailnet knows who you are (WhoIs → directory user) and hides what your role can't do; on the coordinator host, the browser needs `factory login`. The same works on one machine over a Unix socket, with no tailnet | Slack, Linear, Sentry, PagerDuty; MCP; promotion, handoff and recovery (Phase 3: they were checks 5 and 7 before P2-00c) |
| **2b done (end of Wave 3): people and intake** | **(1)** Users with roles; `role:approver` and CODEOWNERS approvals; separation of duties holds when the requester approves from Slack instead of the web, and when an identity was rebound. **(2)** A Slack approval card for a low-tier run, re-checked on the server; mobile web push for an approval. **(3)** Work starts from a Slack command (Socket Mode), a Linear issue assigned to the factory's app (webhook or polling), a Sentry alert and a PagerDuty incident (webhook or the relay). **(4)** Outbound webhooks for every state change, at least once | Hosted relay (until the owner hosts it); Teams cards |
| **2c done (end of Wave 3): credentials and MCP** | **(1)** A run whose profile grants a Sentry MCP tool sees only its allowed tools (`tools/list` filtered). **(2)** The injection suite finds no credential in the sandbox or on the worker host. **(3)** A run missing a connection blocks as `needs_connection` with a Connect link; the CIMD/PKCE flow connects it and the run continues. **(4)** Egress is denied except the allowlist. **(5)** Your own Claude Code session, through the Factory MCP, claims a work item and submits into the same gates | Enterprise-managed authorization (Phase 5) |
| **2d done (end of Wave 4): several agents and context** | **(1)** A `fanout` of three attempts with `best_by` selection; a partitioned fanout with `integrate` and the gates re-run on the merge. **(2)** `spawn`. **(3)** ARR-style task profiles from the git catalog, fail-closed on a lock mismatch. **(4)** Context records, a context pack in the agent's prompt, an intent briefing, path reservations. **(5)** A preview URL per run, and joining a running session. **(6)** Team policy floors that a repo can't loosen; group budgets, with two runs starting at once never both passing one remaining limit. **(7)** The weekly findings report. **(8)** OpenCode and Pi on recorded runs | OpenCode and Pi live (the owner's keys) |
| **Phase 2 exit = release 0.2** | The exit criteria below | Phase 3 items |

### Why this order

The milestones are the brief's, with these moves:

- **Core recovery comes first** (P2-01a). Replication and workers both depend on commits, receipts read before fences, the authority gates and delivery attempts. So they start from its merge, and P2-01's old scope is split.
- **Users, roles and identity start in Wave 1.** 2a's WhoIs identity needs a directory to map to; the server needs roles to decide who may hold a replica.
- **Independent leaf work starts in Wave 1**, though its milestone is later: the broker's vault, the gateway config, egress allowlists, budgets, the findings report, the OpenCode and Pi mappers. None of it touches the engine, and each needs only existing contracts or this task's.
- **The engine lane decides the rest.** Preflight and `needs_connection` (2c), the decider's directory checks (2b), and `fanout` (2d) all edit `packages/workflow/src`, after the worker split (2a) has rewritten the scheduler. So 2c's engine work and the directory checks come in Wave 2, and 2d's in Waves 3–4.
- **Team policy floors and `spawn` come last** (Wave 4). They edit `compile.ts` and `decide.ts`, which `fanout` rewrites in Wave 3.
- **The relay** is under "Network" in the architecture plan and under 2b in the brief. It is built in Wave 1, with no dependencies, and wired with the other push intake in Wave 3.

## Phase 2 exit criteria

From the architecture plan:

- **Design partners:** 3–5 teams of 3–15 engineers running on peers for 4 weeks.
- **No credentials in sandboxes:** none ever present in a sandbox, verified by injection tests. ADR-0014 extends this to the worker host.
- **Recovery:** a coordinator restart and a laptop going offline mid-run both recover without lost or duplicated effects. ADR-0018 sets what that means per effect:
  - idempotent effects (merges, marking ready) never duplicate;
  - lookup effects (opening a pull request, comments, Linear and Slack posts) duplicate only if the provider commits the first call more than two minutes after the factory lost track of it, and an outcome they can't settle blocks the run for a person;
  - notifications are at least once.

And from this plan's checkpoints, each needing the owner's go-ahead:

- 2a's five checks over a real tailnet, with two machines.
- One live run each of the Slack card, the Linear app, a Sentry webhook and a PagerDuty webhook.
- One live MCP connection through the CIMD/PKCE flow.
- The ADR-0001-style live checks for OpenCode and Pi.

### What Phase 2 doesn't promise

These limits come from the P2-R0 review and its re-check. The UI and the docs say them plainly:

- **One coordinator, no standby.** Nothing takes over when the coordinator's machine is gone: the team waits for it to come back with its store, and replicas keep browsing, stale. There is no promotion, handoff or failover in Phase 2 (Phase 3).
- **Restoring a coordinator from a backup isn't supported.** Its replicas detect it and stop until they are rebuilt, and effects that ran after the backup may run again (lookups look first). Phase 3's recovery makes it safe.
- **Lookup effects are not exactly once.** A comment or a pull request can still duplicate if GitHub commits the first call more than two minutes after the factory lost track of it.
- **Offline browsing is for maintainers and admins,** on their own machine. A full replica holds restricted data, so other roles browse the coordinator while online.
- **The relay reads what it relays.** Self-host it, or use the hosted one under its terms. Its timestamps aren't trusted. A delivery it evicted before the coordinator pulled it is lost, and recorded as lost.
- **Slack and Linear requesters must be directory users.** Unbound people are offered the link. An unbound GitHub requester's approvals that exclude the requester must be decided on GitHub.
- **Privileged users need stable ids.** An admin's, maintainer's or approver's GitHub and tailnet bindings must carry the provider's account id.

## What Phase 1 delivered that Phase 2 builds on

Reuse these; don't rebuild them.

- **The durable engine** (`packages/core/src/engine.ts`):
  - commands, events and projections in one transaction;
  - the outbox with idempotency keys and a visibility timeout;
  - timers;
  - per-node event ids and the HLC (`clock.ts`);
  - `ingest(event, sender)`, with the sender, skew, sequence and clock checks ADR-0013 builds on;
  - `handleWorker(command, fence)`, with the `workerCommand` allowlist.
- **Leases** (`packages/core/src/leases.ts`):
  - claim, renew, release;
  - fences of stream, holder, per-stream epoch and store `generation`;
  - `promote()`, which raises the generation (unused in Phase 2: the generation stays 1).
- **The scheduler as a worker** (`packages/workflow/src/scheduler.ts`):
  - a worker id, the lease TTL (60 s) and heartbeat;
  - an expired lease is reclaimed, the run shows `stalled`, and the attempt re-runs from its stored resume bundle;
  - per-pool caps and `--max-agents`;
  - `effect.started` recorded before each delivery.
- **The catalog events Phase 2 needs:** `lease.*`, `lease.conflict_detected`, `coordinator.epoch_bumped`, `effect.started|succeeded|failed`, `fanout.*`, `blackboard.note_appended`; also `spawn` and `fanout` in `stage.schema.json`, quorum groups and the `slack` and `mobile_push` channels in `approval-policy.schema.json`, `McpGrant` and `ArrBundle` in `task-profile.schema.json`, and `worker_tags` in `pool.schema.json`.
- **Approvals** (`packages/approvals`):
  - quorum by maximum matching, the four exclusions, the timeout ladder and escalation;
  - static, CODEOWNERS, requester, team and CEL resolvers;
  - the GitHub review bridge, recorded as `github_review` through `Coordinator.act(…, via)`.
- **Effectors that find an earlier call's result** (`packages/effectors`). ADR-0018 classifies each one's guarantee on top of this.
- **The proxies:**
  - the git proxy (`go/factory-net/internal/gitproxy`, `packages/net/src/git-proxy.ts`): sessions per attempt, exact refs only;
  - the model proxy with `sfrun_` run tokens (`packages/model-proxy`);
  - Docker egress through one socket per proxy (ADR-0011) and SSH egress (ADR-0012).
- **The tsnet sidecar** (`go/factory-net/internal/node`, `packages/net`): WhoIs with capability maps, expose (to a TCP or Unix-socket target), proxy. Headscale tested (ADR-0005).
- **The broker** (`packages/broker`): run tokens, token exchange, the vault, OAuth with PKCE and `iss` checks, signed admin commands, `requiredConnections`. Its agentgateway config and 50 end-to-end tests are in `spikes/gateway` (ADR-0006).
- **Intake** (`packages/intake`): issues, the pull-request poller and cron, with admission and deterministic delivery ids.
- **The rest:**
  - the ledger and Insights (`packages/ledger`), which the findings report mines;
  - budgets per run and the estimator (`packages/budgets`);
  - telemetry from the log;
  - harness drivers and the conformance testkit (`packages/harness`);
  - the agent stage (`packages/agent-stage`);
  - the server's API v0 with SSE resume (`packages/server`);
  - the web app, the Mac app, and the red-team suite (`packages/redteam`).

## Shared contracts (owned by the lead)

Task agents code against these and don't edit them. Ask in your report if you need a change.

**From Phase 1, unchanged except as listed below:** `packages/contracts/src/envelope.ts`, `packages/gates/src/contract.ts`, `packages/verify/src/contract.ts`, and the v1beta1 schemas. Above the Phase 2 section of `packages/workflow/src/contract.ts`, the only changes are optional additions: `Effector.guarantee`, `GitProxy.extend` and `GitProxy.freeze`, `ApprovalDecisionInput.authenticatedBy`, and `Coordinator.act`'s `via.authenticatedBy`. In `api.ts`'s Phase 1 part, `RunActionRequest`'s `retry` gains an optional `effect`.

**Added in P2-00, revised in P2-00b and P2-00c:**

- **[`packages/sync/src/contract.ts`](../../packages/sync/src/contract.ts)** (new package `@agentrail/sync`): the peer sync protocol and the transport (ADR-0013):
  - `SYNC_ROUTES` (hello, log, commit, blobs), `WORKER_ROUTES` (with `pushes`), `DATA_PLANE`, the headers and `SYNC_LIMITS`;
  - `PeerIdentity` (with the stable key, pools and tags), `NodeRole` (`worker`, `replica`), `NodeGrant`, `PeerAuthenticator`;
  - commits: `LogCommit`, `CommitStub`, `CommitRef`, `CommandReceipt` (with `request` and `legacy`), `QueueRow`, `QueueChange` (with `attempt`), `Baseline`, `AuthorityChange` (`start` only);
  - `SyncHello`/`SyncWelcome`, `LogPage`, `IngestResult`;
  - `SourceLog` (the coordinator), `ReplicaLog` (the replica, over core, with `baseline` and `rebuild`), `Replicator`, `ReplicatorOptions`, `ReplicaStatus`;
  - `ReplicaBlobs`, `UploadReceipt`, `LeaseBlobs`;
  - `PeerTransport` (with abort and timeout), `PeerListener`, and `SyncRoutes`, the route groups the server mounts.
- **[`packages/workflow/src/contract.ts`](../../packages/workflow/src/contract.ts), additions at the end:**
  - identity (ADR-0018): `CoordinatorAuthority`, `AuthorityState`, `BlobReferences`;
  - effects: `EffectGuarantee`, `EffectAmbiguityMs`, `EffectAttempt`, `OutcomeUnknown`, and the optional `Effector.guarantee`;
  - the worker protocol (ADR-0014): `WorkerService` (with `pushes`), `LeaseId`, `WorkerHello`, `WorkerWelcome`, `WorkClaim`, `LeaseGrant` (with `remainingMs`), `AttemptAccess`, `AttemptAssignment`, `LeaseRenewal`, `AttemptReport`, `AcceptedHead`, `PushEvidence`, `ReportAccepted`, `ReleaseAccepted`, `WorkerRefusal`;
  - people (ADR-0015): `DirectoryView`, with `aliases`, `samePerson` (exclusions only) and the optional `authenticatedPrincipal` and `canActAs`;
  - spend windows: `SpendDelta`, `BudgetReservation`, `BudgetScope`, `BudgetAdmissionInput`, `BudgetAdmission`, and the optional `BudgetPolicy.admit`;
  - `ApprovalOpenInput.resolverInputs.roles`, optional, team mode only.
- **[`packages/contracts/src/api.ts`](../../packages/contracts/src/api.ts), additions:**
  - `MeResponse` is now `Principal & MeView` (mode, roles, permitted actions, how the caller was identified). Every new field is optional, so a bare `Principal` still satisfies it;
  - `HealthResponse.node` (`NodeView`: solo, coordinator or replica; a replica's lag and `baseline`);
  - `AccessAction`, `AuthChannel` (with `owner_socket` and `owner_session`), `AccessRefusal` (with `replica_syncing`) and `AccessError` (401/403/503);
  - `DirectoryAuthentication` and `AuthenticatedDirectoryCommand`; `EventDisclosure` and `EventDisclosureRule`;
  - `TEAM_API_ROUTES` (`users`, `nodes`), with `DirectoryResponse` (`full` or `public`), `DirectoryCommand`, `DirectoryRefusal` (with `unstable_identity`), `NodeSummary` and `NodesResponse`. These routes are kept apart from `API_ROUTES` until the server and the web app both serve them, because the web app's tests hold it to every route in `API_ROUTES`.
- **[`packages/intake/src/contract.ts`](../../packages/intake/src/contract.ts)** (ADR-0016): `InboundDelivery`, `SourceSecrets`, `VerifiedDelivery`, `VerifyResult`, `IntakeObservation`, `IntakeAdapter` and `ParseResult`; its comment describes P2-04's durable admission and freshness for new decisions only.
- **Core's new engine members** (P2-01a) are typed in ADR-0013 ("What changes in core and the store"). Core can't import `@agentrail/sync` or `@agentrail/workflow`, so it declares the same shapes, and P2-01b's tests check them with `satisfies`.
- **Schemas:**
  - [`schemas/v1beta1/user.schema.json`](../../schemas/v1beta1/user.schema.json): `User`, a new `validate` kind, plus `UserId` (always with `.` or `_`), `Role`, `Identity` (GitHub with its numeric id; tailnet with its user id, P2-00c), `Group`, `GroupBudgets`, `Directory`, `PublicUser` and `PublicDirectory`;
  - `Budgets.workflows` in `factory.schema.json`;
  - the example `examples/directory/directory.json` and the invalid fixture `factory-workflow-budget-empty`;
  - the directory's eleven event types (P2-03, merged), recorded in `schemas/v1beta1/CHANGELOG.md`.
- **The types P2-00c removed** (promotion, handoff, standby) are listed in ADR-0018's appendix, for Phase 3.

## The engine lane: work that must be serialised

Several items edit the same few files. They go one at a time, one per wave, in this order:

| Wave | Task | Edits |
| --- | --- | --- |
| 1 | P2-02 the worker split (after P2-01a's core changes merge) | `scheduler.ts` (split into a dispatcher and a worker runner), new `worker*.ts` and `dispatch*.ts`, `BlobReferences` for runs |
| 2 | P2-24 preflight, `needs_connection`, and the decider's directory checks | `scheduler.ts` (preflight at attempt start), `decide.ts`/`state.ts` (the `needs_connection` block and its resume; `isSteerer`, `requireOverride`, escalation and `canActAs` on `via.authenticatedBy`, through `DirectoryView` read in the command's transaction) |
| 3 | P2-37 `fanout`, `integrate`, selection | `compile.ts` (accept `fanout`), `decide.ts`, `state.ts`, `scheduler.ts` (a sandbox and branch per branch, `factory/<run>/b<n>`) |
| 4a | P2-40a team policy floors, budget admission at start, profile selection | `compile.ts` and `overlay.ts` (floors), `decide.ts`, `coordinator.ts`, the budget book |
| 4b | P2-40b `spawn`, path-reservation conflicts, the engine's half of live guidance and previews (after 4a merges) | `compile.ts` (spawn), `decide.ts`, `dispatch.ts`, `dispatch-records.ts` |

Other shared spots:

- **`packages/cli/src/up-agents.ts`:** see the kickoff decision. Each task writes its own `up-<task>.ts`; only P2-20 edits the root.
- **`schemas/v1beta1/events.schema.json`, the generated types and the Timeline sentences** (`apps/web/src/data/contract-map.ts`): at most one task per wave (Wave 1: P2-03, for the directory), otherwise the lead in the wave's contracts (Wave 2-0: node and context-record events).
- **`packages/sync/src/index.ts`** is P2-01b's. P2-02 imports its own worker modules by relative path; the lead adds their exports at integration.
- **`go/factory-net/go.mod` and `go.sum`:** P2-06 and P2-10 may both add modules. Each says so in its report, and the lead merges them; don't hand-merge.
- **`packages/agent-stage`:** P2-12 in Wave 1 (harness resolution only), P2-30 and P2-36 in Wave 3 on disjoint files (MCP config; skills); in Wave 4, P2-42 (the prompt), then P2-46 (resources, and the prompt reading `request.context`), P2-41 (`executor.ts`: guidance turns, the preview) and P2-40b (`outputs.ts`), on disjoint files.

## Roster

Models are chosen per task, as in Phase 1:

- Opus 5.5 or Fable 5.2 for engine and distributed-systems work;
- GPT-6.2 Astra for security-sensitive work;
- GPT-6.2 Sol for infrastructure and wiring;
- Sonnet 5.5 for UI and contained features;
- Gemini 4 Neon or Haiku 5.5 for contained, well-tested pieces.

Every task runs in its own worktree, branches from its base commit, and is merged by the lead through a pull request with signed-off commits.

### Wave 0 (this task)

| ID | Task | Deliverable |
| --- | --- | --- |
| P2-00 | Phase 2 plan, ADRs and the Wave 1 contracts | This file; ADRs 0013–0017; `packages/sync` with its contract; the additions to `workflow/src/contract.ts`, `api.ts` and the schemas; `packages/intake/src/contract.ts` |
| P2-R0 | Cross-vendor review of P2-00 (GPT-6.2 Astra) | P2-R0 review: no-go, 12 high, 5 medium, 2 low |
| P2-00b | The revision that answers P2-R0 | ADR-0018; ADRs 0013–0017 revised; the contracts revised; this board, with P2-01 split |
| P2-R0b | Re-check of P2-00b (GPT-6.2 Astra) | P2-R0b review: 4 closed, 15 partly closed, 11 new high problems |
| P2-00c | The scope decision (one coordinator per team) and the answer to P2-R0b | ADR-0018 rewritten as "coordinator identity and restart", with Phase 3's appendix; ADRs 0013–0017 revised; the contracts revised; this board, with P2-06b added and P2-01b and P2-02 re-briefed |

### Wave 1: foundations

No two lanes overlap. "Not `contract.ts`" means the package's lead-owned contract file. **Base** says where each task branches from: `p2-00b` is that revision's merge; `wave-1` is `phase-2/wave-1` with P2-00c merged; `P2-01a` is that task's merge. Tasks marked *merged* are in `phase-2/wave-1`.

| ID | Task | Base | Lane | Model | Deliverable | Test strategy |
| --- | --- | --- | --- | --- | --- | --- |
| P2-01a | Core recovery: commits, receipts, one writer, attempts, migration | p2-00b | `packages/core`, `packages/store` | Fable 5.2 | ADR-0013's core changes 1–11 and ADR-0018's core part: the commit journal with its chain, receipts and queue changes (attempts included); the store's node id as the writer id; receipts before fences, worker receipts by request digest; the authority record, written once on `start`, and its gates; commit ingest with dormant queues and authority binding; the commit size limit, stubs and the commit read; `clock-skew` with `retryAt` and `clock-ahead`; delivery attempts, the incarnation id and the `redeliverAfterMs` hold; the one-transaction migration with receipts and the baseline; `composeDomains` | Every existing core and store test unchanged. Crash injection at every write of the migration. Two engines in one process: a commit stream from one ingested by the other reproduces its projections, receipts, queue keys and attempts. Both runtimes, and the commit journal in the store's Postgres suite |
| P2-01b | Replication and transport | P2-01a | `packages/sync` (not `contract.ts`, not `src/worker*`, not `test/worker*`), `packages/net/src/client.ts` and `packages/net/src/transport.ts` (additive) | Fable 5.2 | `SourceLog`, `ReplicaLog`, `Replicator`, `ReplicaBlobs`; the hello, log, commit and blob routes; stubs; authority binding, `fork` and `ahead`; the baseline and `replica_syncing`; `rebuild`; the Unix and tailnet transports and authenticators, with key binding; `NetClient.fetch` gains a timeout and an abort signal that cancels the HTTP request | Two engines over a real Unix socket. A property test of replication under commits, restarts, page sizes, stubs and cursor loss. Tamper, gap, other-writer and restored-store cases. WhoIs from factory-net's golden files; no tailnet |
| P2-02 | Coordinator and worker processes, effect guarantees | P2-01a | `packages/workflow` (not `contract.ts`), `packages/effectors`, `packages/sync/src/worker*`, `packages/sync/test/worker*` | Opus 5.5 | `WorkerService` on the coordinator, with claims keyed by worker and claim id, the live-fence check and `remainingMs`, grant failure paths, the access lifecycle (data-plane grants, session extension, broker leases), upload receipts, push evidence, frozen snapshots, accepted heads and report checks by request digest; the worker runner with its local outbox, both-clock deadline and `GitProxy` adapter; the one-process path through the same interface; `lease.conflict_detected`, once; `WORKER_ROUTES` and a `WorkerService` client over `PeerTransport`; `BlobReferences` for runs; effect guarantees (`open_pull_request` as `lookup`), per-attempt start keys, `redeliverAfterMs`, and `outcome_unknown` with `retry` | Every existing workflow and effectors test unchanged. Workers over a JSON loopback transport with fake clocks; the scripted executor and fake harness; a fake git proxy recording pushes, with freeze; a fake data plane and broker; a fake GitHub that commits late and closes pull requests |
| P2-03 *(merged)* | Directory: users, roles and identity | p2-00b | `packages/directory` (new), `packages/approvals`, `schemas/v1beta1/events.schema.json` (the directory's events) and the generated types, `examples/events/directory.yaml`, the file count in `packages/cli/test/examples.test.ts`, the directory's sentences in `apps/web/src/data/contract-map.ts` | GPT-6.2 Astra | The directory domain and its rules, with every binding kept; `DirectoryView` for team and solo, with `aliases`, `samePerson` for exclusions, exact ownership, `authenticatedPrincipal` and `canActAs`; stable subjects for privileged bindings; the ADR-0015 permission table as data; `role:` references, `samePerson` comparisons, `authenticatedBy` and cross-channel independence in approvals; code owners without the approver role dropped with a note | Property tests for separation of duties over binding histories; the permission table checked against the ADR; Phase 1's approvals tests unchanged; a legacy `role:` policy fixture |
| P2-04 *(merged)* | Intake adapters for push sources | p2-00b | `packages/intake` (not `contract.ts`, not `test/contract.test.ts`) | GPT-6.2 Sol | Sentry, PagerDuty, Linear and Slack adapters (`verify`, `parse`); the shared matcher from observation to `WorkItemRequest`, per verified source, with requesters resolved through `DirectoryView`; shared signing secrets refused; the durable admission store, freshness for new decisions only, `resumePending` | Synthetic deliveries from each vendor's docs, marked synthetic. Signature, tamper, rotation, signed-time and maximum-age cases; a delivery replayed to another source; unsigned headers that contradict the body; deterministic, source-scoped delivery ids; a crash after the record, and a stale retry of a saved admission |
| P2-05 *(merged)* | Webhook relay | p2-00b | `packages/relay` (new) | GPT-6.2 Astra | ADR-0017: the relay server (Hono), storage (memory, SQLite), the coordinator client (register, pull, ack, `process` with `commitLoss`) with request signing, `missing` ranges, the nonce cache, `factory relay serve` as a library entry | A fake provider posting to an in-process relay; signature, timestamp-window, nonce-replay and tampered-`through` cases; retention, recorded losses and rate limits; deliveries out byte for byte |
| P2-06 *(merged)* | factory-net: system Tailscale, hosted enrollment, the relay and the data plane | p2-00b | `go/factory-net/cmd/factory-net`, `go/factory-net/internal/{api,node}`, new `go/factory-net/internal/{system,relay}`, `packages/net` (not `src/client.ts`, not `src/transport.ts`) | GPT-6.2 Sol | Detect a running `tailscaled` and serve it as a second backend behind the same socket API (ADR-0005's layer 2); enrollment with an OAuth client secret (tags required) for Tailscale's hosted control plane; `factory-net relay` on the worker host and the coordinator's data-plane listener, with the exact `DATA_PLANE` mapping and renewable data-plane grants | Go tests with `testcontrol` and a fake LocalAPI socket; streaming measured as chunk timing; a golden path table shared with the TS contract test; TS tests on golden files. No live Tailscale |
| P2-06b | Git sessions: `extend` and `freeze` | wave-1 | `go/factory-net/internal/gitproxy`, the session routes in `go/factory-net/internal/api`, `packages/net/src/git-proxy.ts` and their tests | GPT-6.2 Sol | `POST /git/sessions/<id>/extend` (later only, never past the cap the session was opened with) and `POST /git/sessions/<id>/freeze` (later pushes refused and recorded with reason `frozen`; fetches and the push records still served) on the management socket; `GitProxy.extend` and `GitProxy.freeze` in the TS client | Go unit tests: an earlier or past-cap extension refused; a session lapses at its extended expiry; a push after freeze refused and recorded; `pushes` after freeze and after close of a frozen session. TS tests against the Go binary as today |
| P2-07 *(merged)* | Broker: durable vault, run registry, keys, lease-scoped tokens | p2-00b | `packages/broker` | GPT-6.2 Astra | A run registry on an injected store; an encrypted vault (AES-256-GCM, key from the OS keychain or a 0600 file); signing-key rotation with overlap and JWKS; separate keys for run tokens and admin commands (ADR-0006 question 3); run tokens scoped to a lease id, with a renewable deadline, capped, and revoked with it | The existing broker suite unchanged; a broker restart mid-run; rotation windows; a leaked admin key can't mint run tokens; a revoked lease stops exchange |
| P2-08 *(merged)* | Budgets per workflow and group | p2-00b | `packages/budgets` | Haiku 5.5 | `BudgetPolicy.admit` (contract) over spend deltas and reservations; spend deltas from ledger entries and usage events | UTC day and month boundaries; a run that crosses midnight; two admissions where the second sees the first's reservation; release; the scope order; several groups; a property test that more spend never admits what less refused |
| P2-09 *(merged)* | MCP gateway config, lint and supervisor | p2-00 | `packages/mcp-gateway` (new) | GPT-6.2 Sol | A config generated from profile `McpGrant`s and broker endpoints; a lint enforcing every ADR-0006 condition-2 rule; a supervisor for the pinned container behind an injected Docker runner | Golden configs; one mutation test per lint rule; a fake Docker. An optional Docker suite (`MCP_GATEWAY_SUITE=1`, containers `sf-p2-09-*`) reuses the spike's checks |
| P2-10 *(merged)* | Default-deny egress with allowlists | p2-00 | `go/factory-net/internal/gateway`, `go/factory-net/cmd/egress-image`, `packages/sandbox/src/{gateway,docker}.ts` and their tests | GPT-6.2 Astra | Domain (exact and `*.suffix`) and CIDR allowlists for CONNECT passthrough, with private and link-local addresses refused after DNS resolution; the MCP gateway as a destination with the run token added outside the sandbox; the Docker provider accepts allowlists | Go unit tests, including DNS rebinding to a private address and IPv6 literals; the Docker suite in CI's sandbox job; the token never visible inside the container (environment, files, `/proc`) |
| P2-11 *(merged)* | Findings report (self-improvement, step 1) | p2-00 | `packages/ledger/src/findings*.ts` and tests, `packages/cli/src/findings*.ts` and the `findings` case in the CLI's argument parsing | Sonnet 5.5 | `mineFindings(entries, window, thresholds)` over the §5.12 signals the ledger holds; Markdown and JSON output; `factory findings [--since 7d] [--json]` | Golden reports from `examples/ledger/ledger.jsonl` and generated ledgers; thresholds; deterministic order; no model |
| P2-12 *(merged)* | OpenCode and Pi harnesses | p2-00 | `packages/harness`, `packages/agent-stage/src/harnesses.ts` | Gemini 4 Neon | Mappers, capability entries, an isolation recipe (a throwaway home and config), invocation, resume where supported, usage | The conformance testkit on synthetic fixtures from each tool's documented JSON output; unknown events kept raw, never a crash |

#### File ownership in Wave 1

The files more than one task touches, or once did, with their one owner. The contract files and their tests (`packages/sync/src/contract.ts`, `packages/sync/test/contract.test.ts`, `packages/workflow/src/contract.ts`, `packages/workflow/test/contract-phase2.test.ts`, `packages/intake/src/contract.ts`, `packages/intake/test/contract.test.ts`, `packages/contracts/src/api.ts`, `packages/contracts/test/directory.test.ts`, `schemas/v1beta1/user.schema.json`) are the lead's; no task edits them.

| File or test | Owner | Not |
| --- | --- | --- |
| `packages/core/**`, `packages/store/**` (sources and tests) | P2-01a | — |
| `packages/sync/src/index.ts`, `package.json`, `README.md`, every `src/` file but `contract.ts` and `worker*` | P2-01b | P2-02 asks in its report |
| `packages/sync/src/worker*`, `packages/sync/test/worker*` | P2-02 | P2-01b |
| `packages/sync/test/*` except `contract.test.ts` and `worker*` | P2-01b | — |
| `packages/net/src/client.ts`, `packages/net/src/transport.ts` and their tests | P2-01b | P2-06 |
| `packages/net/src/*` otherwise, `packages/net/src/index.ts` | P2-06 | P2-01b |
| `packages/effectors/**` | P2-02 | — |
| `packages/workflow/src/decide.ts` identity checks | P2-24 (Wave 2) | P2-02, P2-03 |
| `packages/approvals/**` | P2-03 | — |
| `packages/intake/**` except the contract and its test | P2-04 | — |
| `go/factory-net/internal/gitproxy`, the git session routes in `internal/api`, `packages/net/src/git-proxy.ts` | P2-06b | — |

#### Ready to brief

- **Merged** into `phase-2/wave-1`: P2-03 to P2-12.
- **Building:** P2-01a, steered to this revision (see "Contract changes for running builders").
- **Ready now,** from `phase-2/wave-1` once P2-00c is merged: P2-06b.
- **After P2-01a merges:** P2-01b and P2-02, in parallel, with the briefs below. P2-02 also needs P2-06b's `GitProxy.extend` and `freeze`; it codes against the contract with a fake, and the lead wires the real ones at integration.

#### Contract changes for running builders

P2-00c changed these contracts while P2-01a, P2-03, P2-04, P2-05, P2-06 and P2-07 were building. Each was steered to its re-check problems. Where a task had already merged, the contract now says what it built. Every change is additive to v1beta1 and to the Phase 1 contracts; Phase 2-only types changed freely before anything shipped.

| Task | Type or route | Change |
| --- | --- | --- |
| P2-01a | `CoordinatorAuthority` | `how` is `"initial"` only; `adopted` and `fencedBy` removed; `epoch` is always 1. `writer` is the store's node id, never derived |
| P2-01a | `FenceCheck` | Removed (Phase 3) |
| P2-01a | `AuthorityState` | `coordinator` or `replica` only; `recovering`, `handing_off` and `retired` removed |
| P2-01a | `AuthorityChange` | `start` only, with a new `baseline: Baseline`; `retire` and `resume` removed |
| P2-01a | `Baseline` | New: `{ events, receipts, rows }` the migration carried |
| P2-01a | `LogCommit.legacy` | The migration is one transaction with `start`; receipts and pending rows split under `commitBytes` |
| P2-01a | `CommitStub`, `SYNC_ROUTES.commit` | New: an oversized legacy commit's stand-in, and `GET /sync/v1/commits/:writer/:seq` |
| P2-01a | `SYNC_LIMITS` | `legacyCommitBytes`, `standbys` and `handoffDrainMs` removed |
| P2-01a | `CommandReceipt` | New optional `request` (the worker request's digest, which a retry is compared with) and `legacy` |
| P2-01a | `QueueChange` | New `{ op: "attempt", kind: "effect", key, attempt, due }` |
| P2-01a | `EffectAttempt` | New (workflow contract): `{ n, incarnation, at }`, recorded before each delivery |
| P2-01a | `IngestResult` errors | New `not-followed` and `baseline-mismatch` |
| P2-01a | Engine members (ADR-0013's typed block) | `handoff`, `promote`, `resume` removed; `commits` loses `orphaned` and returns stubs; new `commit(ref)`, `baseline()`, `incarnation`; `handleWorker` takes the request digest; `dispatch` passes the attempt and holds rows marked `redeliverAfterMs` |
| P2-01a | `LeaseId` | Unchanged; the generation stays 1 |
| P2-03 | `DirectoryAuthentication` | Promoted from `packages/directory` into `api.ts`. The directory package can re-export it |
| P2-03 | `DirectoryView` | `samePerson` documented as an exclusion check only; `runs.act_own` an exact comparison with the run's recorded requester; new optional `authenticatedPrincipal(proof)` and `canActAs(proof, actor, action, run?)`, as P2-03 built them (solo views may omit them; required once `soloDirectory` has them) |
| P2-03 | `ApprovalDecisionInput.authenticatedBy` | New, optional: the trusted proof, as P2-03's `AuthenticatedDecisionInput` carries it |
| P2-03 | `AuthenticatedDirectoryCommand` | New in `api.ts`: `DirectoryCommand` plus the server's `authenticatedBy` |
| P2-03 | `Coordinator.act` `via.authenticatedBy` | New, optional: the proof the decider re-checks in the action's transaction (P2-24) |
| P2-03 | `DirectoryRefusal` | New `unstable_identity`, which P2-03's `TeamRefusal` already adds |
| P2-03 | `TailnetIdentity.id` (`user.schema.json`) | New, optional decimal text: WhoIs's stable user id. P2-03's `stableSubject` can accept tailnet bindings once it reads it |
| P2-03 | `EventDisclosure`, `EventDisclosureRule` | New in `api.ts`: P2-03 exports the disclosure table beside the permission table (a follow-up: the lead or P2-21) |
| P2-03 | `events.schema.json` | P2-03's eleven directory events recorded in `CHANGELOG.md` |
| P2-04 | `packages/intake/src/contract.ts` comments | The pipeline persists the admission before `recordIntake`; freshness applies only to new decisions; shared signing secrets are refused. No type changed; `VerifyResult` already had `stale` |
| P2-05 | ADR-0017 wire format | Pages carry `missing` ranges and `next`; a loss is recorded through `recordIntake` (`relay_lost`) before the client moves past it. Matches P2-05 as merged; no contract type changed |
| P2-06 | `GitProxy.extend`, `GitProxy.freeze` | New, optional, built by the new task P2-06b (gitproxy wasn't in P2-06's lane). P2-06's data-plane grants are the remote-worker half of problem 2, unchanged |
| P2-07 | ADR-0018 "Leases and their access" | Names P2-07's renewable broker lease deadline as the broker's half of problem 2. No contract type changed |
| P2-02 (lead, with its brief) | `BlockedReason` (`common.schema.json`) and `BlockedDetail.effect` (`events.schema.json`) | Add `outcome_unknown`, and `effect` (the idempotency key) required for it, plus its entry in `apps/web/src/model/states.ts` (`BLOCKED` keeps one per reason, so the typecheck needs it) |
| P2-01b, P2-02 (not started) | `NodeRole`, `SyncHello`, `SyncWelcome`, `SyncErrorCode`, `SyncError`, `ReplicaLog`, `ReplicaStatus`, `ReplicatorOptions`, `SourceLog` | `standby`, `epochSeen`, `successor`, `epoch_conflict`, `stale_epoch`, `orphaned`, `adopted`, `quarantine`, `readiness` and `handoff` removed; `candidates` is one `coordinator`; new `baseline()`, `rebuild()`, `commit(ref)` and state `copying` |
| P2-01b, P2-02 (not started) | `HandoffRequest`, `HandoffResult`, `StandbyReadiness`, `SYNC_ROUTES.handoff` | Removed (Phase 3) |
| P2-02 (not started) | `WorkerHello`, `WorkerRefusal`, `LeaseGrant`, `WorkerService`, `WORKER_ROUTES` | `epochSeen`, `stale_epoch` and `superseded` removed; new `LeaseGrant.remainingMs`, `WorkerService.pushes` and `WORKER_ROUTES.pushes`; new `PushEvidence` and `AcceptedHead` |
| P2-21, P2-22 (Wave 2) | `NodeView`, `NodeSummary`, `AccessRefusal`, `RunActionRequest` | `authority` and `ready` removed, new `baseline`; `standby` removed; `not_coordinator` removed, new `replica_syncing`; `retry` gains `effect` |

#### Brief notes for Wave 1

**P2-01a, core recovery: commits, receipts, one writer, attempts, migration** *(building; steered by the lead to P2-00c)*.

- **Read first:**
  - ADR-0018, then ADR-0013's "Commits", "Resuming", "A replica's baseline" and "What changes in core and the store";
  - the commit types in `packages/sync/src/contract.ts`, and `CoordinatorAuthority`, `AuthorityState` and `EffectAttempt` in `packages/workflow/src/contract.ts`;
  - `packages/core/src/{engine,leases,domain,clock,projections}.ts` and `packages/store/src/{types,index,migrate}.ts`.
- **Implements** ADR-0013's core changes 1–11 and ADR-0018's core part, with the engine members typed in ADR-0013. Core declares the commit and attempt shapes itself (it can't import `@agentrail/sync` or `@agentrail/workflow`); keep them field for field.
- **Not any more** (Phase 3): `handoff`, `promote`, `resume`, per-epoch writer ids, `orphaned`, the retire and resume authority changes.
- **Acceptance tests:**
  1. The migration of a Phase 1 store is one transaction. A crash at every write leaves the untouched Phase 1 store or the fully migrated one, and the next start migrates again. The result is one legacy commit per event, the receipts and pending rows split under `commitBytes`, then `start` with a matching `Baseline`.
  2. A Phase 1 receipt answers its key after migration; a different command under it is `key-conflict`. An event larger than a page migrates and is served as a stub.
  3. The writer id is the store's node id; commits and events by any other writer are never written.
  4. `handle`, `fireTimer`, `dispatch`, `leases.claim` and `renew` refuse (`not-authority`) on a replica.
  5. An identical command after its lease ended returns its receipt, and a different one under the key is `key-conflict`. A worker command retried with the same request digest but a differently built command returns its receipt.
  6. Two engines: every commit of one, ingested by the other, gives equal projections, receipts, pending queue keys and attempts. A revert watch that found nothing settles its row on both. A commit by another writer, or a `start` with a wrong baseline, is refused.
  7. Chains: a commit with one changed byte fails `chain-mismatch`; a `seq` gap fails `sequence-gap`; a commit too large to write is refused before anything is written.
  8. Attempts: `dispatch` records attempt *n* before `deliver` runs and passes it with the previous one; a row whose intent set `redeliverAfterMs` isn't taken before the wait has passed on a fake monotonic clock, measured from the incarnation's start or from its own previous attempt, whatever the previous attempt's wall time says.
  9. A commit six minutes ahead fails `clock-skew` with `retryAt`; a coordinator whose HLC is six minutes ahead of its wall clock refuses local appends (`clock-ahead`).
  10. `composeDomains` keeps two domains' projections apart, and one domain's decider reads the other's global projection in the same transaction.
  11. Both runtimes, and the commit journal in the store's Postgres suite.

**P2-01b, replication and transport** *(re-briefed in P2-00c; brief once P2-01a merges)*.

- **Read first:**
  - ADR-0013, ADR-0018 (its appendix only to know what is *not* in scope);
  - `packages/sync/src/contract.ts`;
  - P2-01a's merged core API;
  - `packages/net/src/{client,transport}.ts` and ADR-0005;
  - `packages/server/src/core-source.ts`, for how the server reads history today.
- **The single-writer world.** One coordinator per team; a replica follows the one address it was given, binds the authority on `start`, and never promotes. There are no standby, handoff, candidate lists, orphans or epoch conflicts. Cross-writer tests aren't needed; single-writer chain and restart tests are.
- **Implements** every interface in the sync contract except `WORKER_ROUTES`, `UploadReceipt` and `LeaseBlobs`, plus `NetClient.fetch`'s timeout and abort signal.
- **Acceptance tests:**
  1. ADR-0013 condition 4's property test: under commits, replica restarts, page sizes, stubs and cursor loss, the replica's `history()`, projections, receipts and dormant queues (attempts included) equal the coordinator's.
  2. Skew of six minutes: hello answers `clock_skew` and nothing is ingested.
  3. Chain: a tampered commit, a gap, or a commit by another writer is refused, and the replica stops (`fork`) without keeping any of it.
  4. Authority: a page whose authority has another writer or key stops the replica (`fork`).
  5. Restored store: a coordinator restored from a copy makes the replica stop with `ahead`, then `fork` once it writes past the replica's head; `rebuild` exports the old log and copies the new one from the start, keeping the blob cache.
  6. Baseline: until it ingests `start`, the replica's `baseline()` is false and its status `copying`; a `start` whose `Baseline` doesn't match the legacy commits before it is `baseline-mismatch`.
  7. Stubs: a legacy commit larger than `pageBytes` arrives as a `CommitStub`, is fetched from `SYNC_ROUTES.commit`, re-chains to the stub's reference and is ingested; a fetched commit that doesn't is refused.
  8. Blob GETs: an unreferenced blob is a 404; a worker is refused here; `pin` fetches a run's referenced blobs.
  9. The tailnet authenticator, on WhoIs golden files:
     - a tagged node with a worker grant is a worker, with the grant's pools and tags;
     - a tagged node without a grant is refused;
     - a person's node whose owner is a maintainer is a replica, and one whose owner is a viewer is refused;
     - a declared id that isn't the host name is refused;
     - a second stable key under a bound node id is refused.
  10. An aborted long-poll cancels its HTTP request through `NetClient.fetch`.
  11. Both runtimes.
- **For P2-21** (Wave 2), not this task: the replica's server serves only the owner socket and `factory login` sessions, and 503 `replica_syncing` until `baseline()`.

**P2-02, coordinator and worker processes, effect guarantees** *(re-briefed in P2-00c; brief once P2-01a merges)*.

- **Read first:**
  - ADR-0014 and ADR-0018;
  - the Phase 2 section of `packages/workflow/src/contract.ts`, and `GitProxy.extend` and `freeze` above it;
  - `WORKER_ROUTES`, `UploadReceipt`, `LeaseBlobs` and `SyncRoutes` in the sync contract;
  - `scheduler.ts`, `engine.ts`, `decide.ts`, `state.ts` and `domain.ts` in `packages/workflow/src`;
  - P2-01a's merged core API (attempts, `redeliverAfterMs`, `handleWorker`'s request digest);
  - `packages/effectors/src/*`;
  - `packages/net/src/data-plane.ts` (P2-06's grants) and `packages/broker/src/{lease,runs}.ts` (P2-07's lease deadline);
  - `packages/agent-stage/src/executor.ts`, for what an attempt needs: `GitProxy` (`pushes`, `pushChange`'s `continued` path), `BlobStore`, secret bindings;
  - `packages/cli/src/up-agents.ts`, read-only.
- **The single-writer world.** One coordinator per team. No promotion hold, no `stale_epoch`, no candidate lists: a worker follows the one coordinator it was given. The generation is 1; a restart keeps fences valid.
- **Implements:**
  - `WorkerService` on the coordinator, and the worker runner;
  - the one-process path through the same interface;
  - `WORKER_ROUTES` (with `pushes`) and a `WorkerService` client over `PeerTransport`;
  - `BlobReferences` for the run domain;
  - **claims** (problem 6): replies kept in memory by authenticated worker and `claimId` until the first renewal; the live-fence check before any credential is returned; `remainingMs`; the worker's first deadline from the first send of its claim id; after a restart, a retried claim releases its lease and answers `stale_fence` (`released`);
  - **access** (problem 2): the data-plane grant for a remote worker, renewed with the lease and revoked with it; the git session extended on every renewal (`GitProxy.extend`, to the lease's expiry plus one TTL); the broker lease renewed (`renewLease`); all within the hard cap; the startup sweep before the data plane opens;
  - **reports** (problem 7): `WorkerService.pushes` for the worker's executor, through a `GitProxy` adapter on the worker; freeze, snapshot, then check; `AcceptedHead` with provenance, written with an accepted report or a live lease's close; the resumed-head rule; receipts compared by the digest of `{ worker, fence, report }`, passed to `handleWorker`;
  - **effects** (problem 5): each effector's `guarantee`, with `open_pull_request` as `lookup` and `findByHead` searching closed pull requests for it; the `effect_started` key `effect-start:<row key>:<attempt>`; `effect.started` from `requested` or `started`; `redeliverAfterMs: EffectAmbiguityMs` on lookup rows; `outcome_unknown` blocking a current effect's run (`blocked.effect`) or raising an Inbox item otherwise; `retry` with `effect` re-requesting it under the same key.
- **Acceptance tests:**
  1. Two workers over a loopback transport that serializes to JSON: one gets the attempt, the other `null`. A claim retried with its `claimId` by the same worker gets the same assignment with less `remainingMs`; the same id from another worker gets nothing of it; a retry after the lease ended is `stale_fence`; a retry after a coordinator restart releases the lease, and the attempt runs once elsewhere.
  2. Abort a worker without a release: after the TTL (fake clock) the other worker re-runs the attempt, and there is exactly one `agent_outcome`. With the coordinator stopped, the first lease's data-plane grant and git session stop working at its expiry on the fakes' own clocks.
  3. A stale report after a reclaim is refused, and `lease.conflict_detected` names both leases, once.
  4. A report whose reply is lost, retried after the lease ended with the same bytes, gets `duplicate: true`, even though the command the coordinator built from it differs; a different report is refused.
  5. Refused reports:
     - one naming a blob without an upload receipt under this lease (`blob_missing`);
     - one whose `git/change` differs from the coordinator's own tuple in any field: head, base ref, base SHA, ref or repo (`invalid_report`).
  6. Pushes: a push after the freeze is refused and recorded, and doesn't change the expected head; a resumed attempt with no new push is accepted against the run's `AcceptedHead`; a push by an expired lease's session never becomes an accepted head; `pushes` refuses another worker's fence.
  7. A grant whose token mint or data-plane grant fails revokes the session and releases the lease.
  8. The worker's deadline: a delayed first claim, a retried claim, failing renewals, a simulated sleep, a wall clock set back, and renewal replies out of order.
  9. Hello refusals: an identity without the pool's grant. Pool tags come from the grant, never from hello.
  10. Effects:
      - a fake GitHub that commits a comment 30 s after a restart gets one comment when the redelivery waits `EffectAmbiguityMs` from the restart, and the test names the duplicate a later commit can still cause;
      - a pull request opened, closed, then redelivered after a lost reply: the lookup finds the closed one, and no second opens;
      - three failed lookups block the run with `outcome_unknown`, and `retry` with the effect re-requests it under the same key; both survive a restart;
      - a merge redelivered after a restart merges once;
      - an effector declared `lookup` with `requiresApproval` is refused at startup.
- **Lands with this brief** (the lead, in the contracts): `outcome_unknown` in `BlockedReason`, `effect` in `BlockedDetail`, and the web app's entry for it (see "Contract changes for running builders").

**P2-06b, git sessions: `extend` and `freeze`** *(new in P2-00c; ready now)*.

- **Read first:** ADR-0014 ("Heartbeats", "What a worker may tell the coordinator", "When the coordinator restarts") and ADR-0018 ("Leases and their access"); `GitProxy` in `packages/workflow/src/contract.ts`; `go/factory-net/internal/gitproxy/session.go` and the session routes in `internal/api`; `packages/net/src/git-proxy.ts`.
- **Implements** the two management-socket routes in its row, and `GitProxy.extend` and `GitProxy.freeze` in the TS client. A session keeps the cap it was opened with; `extend` never passes it. A frozen session serves fetches and `pushes` and refuses every push, recording each with reason `frozen`.
- **Acceptance tests:** its row. No other route changes; the data plane and its grants (P2-06) are untouched.

**P2-03 to P2-12 are merged.** Their briefs below are as they were sent, for the record.

**P2-03, directory: users, roles and identity.**

- **Read first:**
  - ADR-0015;
  - `schemas/v1beta1/user.schema.json` and `examples/directory/directory.json`;
  - the Phase 2 section of `api.ts`;
  - `DirectoryView` and `resolverInputs.roles` in the workflow contract;
  - `packages/approvals/src/{resolve,principal,policies,quorum}.ts`;
  - how an event type is defined in `events.schema.json`, and the Timeline in `apps/web/src/data/contract-map.ts`.
- **Implements:**
  - the directory's events (ADR-0015's table), with examples and Timeline sentences;
  - the directory domain and its refusals, with every binding kept in the projection. The domain's streams are `directory`, and its projection is global (not `perStream`), so `composeDomains` (P2-01a) lets the run decider read it in the same transaction;
  - `directoryView(snapshot)` and `soloDirectory(owner)`;
  - the permission table, exported as data for the server and the web app;
  - approvals built with a `DirectoryView`, comparing with `samePerson`.
- **Acceptance tests:**
  1. ADR-0015 condition 2's property test.
  2. A test generated from ADR-0015's table.
  3. Every `DirectoryRefusal`.
  4. Solo mode behaves as Phase 1: the approvals suite is unchanged, and a Phase 1 policy that names `role:approver` takes the same fallback as before.
  5. `role:approver` expands with implications in team mode and skips deactivated users.
  6. An identity recorded unbound, then bound, then moved to another user, excludes both users.
  7. A GitHub identity with a different numeric id under a bound login resolves to the identity principal, with no roles.

**P2-04, intake adapters for push sources.**

- **Read first:**
  - ADR-0016, `packages/intake/src/contract.ts` and its test;
  - `packages/intake/src/{sources,work,issues}.ts`;
  - `Admission` in `common.schema.json`;
  - `DirectoryView`.
- **Implements** the four adapters and the shared matcher.
- **Acceptance tests:**
  1. Per adapter:
     - a valid signature passes, and a flipped byte, a missing header, a signed time outside the window, or an event over its maximum age fails;
     - a rotated second secret passes;
     - comparisons use `timingSafeEqual`.
  2. A delivery verified for one source never matches another source's workflow, and its bytes posted to another source's route fail verification.
  3. An unsigned header that contradicts the signed body is `inconsistent` (Sentry's resource).
  4. Golden observations, and the same delivery id for a redelivery to the same source.
  5. Matcher configuration: an unknown filter key is a configuration error; a `connection` delivery for a webhook source is refused.
  6. Requesters:
     - a bound Linear user resolves to `user:<id>`, and an unbound one is rejected (`requester_not_admitted`);
     - alerts resolve to `system:<provider>`.
  7. A redelivery after a crash between `recordIntake` and `submitWorkItem` submits the work item once.

**P2-05, webhook relay.**

- **Read first:** ADR-0017, ADR-0016, `InboundDelivery`, and `packages/store`'s injected SQLite driver pattern (ADR-0007).
- **Implements** ADR-0017 as `packages/relay`. No HPKE.
- **Acceptance tests:**
  1. A pull or ack with a bad signature, a timestamp outside the window, or a reused nonce is refused.
  2. An ack whose `through` was changed after signing is refused.
  3. Ack deletes; retention counts `dropped`; the 1 MiB cap holds.
  4. End to end: a fake provider's delivery comes out of the client byte for byte, headers included, addressed to its endpoint's source.
  5. The client acks only through the last delivery its handler reported as committed, never past a gap.

**P2-06, factory-net: system Tailscale, hosted enrollment, the relay and the data plane.**

- **Read first:**
  - ADR-0005 (layers, findings, the hosted-control-plane table) and ADR-0014's relay section;
  - `DATA_PLANE` and its test in `packages/sync`;
  - `go/factory-net/internal/{api,node,gitproxy}` (gitproxy read-only);
  - `packages/net/src/{types,socket-api}.ts`.
- **Implements:**
  - detection of a running `tailscaled` and the second backend;
  - enrollment with an OAuth client secret, read from the environment or stdin, never from arguments;
  - `factory-net relay` on the worker host;
  - the coordinator's data-plane listener on its own tailnet port, answering only worker nodes;
  - their TS control types.
- **Acceptance tests:**
  1. Go tests with `testcontrol`.
  2. A fake LocalAPI socket for detection.
  3. The relay passes a streamed response chunk by chunk, not buffered.
  4. The relay and the data plane serve exactly the `DATA_PLANE` paths (a golden table, shared with the TS test); `/git/sessions…` and every other path is a 404 at both.
  5. The relay binds only loopback and the Docker bridge; the data plane refuses a node without a worker grant.

**P2-07, broker: durable vault, run registry, keys, lease-scoped tokens.**

- **Read first:**
  - ADR-0006 (conditions 3–5; questions 3 and 5);
  - `packages/broker/src/*`;
  - how `spikes/gateway` uses the broker;
  - ADR-0014 and ADR-0018 on lease-scoped access (`LeaseId`).
- **Implements** the four items in its row.
- **Acceptance tests:**
  1. A restart keeps runs and grants.
  2. A token minted before a rotation verifies until the overlap ends.
  3. The admin key can't mint run tokens.
  4. A revoked lease stops exchange at once, and a token past its cap is refused.
  5. The vault file is unreadable without the key.

**P2-08, budgets per workflow and group.**

- **Read first:**
  - `BudgetPolicy.admit`, `SpendDelta` and `BudgetReservation` in the workflow contract, and its test;
  - `Budgets.workflows` in `factory.schema.json` and `GroupBudgets` in `user.schema.json`;
  - `packages/budgets/src/policy.ts`.
- **Implements** `admit` and the spend helpers: deltas from usage events and ledger entries, each counted once by id.
- **Acceptance tests:** its row.

**P2-09 to P2-12** started from `phase-2/p2-00`. Their briefs are as they were sent; neither review touched them.

**P2-09, MCP gateway config, lint and supervisor.**

- **Read first:**
  - ADR-0006: conditions 1–2, and the defaults that had to change;
  - `spikes/gateway` (its config and `run.sh`);
  - `McpGrant` in `task-profile.schema.json`;
  - the broker's run-token claims.
- **Implements** the generator, the lint and the supervisor.
- **Acceptance tests:**
  1. The generator reproduces the spike's config from its grants.
  2. Each lint rule fails when its control is removed.
  3. The supervisor restarts a crashed container and refuses an image without a digest.

**P2-10, default-deny egress with allowlists.**

- **Read first:**
  - ADR-0011, ADR-0012, and ADR-0005's egress design note;
  - `go/factory-net/internal/gateway` and `cmd/egress-image`;
  - `packages/sandbox/src/{gateway,docker}.ts`;
  - the runner schema's egress fields.
- **Implements** its row.
- **Acceptance tests:**
  1. An allowed host passes and others are refused.
  2. A name that resolves to a private address is refused.
  3. CONNECT to an IP literal is allowed only inside a listed CIDR.
  4. The run token is never visible inside the container.

**P2-11, findings report.**

- **Read first:**
  - §5.12 (the "Mine" step and the signal table);
  - `packages/ledger/src/{insights,reduce,entries}.ts` and `ledger-entry.schema.json`;
  - `examples/ledger/ledger.jsonl`.
- **Implements** `mineFindings`, the renderers and the command.
- **Acceptance tests:**
  1. Golden Markdown and JSON.
  2. Each finding lists the runs behind it.
  3. The threshold (the same fingerprint five times in seven days) trips exactly at its boundary.
  4. An empty ledger gives a one-line report.

**P2-12, OpenCode and Pi harnesses.**

- **Read first:**
  - ADR-0001 and ADR-0002;
  - `packages/harness/src/{mappers/*,capabilities,protocols,exec-driver,isolation}.ts` and the testkit;
  - `packages/agent-stage/src/harnesses.ts`.
- **Implements** its row.
- **Acceptance tests:**
  1. The conformance testkit passes for both harnesses on synthetic fixtures.
  2. The agent stage resolves `opencode` and `pi`.
  3. The live checks are listed for the owner.

### Wave 2-0 (lead)

- **Merge and wire.** Merge Wave 1 onto the revised base, and run both suites. Compose the run and directory domains in one engine (`composeDomains`). Wire the replicator and the `WORKER_ROUTES` behind flags.
- **Contracts for Wave 2:**
  - `node.joined` and `node.retired` events, for device-key nodes;
  - a `ConnectionPreflight` interface for P2-24, over the broker's existing `preflight(actor, resources)` and `requiredConnections` (`packages/broker/src/{broker,admin}.ts`);
  - `Notifier` and `NotificationRoute` for P2-25;
  - the context-record event types for P2-28, with their Timeline sentences (P2-22 owns `apps/web` in Wave 2, so the lead adds them).
- **Housekeeping:** move `TEAM_API_ROUTES` into `API_ROUTES` once P2-21 and P2-22 both use them. Point `AGENTS.md` at this board, with Docker names `sf-p2-<task>-*`.

### Wave 2: 2a assembled, 2b and 2c building blocks

| ID | Task | Lane | Model | Deliverable |
| --- | --- | --- | --- | --- |
| P2-F28 | The dispatcher's P2-20 blockers | `packages/workflow/src/{dispatch,dispatch-records,dispatch-request,worker,worker-deadline,worker-outbox,coordinator,scheduler}.ts` and their tests | Opus 5.5 | Blockers 1, 3, 7 and 8, and the caller's half of 4 (a rejected `close` stays pending) and 5 (session ids `gs:<leaseId>`, closed by id after a restart); lease renewal never past the hard cap; the 256-record push-evidence limit |
| P2-F29 | The access adapters' P2-20 blockers | `packages/broker/src/runs.ts`, `packages/net/src/git-proxy.ts`, `go/factory-net/internal/{gitproxy,api}` and the data plane, and their tests | GPT-6.2 Sol | Blocker 2 (terminal status from the stored lease), 4 (`close` rejects on a transport error), 5 (caller-chosen session ids, idempotent open, closed ids kept until the cap) and 6 (revoked data-plane ids kept until their cap); the broker's `no_token` for a fresh lease; data-plane grants capped (P2-R1b L4); `Freeze` honours the request context (L5) |
| P2-20 | 2a assembly | `packages/cli` (`up*`, `worker*`, `replica*`, `coordinator*`), `packages/model-proxy`, `packages/agent-stage/src/harnesses.ts` (resume support, P2-R1b L15) | Opus 5.5 | `factory up --serve-workers` with ADR-0018's startup order, `factory worker --coordinator <addr>`, `factory replica --coordinator <addr> [--rebuild]`; `composeDomains` (run and directory) in one engine; the replicator and `WORKER_ROUTES` behind flags, with `reauthenticateWith`; `PromotedStore` reported at startup; model-proxy tokens per lease, checked against the live lease table on every request; the ADR-0014 and ADR-0018 cross-process tests on recorded data, a coordinator restart with an effect in flight among them |
| P2-20b | Team and login commands | `packages/cli/src/{team,login}*` | Sonnet 5.5 | `factory team init/add/role/bind/group` over `TEAM_API_ROUTES.users` and `factory login` over `loginCode`, both on the owner socket (ADR-0015's command table); clear errors for solo mode, a stopped `factory up` and refusals |
| P2-21 | Server: identity, roles, replica mode | `packages/server` | GPT-6.2 Astra | The owner socket and `factory login` sessions; the tailnet listener as a Unix socket behind `expose`, and `Factory-Net-Remote-Addr` ignored on loopback; WhoIs → directory user, with the tailnet user id; `authenticatedBy` on every action and decision; a Host allowlist for tailnet names; every route checked against the permission table (`AccessError`); the event disclosure table on every event route and SSE, per event as sent; `me` with roles; `users` (`full` and `public`) and `nodes`; `loginCode` and `login` (Wave 2-0); the second local engine in `core-source.ts` with the workflow engine's core identity; `owner_socket` on a replica (P2-R1b L16); replica mode for its owner only, on the owner socket and `factory login` sessions (read-only, `ReplicaBlobs`, `HealthResponse.node`, 503 `replica_syncing` until the baseline) |
| P2-22 | Web app: team, nodes, replica | `apps/web` | Sonnet 5.5 | The Team screen (users, roles, identities for those who may see them, groups), the node list, the replica banner (stale, and "still copying history" while `baseline` is `copying`), the `outcome_unknown` Inbox item and its retry, buttons by role (`MeResponse.can`), solo mode unchanged |
| P2-23 | HTTPS transport with device keys; joining a node | `packages/sync/src/{https,device}*`, `packages/cli/src/node*`, `packages/directory/src/nodes*` (new) with the least registration in `domain.ts` and `view.ts`, and the `node.joined` and `node.retired` events (schema, generated types, example, `CHANGELOG.md`, their sentences in `apps/web/src/data/contract-map.ts`) | GPT-6.2 Astra | §5.9's baseline without a tailnet: Ed25519 device keys, signed requests with a replay window, join tokens, `factory node join`, `forget` and `retire` |
| P2-24 | Preflight, `needs_connection`, the decider's directory checks (engine lane 2) | `packages/workflow/src/{decide,domain,engine,state}.ts` and new `preflight*.ts` (not `contract.ts`, not `dispatch*` or `worker*`) | Fable 5.2 | A preflight at attempt start over `ConnectionPreflight`; `blocked: needs_connection` with the connection named; resume when connected; the Inbox item. The decider's `isSteerer`, `requireOverride` and escalation through `DirectoryView`, read in the command's transaction, and `canActAs` on every action's `via.authenticatedBy`; lookup effects back off at least `EffectAmbiguityMs` after a transport failure (timeouts and 5xx) |
| P2-25 | Notifications and outbound webhooks | `packages/notify` (new), including its `contract.ts` (`Notifier`, `NotificationRoute`; the lead reviews it) | GPT-6.2 Sol | Who to notify for each Inbox item; web push (VAPID, RFC 8291 encryption); outbound webhooks for every state change, signed, retried, with an idempotency key, declared `at_least_once` |
| P2-26 | Slack app | `packages/slack` (new) | Sonnet 5.5 (Astra reviews) | A Socket Mode client (ack within 3 s, after intake records; reconnects) that builds `VerifiedDelivery` with `auth: "connection"`; Block Kit approval cards for low tier (high tier links to the web); interactions resolved through `DirectoryView` and sent to `Coordinator.act(…, via: slack)`; slash commands as observations; `/factory link` |
| P2-27 | Linear app (`actor=app`) | `packages/linear` (new), its effector | GPT-6.2 Sol | Agent-session handling, comments and activity back, an effector that finds earlier comments (`lookup`), a polling fallback |
| P2-28 | Team context service v1 | `packages/context` (new), and the context-record events (schema, generated types, example, `CHANGELOG.md`, their sentences in `apps/web/src/data/contract-map.ts`) | Fable 5.2 | Records (Decision, Spec, Convention, Runbook, Note, RunSummary), relations, scopes, revision digests, point-in-time reads, bounded search, the pack assembler, path reservations as leases with heartbeats |
| P2-29 | Connections: CIMD and PKCE onboarding | `packages/broker/src/oauth*`, `packages/cli/src/connect*` | GPT-6.2 Astra | The client-metadata document, loopback redirects, device flow, a DCR fallback, `factory connect <server>`; tested against a fake authorization server |

**Lanes shared in Wave 2 (lead).**
- **`packages/workflow`:** P2-F28 owns the dispatcher and the worker files; P2-24 owns the decider, the engine and the domain. Neither edits the other's files; ask the lead.
- **`schemas/v1beta1/events.schema.json`:** two tasks add events this wave, P2-23 (nodes) and P2-28 (context records). Both changes are additive; the lead merges them and regenerates the types.
- **The CLI's shared files** (`args.ts`, `main.ts`, `bin.ts`, `index.ts`): P2-20, P2-20b, P2-23 and P2-29 each add only their own commands' cases. The lead resolves the merges.
- **Wave 2-0 contracts (lead, `phase-2/wave-2`):** `GitSessionRequest.id` and `GitProxy.close` rejecting on a transport error (blockers 4 and 5); `ConnectionPreflight`, `RequiredConnection` and `MissingConnection` (P2-24); `TEAM_API_ROUTES.loginCode`, `login` and `LoginCodeResponse` (P2-20b, P2-21). `Notifier` and `NotificationRoute` are P2-25's, and the node and context events P2-23's and P2-28's, under the lead's review.

**2a checkpoint (lead, needs the owner):** the five checks in the milestones table, over the owner's tailnet.

**How to run the 2a checkpoint.** `factory up` and `factory worker` don't start factory-net; the operator starts `factory-net node` (and, on a worker, `factory-net relay`) first. `<sock>` is that machine's factory-net API socket (`<factory-net state dir>/factory-net.sock` by default), and `<pool>` a pool the workflows name. Run `factory <command> --help` for every flag.
- **Coordinator** (the always-on machine, here `mini`):
  - `factory team init --id <your.id> --github <login>:<id>` once, while `factory up` runs in solo mode; the id is GitHub's numeric one (`gh api user --jq .id`); then `factory team add` for the others;
  - `factory up --agents --serve-workers --tailnet-socket <sock> --web-port <n> --repo <owner>/<name>`, which serves workers and replicas on the tailnet (sync port 7350, data plane 7351) and the web app on `<n>`;
  - `factory login` on the same host, for a browser session there (check 5).
- **Worker** (a laptop with Docker):
  - `factory-net relay --socket <sock> --coordinator http://mini:7351 --port <relay port>`;
  - `factory worker --coordinator mini --pool <pool> --tailnet-socket <sock> --relay http://127.0.0.1:<relay port>`.
- **Replica** (a maintainer's laptop): `factory replica --coordinator mini --tailnet-socket <sock> --owner <directory user id>`, then browse it through its owner socket or `factory login --state-dir <its state dir>` (check 4).
- **On one machine, with no tailnet:** `factory worker --coordinator unix:<state dir>/sync.sock --pool <pool>` and `factory replica --coordinator unix:<state dir>/sync.sock`.
- **Before check 1:** rebuild the egress gateway image, which P2-F36 changed.

### Wave 3: 2b and 2c assembled; `fanout`

| ID | Task | Lane | Model | Deliverable |
| --- | --- | --- | --- | --- |
| P2-30 | MCP in `factory up` | `packages/cli/src/up-mcp*`, `packages/agent-stage/src/{harnesses,sandbox-spec,secrets}.ts` | GPT-6.2 Sol | The broker, the supervised gateway, egress allowlists and preflight wired; run JWTs per lease, with the broker lease renewed with the lease; the gateway caching no exchanged credential past the broker's lease deadline (ADR-0018, not verified); the harness's MCP config pointing at the gateway |
| P2-31 | People across channels | `packages/cli/src/up-people*`, `packages/approvals/src/github-review.ts` | GPT-6.2 Astra | Slack cards and the link flow in `factory up`; the review bridge through the directory; notifications wired; a separation-of-duties test across web, GitHub review and Slack, with a rebound identity |
| P2-32 | Factory MCP | `packages/factory-mcp` (new) | GPT-6.2 Astra | About nine tools (§5.8), session tokens hashed and expiring, a child never wider than its parent, leased claims, `submit` into the gates |
| P2-32b | `Dispatcher.claimRun` and the blackboard for workers (added during the wave) | `packages/workflow/src/dispatch.ts`, `packages/sync` (additive `WORKER_ROUTES` and types), `packages/factory-mcp` | Opus 5.5 | `claimRun(runId, worker, claim, signal)`: candidates limited to one run before any reservation or grant, with `claim`'s admission, retry and replay, and a claim id bound to its worker and run; `WORKER_ROUTES.blackboardRead` and `blackboardAppend`; Factory MCP's blackboard tools |
| P2-33 | Web app: connections, notifications, context | `apps/web` | Sonnet 5.5 | The Connect flow, the `needs_connection` Inbox item, notification settings with web push (a service worker), context records |
| P2-34 | Push intake wired | `packages/cli/src/up-intake*`, `packages/server/src/hooks*` | GPT-6.2 Sol | The webhook listener (`/hooks/v1/:source`), the relay client (acks after intake commits), Socket Mode, source secrets; every source end to end on recorded deliveries |
| P2-35 | Red team, Phase 2 | `packages/redteam` | Fable 5.2 | Injection tests for credentials in the sandbox and on the worker host, through MCP too; a Slack self-approval attempt; a forged `Factory-Net-Remote-Addr` on loopback; relay replay of a delivery, a pull and an ack; a delivery replayed to another source; a stale worker pushing after reclaim and after the freeze; a claim retried by another worker; a local process reading a replica over loopback without the owner socket; a viewer's open SSE stream receiving `user.identity_bound`; a moved Slack identity acting on its old owner's run |
| P2-36 | ARR per task | `packages/resources` (new), `packages/agent-stage/src/skills.ts` | Sonnet 5.5 | `ResourceResolver` over the git catalog, the mirror and an optional ARR; the profile catalog and a classifier (a CEL `match`); fail-closed lock checks; text-skill search within policy |
| P2-37 | `fanout`, `integrate`, selection (engine lane 3) | `packages/workflow` (not `contract.ts`), `packages/ledger` (per-branch entries) | Opus 5.5 | Independent, blackboard and partitioned fanout; a sandbox and branch per branch; `integrate` with the gates re-run on the merge; `best_by`, judge and person selection; the `fanout.*` events |
| P2-37b | A git `BranchIntegrator` (added during the wave) | `packages/verify` | GPT-6.2 Sol | `createGitBranchIntegrator`: `merge-tree` in a bare scratch repository, fetching and pushing through the lease's Git proxy to `refs/heads/factory/<run>/<fanout id>`; hardened git; a conflict reported with its paths |
| P2-38 | Context, connections and push served | `packages/server` (new routes only), `packages/cli/src/up-context*`, `packages/cli/src/replica.ts` (the context domain), `packages/broker/src/oauth-handler.ts` and `packages/cli/src/connect.ts` (the route prefix) | Opus 5.5 | The context domain composed into `factory up`'s engine and the replica's; `TEAM_API_ROUTES.context` and `contextRecord` over P2-28's service, writes checked by `accessFor` and `canActAs`; `connections` and `connect` (P2-29's handler at `/api/v0`); `pushKey`, `pushSubscriptions` and `pushSubscription` over P2-25's store |
| P2-39 | The Wave 3 assembly (added during the wave) | `packages/cli/src/up*` with `up-agents.ts`, the new `up-integrations.ts` and `up-secrets.ts`; in `packages/server/src/app.ts`, the `link` and `mcp` mounts; `spec.integrations` in the schema (both reviewed by the lead) | Opus 5.5 | All five `wire…` calls from `up-agents.ts` (context, MCP, people, intake, Factory MCP), with the real `claimRun`; `spec.integrations` and the source settings; a credential store (the macOS Keychain, or 0600 files); one cross-process test with Slack, a webhook source and an MCP upstream faked |

**Wave 3-0 (lead, `phase-2/wave-3`).** Contracts in `packages/contracts/src/api.ts`: `TEAM_API_ROUTES.connect`, `connections`, `pushKey`, `pushSubscriptions`, `pushSubscription`, `context` and `contextRecord`, with `ConnectEvent`, `ConnectionsResponse`, `PushKeyResponse`, `PushSubscriptionRequest`, `PushRegistrationResponse` and the `Context*` request and response types. P2-38 is added: no Wave 3 task served them.

**Lanes and hand-offs in Wave 3 (lead).**
- **Wiring:** each task that wires into `factory up` exports one `wire…` function from its own `packages/cli/src/up-<task>.ts`; the lead calls them from `up-agents.ts` at integration. Nobody else edits `up-agents.ts`.
- **Slack:** P2-31 wires the whole Slack app (one Socket Mode connection carries intake and interactions). P2-34 wires the webhook sources, the relay and Linear.
- **Push:** P2-31 makes the VAPID signer and the subscription store in `up-people.ts`; P2-38's server routes take them as an option.
- **Outbound calls:** P2-30 builds the transport that checks DNS results before dialling (in `packages/net/src/outbound*`); P2-31's notifications and the broker's OAuth use it.
- **P2-35** starts on the attacks the Wave 2 code can answer; the attacks that need Wave 3's wiring (MCP, Slack in `factory up`) follow its merge.

**Carried from Wave 2** (from its integration notes): to P2-30, the preflight wiring (`preflight`, `engine.connectionsChanged()`) and ADR-0006's teardown cascade; to P2-31, Slack's `outcomes` lookup, link codes kept across restarts with a limit on failed redeems, and the review bridge's `via.authenticatedBy`; to P2-34, the injected Linear adapters, the poll cursor, the effectors registered, stale and unverifiable deliveries recorded (P2-R1b L9), and `PushAdapter` exported; to P2-38, the context domain in the replica's engine too. Moving `TEAM_API_ROUTES` into `API_ROUTES` waits for Wave 5.

**2b and 2c checkpoints (lead, needs the owner):** the live runs listed under "Needs the owner".

### Wave 4: 2d finished

**Wave 4-0 (P2-00d, branch `phase-2/p2-00d`).** The design and the contracts every Wave 4 task builds on. Every change is additive to v1beta1 and to the existing contracts.

- **ADRs:**
  - [ADR-0019](../decisions/0019-team-policy-budgets.md), team policy floors and group budgets: a versioned `TeamPolicy` on the coordinator (`team_policy.set`, stream `team_policy`), pinned by each run; floors raised or refused at compile, and reported by `factory validate --team-policy <file|->`; no policy in solo mode; admission reserving each run's capped estimate in its start transaction, released at its final status, with a scoped over-budget retry; profile selection within the eligible set at each agent stage; what the coordinator builds for an attempt (its resolved profile, its context) travels on the request.
  - [ADR-0020](../decisions/0020-previews-and-joining.md), previews and joining a session: a runner-declared preview port, served for the attempt's lease by a preview gate on the worker, each viewer authorised by the coordinator; the live harness events of a running attempt; live guidance as a new turn on the same session, delivered on lease renewals. Take control is Phase 3, with the reasons.
- **Schemas** (`schemas/v1beta1/CHANGELOG.md`, "Wave 4-0"):
  - `team-policy.schema.json`, a new `validate` kind;
  - `SpendScope` and `BudgetBlock` (`user.schema.json`);
  - nine events: `team_policy.set`, `budget.reserved`, `budget.released`, `preview.opened`, `preview.closed`, `session.guidance_sent`, `session.guidance_delivered`, `spawn.planned`, `findings.reported`, with their Timeline sentences and examples (`examples/events/policy-budgets-sessions.yaml`);
  - optional `run.created.teamPolicy` and `riskFloor`, `stage.started.profileBy`, `blocked.budget`, `RunSummary.previews`, `RunnerSpec.preview`, `SpawnStage.from` and `max_children`, `SpawnTaskList` (the `factory/tasks` artifact), `WorkflowSpec.profiles`, `LedgerEntry.groups`;
  - `FindingsReportInboxItem`, standalone: the findings report names no run, and adding it to the `InboxItem` union broke every reader of `item.run` (30 places in five packages), so it has its own route;
  - six invalid fixtures, a team policy example (`examples/team-policy/team-policy.json`) and its test.
- **`packages/workflow/src/contract.ts`:**
  - `AgentStageRequest.resources` (`ResolvedProfileRef`, `ProfileArchive`, the `ProfileResolution` port) and `AgentStageRequest.context` (`AttemptContext`, P2-42's shapes; see below);
  - `AgentStageHooks.session` (`LiveSession`, `LiveGuidance`, `GuidanceDelivery`) and `LeaseRenewal.guidance`;
  - optional `WorkerService` methods `previewOpened`, `previewClosed`, `previewViewer`, `sessionEvents`, `guidanceDelivered`, with `PreviewOpenedReport`, `PreviewViewerRequest` and `PreviewViewer`;
  - the `team` `BudgetScope`, `BudgetAdmissionInput.team` and `overridden`, `TeamPolicyView`, `BudgetBook`;
  - `PathReservations` (with `PathReservationConflict` and `PathReservationRefusal`), `SpawnOrigin`, `SpawnLimits` and `WorkItemRequest.spawn`.
- **`packages/contracts/src/api.ts`:** `guide`'s optional `live`, `retry`'s optional `overBudget`; `TEAM_API_ROUTES.teamPolicy`, `budgets`, `runPreviews`, `runSession` and `findingsReports`, with `TeamPolicyResponse`, `TeamPolicyPut`, `TeamPolicyRefusal`, `BudgetWindowView`, `BudgetsResponse`, `RunPreviewsResponse`, `SessionEvent` and `FindingsReportsResponse`; the ledger's `group` query parameter; findings blobs served by `GET blobs/:hash`. The web app's `TEAM_ROUTES` copy follows.
- **`packages/sync/src/contract.ts`:** `WORKER_ROUTES.previewOpened`, `previewClosed`, `previewViewer`, `sessionEvents`, `guidanceDelivered`.
- **Context on the request** (the lead's decision during Wave 4-0, for P2-42): a remote worker has no context service, so the coordinator builds an attempt's context pack and intent briefing when it builds the request, and the executor renders only `request.context`. The pack is untrusted data the prompt fences; the briefing carries only paths, holder ids and titles the reader may see (ADR-0019 §8).

| ID | Task | Lane | Model | Deliverable |
| --- | --- | --- | --- | --- |
| P2-40a | Floors, admission, profile selection (engine lane 4a) | `packages/workflow/src/{compile,overlay,decide,state,domain,engine,coordinator}.ts` and new `budget-book*.ts`, `floors*.ts` (not `contract.ts`, not `dispatch*`, not `worker*`); `packages/budgets` (the `team` scope, `overridden`); `packages/cli/src/checks/*` and the `--team-policy` flag of `validate` | Opus 5.5 | ADR-0019 §3–§7: compile under `TeamPolicyView` with the pin in `RunConfig`; every floor raised or refused as §4's table says, with `RunConfig.floors` for `factory explain`; `allow` checked statically and at stage start (`policy_denied`); `never_auto` at auto-approval; the `stale_policy` check in the start transaction and the coordinator's recompile; the estimate on `submit`; the `BudgetBook` projection; admission in the start transaction (`budget.reserved`, or `budget_exceeded` with `blocked.budget`); `budget.released` at every final status; re-admission on retry and at the window's end; `retry` with `overBudget`, by the scope's owner; `classify` over the eligible set (`WorkflowSpec.profiles` too) and `stage.started.profileBy`; `factory validate --team-policy` reporting every raise and refusal |
| P2-40b | `spawn`, path reservations, the engine's half of sessions and previews (engine lane 4b, after P2-40a merges) | `packages/workflow/src/{compile,decide,state,domain,engine,dispatch,dispatch-records}.ts`, `packages/agent-stage/src/outputs.ts` (the `factory/tasks` output) | Fable 5.2 | Spawn: compile accepts it (and refuses spawn cycles across workflows), the task list checked whole (schema, unknown or cyclic `dependsOn`, `max_children`, `SpawnLimits.maxDepth`), `spawn.planned`, children through `WorkItemRequest.spawn` with the parent's requester, initiator and `riskFloor`, `waiting_on_dependency` until each dependency's `change.resolved` is `merged`. Path reservations: a partition's paths through `PathReservations` at attempt start, held with the lease, `blocked: conflict` with `paths` and `conflictsWith`, retried at the other reservation's expiry. Sessions: `guide` with `live` → `session.guidance_sent`; `LeaseRenewal.guidance`; `guidanceDelivered` → `session.guidance_delivered`, and `not_delivered` at lease end. Previews: `previewOpened`, `previewClosed`, `previewViewer` on the coordinator; `preview.closed` in the transaction that ends the lease |
| P2-41 | Previews and joining, the worker's half | `packages/sandbox` (`exposedPorts` for Docker, SSH and local); `packages/workflow/src/worker.ts` and new `worker-preview*.ts`, `worker-session*.ts`; `packages/sync/src/worker-{client,routes}.ts` (the five routes); `packages/agent-stage/src/executor.ts` and new `session.ts`; `go/factory-net/internal/api` only if `expose` needs WebSocket upgrades fixed; `packages/cli/src/up-previews.ts` (`wirePreviews`, `--preview-ports`) | GPT-6.2 Sol | ADR-0020 §1–§5: each provider's host-side endpoint (§2's table); the preview gate (a private socket behind `expose`, WhoIs, `previewViewer` with a 60-second cache, the factory's cookie stripped both ways, `frame-ancestors 'none'`, WebSocket upgrades; loopback in solo mode); `RunnerSpec.preview.command` and `ready_path`; the executor's guidance turns (interrupt, or after the turn) and `LiveSession`; events forwarded in batches; the coordinator's in-memory ring of 1,000 events per lease, exported for the server. ADR-0020's conditions 1–3 |
| P2-42 *(merged)* | Context in agent stages | `packages/agent-stage/src/{prompt,context}.ts`, `packages/cli/src/up-context-prompt.ts` | Gemini 4 Neon | The context pack and the intent briefing in the prompt, fenced, within the profile's budget. Follow-up in P2-46: the prompt renders `request.context`, and the provider is called at the coordinator |
| P2-43 | Web app for 2d | `apps/web` | Sonnet 5.5 | The fanout view (branch events kept out of a run's current artifacts, carried from Wave 3); the Sandbox tab: the live session (`runSession`), `guide` with `live`, previews opened in a new tab; spawned children (`spawn.planned`, `childRunIds`) and `waiting_on_dependency`; the findings report beside the Inbox's run rows (`findingsReports`); budgets (`budgets`) and `blocked.budget` with "Start over budget" for the scope's owner; the team policy, read for everyone and edited by admins (`teamPolicy`, `stale_policy` handled); Insights by group |
| P2-44 | Findings on a schedule; Insights by group | `packages/ledger` (the findings domain, `LedgerEntry.groups` at write time, `insightsByGroup`), `packages/cli/src/up-findings*` | Haiku 5.5 | A weekly `mineFindings` run on the coordinator's timer: the Markdown and JSON as blobs, `findings.reported` (stream `findings`, a report id from its window so a retried schedule records one), the newest as a `FindingsReportInboxItem`; `groups` on each ledger entry when its run finishes (`DirectoryView.owners`); Insights grouped by group; `wireFindings` |
| P2-45 *(merged)* | 2d(1) through `factory up`: fanout and integrate end to end | new tests under `packages/cli/test/` | GPT-6.2 Sol | Best-of-three with `best_by`; a partitioned fanout merged by the real git integrator with the gates re-run; a merge conflict; a coordinator restart before the merge |
| P2-46 | Profiles and resources in `factory up`; context on the request | `packages/workflow/src/dispatch-request.ts` (the request's `resources` and `context`), `packages/agent-stage/src/{skills,resources,prompt,context}.ts` (after P2-42 merges), `packages/cli/src/up-resources*` (`wireResources`) | GPT-6.2 Sol | `ProfileResolution` over P2-36's resolver (the git catalog, the mirror, the deployment's `mcpGateway`), the `ProfileArchive` blob and `AgentStageRequest.resources`; the executor renders the archive's skills (`fromResolved`, `combineSkills`) and the harness's MCP config from the resolved bundle; a `lock_mismatch` ends the attempt before any sandbox; P2-42's provider called when the request is built, and the prompt rendering `request.context` only; a remote worker's prompt identical to the local worker's on the same fixtures |
| P2-47 | The team policy domain, its commands and the Wave 4 routes | `packages/directory/src/policy*` (the domain and `TeamPolicyView`), `packages/server` (new routes only), `packages/cli/src/team-policy*` (`factory team policy show/set`), `packages/cli/src/up-policy.ts` (`wirePolicy`) | GPT-6.2 Astra | `set_team_policy` with `expect`, `stale_policy`, `invalid_policy` (the schema, and a gate kind listed twice), checked with `canActAs(… "team_policy.manage")` in the command's transaction; `team_policy.set` as stored; `TEAM_API_ROUTES.teamPolicy` (404 in solo mode), `budgets` over P2-40a's book, `runPreviews`, `runSession` over P2-41's ring (SSE, live only), `findingsReports`, the ledger's `group` parameter, findings blobs on `GET blobs/:hash`; every route in the permission table |
| P2-48 *(added)* | Wave 4 wiring, part 1 | `packages/cli/src/up-agents.ts` and new `up-wave4*.ts`, `up-args.ts`, `worker-args.ts`, `worker.ts`; the scheduler's preview option; the executor's `loadAttemptResources` call | Opus 5.5 | Findings on the writing coordinator; `--preview-ports`; profile resources; P2-47's policy domain, routes and `factory team policy`; P2-40a's admission and policy view; one live-session ring |
| P2-49 *(added)* | Wave 4 wiring, part 2, and follow-ups | `up-agents.ts`, `explain.ts`, `packages/sync`'s tailnet names, the `factory/tasks` output, `scripted.ts`, the server projection and budgets route | Opus 5.5 | Path reservations, preview port ranges, tailnet names on worker grants, context paths, the `factory/tasks` JSON output, `blocked.paths` and `blocked.budget`, `childRunIds`, `explain` floors, one `budgetWindows` |
| P2-50 *(added)* | The Wave 4 red team | `packages/redteam` | Opus 5.5 | 54 attacks on previews, guidance, budgets and policy, and spawn |
| P2-R1 | Review of the Claude-written Wave 4 code: P2-40a, P2-40b, P2-43, P2-44 and the Wave 4-0 contracts | — | GPT-6.2 Astra | As Phase 1's reviews |
| P2-R2 | Review of the GPT- and Gemini-written Wave 4 code: P2-41, P2-42, P2-45, P2-46, P2-47 | — | Fable 5.2 | As Phase 1's reviews |
| P2-R3 | Review of the whole of Phase 2: every credential's path across machines; contracts against implementations; the "doesn't promise" list against the UI | — | Gemini 4 Neon | As Phase 1's reviews |

**Order (lead).**
- **Now, in parallel:** P2-40a, P2-41, P2-43, P2-44, P2-46 and P2-47. Each codes against the Wave 4-0 contracts with fakes where its partner isn't merged: P2-41 against a fake coordinator for the five worker routes, P2-43 against the web fake server, P2-47 against fake `BudgetBook` and session-ring sources.
- **After P2-40a merges:** P2-40b (the engine lane is one task at a time in `compile.ts` and `decide.ts`).
- **P2-42** merges before P2-46 starts its prompt files; **P2-45** keeps going.
- **Then** the reviews, and the red team for the preview gate (a forged `Factory-Net-Remote-Addr`, a tagged node, a cookie across ports, a viewer after the lease) and for guidance (an agent-actor or a viewer's guidance, a requester's over-budget retry).

**Lanes shared in Wave 4 (lead).**
- **`packages/workflow`:** P2-40a, then P2-40b, own the decider, compile and the engine; P2-40b also owns `dispatch.ts` and `dispatch-records.ts`. P2-41 owns `worker.ts` and its new `worker-*` files; P2-46 owns `dispatch-request.ts`. None edits another's files.
- **`packages/agent-stage`:** P2-41 owns `executor.ts` (guidance turns, the preview command) and a new `session.ts`; P2-46 owns `skills.ts`, a new `resources.ts`, and, once P2-42 merges, `prompt.ts` and `context.ts`; P2-40b owns `outputs.ts`. Where P2-46 needs a call in `executor.ts` (render the archive's skills), it exports one function and P2-41 or the lead calls it.
- **`packages/sync`:** P2-41 owns `worker-client.ts` and `worker-routes.ts` for the five new routes; the contract is the lead's.
- **`packages/server`:** P2-47 only, new routes only.
- **`events.schema.json` and the Timeline sentences:** done in Wave 4-0; a task that needs another event asks the lead.
- **Wiring:** `wirePreviews` (P2-41), `wireFindings` (P2-44), `wireResources` (P2-46), `wirePolicy` (P2-47), each in its own `up-<task>.ts`; the lead calls them from `up-agents.ts`.

**Contract changes for running builders.**
- **P2-42:** `AgentStageRequest.context` (`AttemptContext`, its own shapes); the provider moves to the coordinator's request builder in P2-46. Its `PromptAttemptContext` stays structurally the same, so nothing it built changes shape.
- **P2-45:** none.

### Wave 5: exit

- **Fixes** from the reviews and the red team.
- **The team quickstart:** a Mac mini coordinator, laptops as workers and replicas, a tailnet, Slack. It includes the restart runbook, and says plainly that a lost coordinator machine stops the team until it is back (Phase 3 adds promotion).
- **Design partners on peers for four weeks** (the owner).

**Who does what (the owner's rule for Wave 5).** OpenAI models (GPT-6.2 Sol and Astra) build every task and every fix round. Claude and Gemini 4 Neon guide and monitor: the lead (Opus 5.5) writes the briefs and contracts, reads each task's plan and steers it, and integrates; Neon reviews the two exit suites' plans before they're far along; Claude Fable 5.2 and Gemini 4 Neon review the finished code.

**Wave 5-0 (lead, on `phase-2/wave-5`).** Two additive contract changes:
- `AttemptBriefing.omitted` (`packages/workflow/src/contract.ts`): how many other holders the briefing left out past its cap (P2-R2 L7's follow-up);
- `TEAM_API_ROUTES.runSession` ends with an `event: end` message, `SESSION_STREAM_END` (`packages/contracts/src/api.ts`), instead of a 204, so a client can tell an ended session from a dropped connection.

| ID | Task | Lane | Model | Deliverable |
| --- | --- | --- | --- | --- |
| P2-51 | CI headroom | `.github/workflows/ci.yml`, `scripts/ci/*`, `packages/sandbox/fixtures/check.sh`, `vitest.config.ts`, the root `package.json`'s test scripts, `docs/ci.md` | GPT-6.2 Sol | Wave 4's CI took 23m45s of the Node job's 25 minutes and 34m35s of the sandbox job's 40. Every job under 60% of its limit, with no test run less often than today on either runner; a check that every test file is in exactly one shard |
| P2-52 | Exit: no credentials in sandboxes or on worker hosts | new `packages/redteam/test/exit-credentials*`, new `*exit-credentials*.test.ts` files beside the code they test, `packages/redteam/README.md` (its own section), new `docs/phase-2/exit-credentials.md` | GPT-6.2 Astra | Every credential Phase 2 holds, against every place it could reach a sandbox, a worker host or a person who shouldn't see it, each cell pointing at the test that proves it doesn't. Tests for every gap; a gap that is a real leak is a failing `finding()` for the lead |
| P2-53 | Exit: recovery without lost or duplicated effects | new `packages/cli/test/exit-recovery*`, new `docs/phase-2/exit-recovery.md` | GPT-6.2 Sol | Each ADR-0018 effect kind, against a coordinator restart and a worker going offline at each point of its call, through real `factory up --serve-workers` and `factory worker` processes over a Unix socket, with counting fakes. A wrong count is a failing `finding()` for the lead |
| P2-54 | The team quickstart and the runbooks | new `docs/team-quickstart.md`, new `docs/runbooks/`, new `packages/cli/test/team-quickstart-doc.test.ts`, one pointer at the end of `docs/quickstart.md` | GPT-6.2 Sol | A Mac mini coordinator, laptops as workers and replicas, a tailnet, Slack; the coordinator restart, a worker offline, an upgrade (drain first), a backup's limits; plainly, that a lost coordinator stops the team. Every command and flag in them checked against the real parsers |
| P2-55 | Fixes: the model proxy and previews | `packages/cli/src/up-model-proxy*.ts`, the model proxy's account ledger, `packages/workflow/src/worker-preview*.ts`, and `worker.ts`'s renewal path only | GPT-6.2 Astra | The deferred `workflowModels` restriction by the run's pinned policy; a run account already in the ledger re-scoped to its run's policy; a cached preview viewer refreshed on each renewal |
| P2-56 | Fixes: core and the engine | `packages/server/src/core-source.ts` (append errors), `packages/cli/src/up-findings.ts` (its key-conflict check), `packages/workflow/src/engine.ts` (`prepare`), the agent-stage `inputs` lookup and its compile check | GPT-6.2 Sol | A structured key-conflict error, matched by code; `engine.prepare` describing every change an open approval binds; agent-stage `inputs` honouring a `<stage>.` qualifier |
| P2-57 | Fixes: sessions, the briefing and the web client | `packages/workflow/src/worker-session.ts`, `packages/agent-stage/src/session.ts`, the briefing in `packages/agent-stage/src/{context,prompt}.ts` and `packages/cli/src/up-context-prompt.ts`, `packages/server/src/policy-routes.ts` (`runSession` only), `apps/web/src/data/http-client.ts` and `apps/web/src/model/session.ts` | GPT-6.2 Astra | An unread subscriber's queue capped like the ring; an interrupt delivered without waiting a turn per queued item; `omitted` in the briefing and the prompt; `event: end` on the server and in the web client |
| P2-58 | Release notes and the design-partner guide | `CHANGELOG.md` (an Unreleased section), new `docs/design-partners.md`, `README.md` (status and links only) | GPT-6.2 Sol | Phase 2 in the CHANGELOG, from the plan's integration notes; a guide for a design partner's four weeks: setup, what to watch, the weekly findings report, how feedback reaches us, what Phase 2 doesn't promise, how to stop |
| P2-G1 | Plan review of P2-52 and P2-53 | — | Gemini 4 Neon | Guidance on their plans, which the lead passes on |
| P2-R5a | Review of P2-51, P2-53, P2-56 | — | Claude Fable 5.2 | As Phase 1's reviews |
| P2-R5b | Review of P2-52, P2-55, P2-57 | — | Gemini 4 Neon | As Phase 1's reviews |
| P2-R5c | The docs against the code: P2-54, P2-58 | — | Claude Sonnet 5.5 | Every command, flag, default and promise in them true of the code |

**Order (lead).** All eight build tasks start together; their lanes don't overlap. Each writes its plan first and goes on without waiting; the lead and P2-G1 steer. The reviews start as tasks finish. Fix rounds go back to GPT-6.2 Sol or Astra. Then the serial Docker suites, and one pull request.

## Needs the owner

| What | Why | Blocks |
| --- | --- | --- |
| Phase 1's first live agent run (still open) | Phase 2 assumes 1b works live | Every Phase 2 live check |
| A tailnet: Tailscale with an OAuth client allowed to tag `tag:factory-worker` and `tag:factory-coordinator`, or a Headscale server with TLS. A grants policy with `agentrail.dev/cap/factory` | Multi-machine 2a; hosted enrollment is untested (ADR-0005) | P2-06's live check; the 2a checkpoint |
| Two machines: an always-on coordinator (Mac mini or small VM) and a laptop, with Docker. A second laptop helps if the worker and the replica should be apart | 2a | The 2a checkpoint |
| Accepting the scope: one coordinator per team, no promotion, handoff or recovery in Phase 2; a lost coordinator machine stops the team until it is back; restoring from a backup isn't supported | ADR-0018, P2-00c | The quickstart; the design partners' expectations |
| A decision: Tailscale's HTTPS certificates for the coordinator's UI (the names land in public Certificate Transparency logs) | Web push needs a secure context; iOS push needs the app installed from an HTTPS page | Mobile push live (P2-33) |
| A Slack workspace and app: Socket Mode on, an app-level token, a bot token, the signing secret | Cards, commands, the link flow | P2-26 and P2-31 live |
| A Linear workspace and an OAuth app with `actor=app` | Assignment intake and agent sessions | P2-27 live |
| A Sentry organization and a PagerDuty account (free or developer tiers) with webhook integrations | Real deliveries to replace synthetic fixtures | P2-04 and P2-34 live |
| Hosting, a domain, a budget, an abuse policy and privacy terms for the relay, which reads what it carries; an HTTPS URL for the CIMD client-metadata document (a CIMD client id is a URL) | ADR-0017; MCP spec 2026-07-28 | Deploying P2-05; P2-29's live flow |
| An MCP server to connect for 2c, with OAuth (for example Sentry's or GitHub's) | The end-to-end MCP check | The 2c checkpoint |
| Model keys and approval for live runs of OpenCode and Pi | ADR-0001- and ADR-0002-style live checks | P2-12 live |
| ADR-0003: hosted ARR or one per tenant, and whether any design partner wants ARR at all | Phase 2 defaults to the git catalog and mirror | P2-36, only if ARR is wanted |
| The license and business model for the relay: Apache-2.0 here, or commercial (§10, decision 1) | Where the relay ships | Publishing the relay |
| The schema `$id` domain | The v1beta1 freeze | The freeze; no Phase 2 task |
| "Per-team budgets": is a team-wide total wanted, beyond group and repository budgets? ADR-0019 adds one as an optional team policy key, off unless an admin sets it | ADR-0015's open question | Nothing: P2-40a builds the optional key |
| ADR-0019: should a model or provider withdrawn from team policy also stop runs in flight (a live kill switch), or only runs compiled after it? | Runs keep the policy they started under (§3.3) | P2-40a only if wanted |
| ADR-0020: should sending live guidance exclude the sender from approving the result, like a pusher? Today it doesn't, like a reviewer's comment | Separation of duties | P2-40b only if wanted |
| ADR-0020: previews during review (a fresh sandbox from the change's head while an approval is open), which Phase 2 leaves to Phase 3 | The most useful preview for non-engineers | Phase 3, unless wanted sooner |
| A tailnet policy that lets people's nodes reach the workers' preview ports (7400–7449 by default) | ADR-0020 | 2d(5) live |
| 3–5 design-partner teams of 3–15 engineers | The Phase 2 exit | Wave 5 |

## Rules for Phase 2 tasks

- **AGENTS.md applies:**
  - stay in your lane;
  - signed-off commits; no push or merge;
  - no secrets;
  - no live agent or model runs, and no calls to Slack, Linear, Sentry, PagerDuty, Tailscale or api.github.com (use fakes);
  - Docker names `sf-p2-<task>-*`; tests bind `127.0.0.1:0`.
- **Synthetic fixtures** say so in their first line and name the documentation they follow.
- **Wiring.** A task that wires into `factory up` puts it in its own `packages/cli/src/up-<task>.ts`, exporting one `wire…` function. Only P2-20 edits `up-agents.ts`.
- **New dependencies:** pin exact versions, check the license, run `bun install`, and commit `bun.lock`. The lead regenerates it on merge. Third-party code only from permissive licenses, recorded in `THIRD_PARTY.md`; describe the row in your report if that file is outside your lane.

## Integration notes (lead)

### Wave 1 (merged into `phase-2/wave-1`, 2026-11-26)

**Every Wave 1 task is merged:** P2-01a, P2-01b, P2-02, P2-03 to P2-08, P2-06b, P2-09 to P2-12.

**Design.**
- The design was revised twice before Wave 1 was briefed: P2-00b answered the review P2-R0, and P2-00c answered its re-check P2-R0b.
- **Scope change:** `coordinator promote` and standby promotion moved to Phase 3. Phase 2 has one coordinator writer, plus workers and read-only replicas. ADR-0018 records the change.

**Reviews.** Seven rounds ran on this branch:
- **P2-R1a** (GPT-6.2 Astra), on the Claude-written tasks: 10 high, 9 medium, 2 low.
- **P2-R1b** (Fable 5.2), on the GPT- and Gemini-written tasks: 0 high, 5 medium, 17 low.
- **Re-checks P2-R1c to P2-R1g** (Astra), with fix rounds P2-F15 to P2-F27 in between.

  The findings and their fix status are in `docs/reviews/p2-r1a-wave-1.md` and `p2-r1b-wave-1.md`.

**Merge rule (lead).** `factory up` on `main` runs the solo, in-process worker only. It mounts no remote worker routes, data plane, broker or model-token adapter, and has no team mode.
- Findings on the solo path were fixed before the merge.
- Findings that only remote workers, team mode or access adapters can reach are recorded below as blockers on **P2-20**, the task that turns those on.

P2-R1g, the last re-check, found nothing open on the solo path.

**The handover.** The handover from claim to assignment was rebuilt during the reviews (P2-F25, P2-F26b, P2-F27; ADR-0014, "The handover, bounded"):
- request preparation, up to 120 s;
- then grant and open access, up to `min(ttl/2, 10 s)`;
- then one commit, authorised against the run, with at least a quarter of the TTL left;
- leases never shorten;
- a close frees capacity before the adapters answer;
- access work runs only under writer authority.

**Lead changes during integration:**
- the schemas: the `outcome_unknown` block and `BlockedDetail.effect`, a rule that an `outcome_unknown` block names its effect, `GitSessionRequest.maxExpiresAt`, the contract comments, and refreshed `.factory/.schemas`;
- the release build: gateway inputs taken from every non-test Go file, plus the new workspace manifests in the agent image context;
- `factory replay` and `findings` refuse a store held by `factory up`;
- the flaky SSE test, the gateway mutation check, and the sync exports;
- ADR-0014 and ADR-0018 amended for every fix round.

**Blockers on P2-20,** to fix before remote workers, team mode or access adapters are wired in. Each one comes from P2-R1g or P2-F27. **All eight are fixed** in Wave 2, by P2-F28 (merge `6a9540a`) and P2-F29 (merge `60e67c1`):
1. **A replay timeout can reassign a running attempt.** Record the first heartbeat and its `renewed` marker atomically, and make replay cleanup conditional on the assignment still being unclaimed, in that transaction. (`dispatch.ts`, replay timeout and heartbeat marker.) **Fixed:** P2-F28 (`6a9540a`).
2. **The broker can report a live lease as `ended`** when an older renewal asks for an earlier expiry. Decide terminal status from the stored lease, and return its effective deadline for a superseded request. (`packages/broker/src/runs.ts`.) **Fixed:** P2-F29 (`60e67c1`).
3. **A restart during close can lose an accepted git head.** Persist a pending head-capture step alongside `closed`, and resume it under the live fence before revoking git. **Fixed:** P2-F28 (`6a9540a`). P2-R2a H5 found recovery could still drop the head; P2-F38 (`a1d5c1d`) closed it.
4. **The git client returns success from `close(id)`** when the management socket is unreachable, so the dispatcher clears the revocation. Pass the transport error on, so the sweep retries. (`packages/net/src/git-proxy.ts`.) **Fixed:** P2-F29 (`60e67c1`), the client; P2-F28 (`6a9540a`), the caller keeps a rejected `close` pending.
5. **Git session ids are generated by the proxy,** so losing an open reply leaves the next writer unable to close the session. Fix: a caller-chosen id in `GitSessionRequest` (a contract change). **Fixed:** P2-F29 (`60e67c1`), the proxy; P2-F28 (`6a9540a`), the caller (`gs:<leaseId>`).
6. **No tombstones for revoked ids.** factory-net's data plane acknowledges a revoke for an unknown id without remembering it, so a delayed install can land afterwards. Keep revoked ids until their cap. **Fixed:** P2-F29 (`60e67c1`). P2-F34 (`2f865c8`) then bounded and persisted them (P2-R2b M1–M3).
7. **A stalled freeze while taking a live lease's head** holds the release caller or the sweep. Bound it. **Fixed:** P2-F28 (`6a9540a`), bounded to one heartbeat.
8. **A late install callback after a refused release** (`clock-ahead`) revoked the grant with zero release events (P2-R1g on R1f-M2). Re-check the release state when a late callback arrives. **Fixed:** P2-F28 (`6a9540a`).

**Other notes for later tasks:**
- **P2-20:**
  - the server's second local engine (`core-source.ts`) gets the same core identity as the workflow engine;
  - `factory up` reports `PromotedStore` cleanly at startup;
  - mount `workerRoutes(dispatcher, { reauthenticate: reauthenticateWith(authenticator) })`, or every tailnet claim is refused;
  - the broker answers `renewLease` with `no_token` for a fresh lease;
  - the agent stage checks harness resume support across sandboxes (P2-R1b L15);
  - lookup effects back off after a transport failure;
  - lease renewal past the hard cap;
  - the 256-record push-evidence limit.
- **P2-21:**
  - `owner_socket` on a replica (P2-R1b L16);
  - a snapshot of a live store through the owner socket, for `findings` and `replay`.
- **P2-34:** record stale and unverifiable deliveries (P2-R1b L9).
- **Watch:**
  - `apps/mac/test/inbox.test.ts` failed once under load;
  - one scan of the Phase 1 history per process start, whose cost on a large store hasn't been measured.

### Wave 2 (integrated into `phase-2/wave-2`, 2026-11-27)

**Every Wave 2 task is merged:** P2-F28, P2-F29, P2-20, P2-20b, P2-21 to P2-29, and a follow-up, P2-22b. So are three fix rounds, P2-F30 to P2-F44 (with P2-F37b). The contracts came first, in Wave 2-0 (`c5e4615`).

| Task | Model | Merge | What it built |
|---|---|---|---|
| P2-F29 | GPT-6.2 Sol | `60e67c1` | P2-20 blockers 2, 4 (client), 5 (proxy), 6; capped data-plane grants (P2-R1b L4); `Freeze` honours its context (L5) |
| P2-26 | Sonnet 5.5 | `c2b1f3e` | `@agentrail/slack`: Socket Mode, approval cards, `/factory link` |
| P2-20b | Sonnet 5.5 | `c235907` | `factory team` and `factory login` over the owner socket |
| P2-25 | GPT-6.2 Sol | `76bd42d` | `@agentrail/notify`: routing, web push (VAPID, RFC 8291), signed webhooks (5 attempts, 5-minute replay window) |
| P2-27 | GPT-6.2 Sol | `e82a126` | `@agentrail/linear`: agent sessions, polling, comment and activity effectors that declare `lookup` |
| P2-29 | GPT-6.2 Astra | `63941e3` | `factory connect <server>`: discovery, S256 PKCE with a loopback callback, device flow, DCR fallback |
| P2-23 | GPT-6.2 Astra | `1ba0671` | HTTPS with Ed25519 device keys; `factory node token/join/forget/retire`; `node.joined` and `node.retired` |
| P2-24 | Fable 5.2 | `2bc3105` | Preflight (`checking_connections`, `needs_connection`), the decider's directory checks, `canActAs` on every action, lookup back-off |
| P2-22 | Sonnet 5.5 | `b55804b` | Web: buttons by role, Team and Nodes screens, replica banner, refused page, `outcome_unknown` retry |
| P2-21 | GPT-6.2 Astra | `a89c054` | Server: owner socket, login sessions, WhoIs, the permission table on every route, disclosure per event, replica mode |
| P2-28 | Fable 5.2 | `80cfae8` | `@agentrail/context`: records, point-in-time reads, search, packs, path reservations |
| P2-F28 | Opus 5.5 | `6a9540a` | P2-20 blockers 1, 3, 4 (caller), 5 (caller, `gs:<leaseId>`), 7, 8; renewal within the hard cap; 256 push records with a `record_limit` marker |
| P2-22b | Sonnet 5.5 | `a5099a6` | Web: the "Connect, then check" dialog and the `checking_connections` label |
| P2-20 | Opus 5.5 | `b361b5e` | The 2a assembly: `factory up --agents --serve-workers`, `factory worker`, `factory replica`, model-proxy tokens per lease (`mt:<leaseId>`), the cross-process suite |

**Shared lanes and exceptions.**
- **Contract exception:** P2-23 added `https` members to `PeerAddress` and `TransportCaller` in `packages/sync/src/contract.ts`, and exports to the package's index. Both are additive.
- **The lead's contract edits:** `TeamInitCommand` in `api.ts` (`37f0138`, for P2-20b), and `LeaseRenewal.ttlMs` and the 256-record limit (`e23a73b`, `b492177`). P2-25's own `contract.ts` (`Notifier`, `NotificationRoute`) was reviewed by the lead.
- **`events.schema.json`:** the lead merged P2-23's and P2-28's events structurally and regenerated the types.
- **The CLI's shared files:** the lead resolved the merges of P2-20b, P2-23 and P2-29, and added `@agentrail/sync` and `@agentrail/directory` to the CLI's dependencies.
- **Steering across lanes:**
  - P2-21 accepts `initialize` on the owner socket in solo mode (for P2-20b);
  - P2-24's patch to `coordinator.ts` (pass `via.authenticatedBy`) was applied by the lead, in P2-F28's lane;
  - P2-F33 steered P2-F38's `decide.ts` (a refused lookup after a possible delivery blocks `outcome_unknown`);
  - P2-F36 steered P2-F35 (`gitReach` is `loopback` for Unix Docker workers);
  - P2-F30 took R2a M3's server side (a public shell, or a server-rendered refusal).

**Lead changes during integration:**
- `b246d22`: the agent image's `.dockerignore` admits the new manifests. Regenerate it after every merge that adds a package; `scripts/release/packaging.test.ts` checks it, outside `bun run check`.
- `e23a73b`: `coordinator.ts` passes `via.authenticatedBy`, with a test that fails without it; contract and ADR notes for P2-F28.
- `5c94f89`: the Mac inbox watcher's `stop()` cancels its reader. The "stops" test had failed every time under Vitest, on `main` too, and was long taken for a load flake. Also the gateway mutation anchors (MP-02) after P2-20.
- `08b42e3`: `factory-net node` passes `--state-dir` to its API, so data-plane revocations persist.
- `edff964`: the browser check's requester step expects "Withdraw request", not a disabled Reject (ADR-0015). It failed on `main` too; all 19 steps now pass.
- `42041c2`: `EffectRecord.starts`. A second start counts as an earlier delivery, so a refused redelivery blocks `outcome_unknown`.
- `b89d348`, `39c7d28`: `--serve-workers` keeps its git proxy across a restart (`keepFor`); private Unix listeners fall back to the temp directory past macOS's socket path limit.
- `a350dbf`, `f5d4b4f`: two timing tests given room under load (the laptop-worker lease 3 s → 6 s, the agent-stage wall clock 2.4 s → 6 s).
- `566c322`, `ba2cfb4`, `fbc7496`, `f950eb7`: P2-R2c's N1, N2, N7 and M2 (see the review). `ba2cfb4` reverts `bfac5dd`, which had let an approver's web `guide` through.
- `36c99f6`: the coordinator answers `model_token_persistence` to a worker as `unavailable`.
- ADRs: `b492177`, `0d8c236` and `ddfe8bc` carried every fix round into ADR-0013, ADR-0014 and ADR-0018.

**Reviews and fix rounds.**
- **P2-R2b** (Gemini 4 Neon, at `a5099a6`), on the GPT-written tasks: 8 high, 9 medium, 11 low; no-go for 2a until H1–H4 and M1–M4.
  - Fix round 1: P2-F30 (server), P2-F31 (HTTPS, devices, nodes), P2-F32 (outbound URLs, notify, OAuth), P2-F33 (Linear, intake adapters), P2-F34 (factory-net tombstones).
  - Re-check P2-R2c (Claude Opus 5.5): **go for 2a** on R2b's findings, 16 of 17 high and medium closed. The lead fixed its N1, N2, N7 and the rest of M2.
- **P2-R2a** (GPT-6.2 Astra, at `b361b5e`), on the Claude-written tasks and the lead's commits: 7 high, 11 medium, 2 low; hold 2a.
  - Fix round 2: P2-F35 (coordinator restart), P2-F36 (Docker worker routes), P2-F37 and P2-F37b (startup gate, installation id), P2-F38 (dispatcher and engine), P2-F39 (web), P2-F40 (Slack, context).
  - Re-check P2-R2d (Astra): hold. 12 closed, 6 partly closed, none open; 13 new (N1–N13).
  - Fix round 3: P2-F41 (model proxy), P2-F42 (installation id, sidecar, replica sync time), P2-F43 (factory-net takeover, git proxy keepers), P2-F44 (fractional limits, Slack outcomes).
  - Final re-check P2-R2e (Astra, at `36c99f6`).

| Fix | Model | Merge | Findings |
|---|---|---|---|
| P2-F30 | Opus 5.5 | `17f4fda` | R2b H1–H3, L2–L4; R2a M3 (server) |
| P2-F31 | GPT-6.2 Sol | `dd59b05` | R2b H4, M5, M6, L5, L6 |
| P2-F32 | GPT-6.2 Astra | `6ae8bfd` | R2b H5, H6, H8, M8, M9, L7, L8, L10, L11 |
| P2-F33 | Sonnet 5.5 | `01e3f6a` | R2b H7, M7, L9 |
| P2-F34 | GPT-6.2 Sol | `2f865c8` | R2b M1–M4, L1 |
| P2-F35 | Opus 5.5 | `892321c` | R2a H3, H4, H6, M2 |
| P2-F36 | GPT-6.2 Sol | `d147547` | R2a H1 |
| P2-F37, P2-F37b | Fable 5.2 | `4578f6e`, `aee1680` | R2a H2, M9, M10, L1 |
| P2-F38 | Opus 5.5 | `a1d5c1d` | R2a H5, H7, M1, M5 |
| P2-F39 | Sonnet 5.5 | `8514e9a` | R2a M3 (client), M4 |
| P2-F40 | Sonnet 5.5 | `327f75f` | R2a M6–M8, M11, L2 |
| P2-F41 | Opus 5.5 | `45b5e61` | R2d N1–N4, N8 (model) |
| P2-F42 | Fable 5.2 | `4f947cd` | R2d N6, N10, N13 |
| P2-F43 | GPT-6.2 Sol | `344dfeb` | R2d N5, N9, N11, N8 (git) |
| P2-F44 | Sonnet 5.5 | `bbfa4e2` | R2d N7, N12 |

**Serial runs.** The full checks and the Docker suites ran serially at `b361b5e` and `0d8c236`, and a third run is going at `36c99f6`.
- At `b361b5e`, three failures: the Mac inbox test (a real bug, fixed in `5c94f89`), a core-source reopen test over its 5 s limit under load (1.1 s alone), and the gateway stack's stale mutation anchor. The rerun at `5c94f89` passed the gateway stack (35 of 35 mutations killed) and the Bun suite.
- At `0d8c236`, most failures came from a full disk (132 MB free), which the lead cleared. The rest were the laptop-worker cross-process test: its 3 s lease lapsed under load and was rightly granted again. It now uses 6 s (`a350dbf`).

**Deferred to Wave 3:**
- **Move `TEAM_API_ROUTES.users` and `nodes` into `API_ROUTES`, and drop `TEAM_ROUTES` in `apps/web/src/data/http-client.ts`: P2-33.** The web test holds the solo client to every `API_ROUTES` entry, and about 15 call sites across the server, CLI and web would have moved while two reviews read the code.
- **P2-30:**
  - mount P2-29's `connectionHandler` on the owner socket, with the directory's authorization and the running broker;
  - align `/api/connections/...` with `/api/v0/...`;
  - call `engine.connectionsChanged()` after `broker.connect` and `factory connect`;
  - a transport that checks DNS results, for the broker's refresh and revocation;
  - record per upstream whether revoking an access token cascades to its refresh token, and skip it at teardown where it does (ADR-0006).
- **P2-31:**
  - `factory up` wires notify, with a durable outbox and the DNS-checked transport;
  - Slack: pass `outcomes` to `createSlackApp`; keep link codes across a restart; limit failed redeem attempts; every Slack delivery is offered to every Socket Mode source.
- **P2-34:** Linear's two session events through one intake source, poll cursor persistence and admission replay; the Linear effectors registered in `factory up`.
- **P2-32 and P2-33:** context API routes and MCP tools (they need types in `api.ts`). Composing context into `factory up` needs the context domain in the replica's engine too, or `ingestCommit` refuses `context:` events.
- **P2-42 (Wave 4):** agent-written context notes and run summaries reach prompts; treat them as untrusted.

**Known limits.**
- **HTTPS workers have no data plane,** so the HTTPS listener serves replica sync and enrolment only, and refuses worker calls. Whether a later wave adds one is the owner's call. Until then, R2c's N3 and N4 wait.
- **`factory up` and `factory worker` don't start `factory-net node` or `factory-net relay`;** the operator does.
- **A stage hard cap over 6 h 10 min** (a time limit over 6 h) outlives an unknown-id tombstone. Reachable only with remote workers, a long stage and a revoke racing a delayed install. Fix later by passing the lease's cap with the revocation, or with a coordinator maximum.
- **A kept git session's forge credential isn't refreshed** after a coordinator restart (ADR-0014).
- **Context supersession is enforced at read time:** a requester's note naming a convention as superseded is accepted but ignored.
- **When the model proxy refuses to start** (P2-F41's taken port), the git proxy started just before it is left running. With `keepFor` that's intended: sessions outlive the coordinator.
- **Not built:** `update_user`, `reactivate_user` and `set_default_role` (not in ADR-0015's table); node tokens and `forget` by admins other than the directory's owner (they need server API routes).
- **Open lows from P2-R2c, unassigned:** N5 (rejoin after `forget`), N6 (the revocation file is written under the data plane's lock), N8 (the tailnet listener reads the body before WhoIs).
- **Not verified:** anything live on a tailnet; Docker on a real worker; Linux for most of the restart paths (P2-F43's exposure and keeper smoke tests passed there); `--verify` with `--serve-workers`; macOS sleep; HTTPS across machines; live Slack, Linear and OAuth providers.
- **Watch:** `packages/agent-stage/test/executor.test.ts`, "returns budget_exceeded at the wall-clock limit…", failed under load in four fix tasks (now 6 s, `f5d4b4f`); `packages/cli/test/gate.test.ts` failed once under load.
- **Open with the lead:** whether the disclosure table belongs in `packages/directory` rather than the server; a CLI README for the new commands; optional exports (`acrossSandboxes` and `resumableHarness` from agent-stage, `PushAdapter` from intake).

**Owner decisions and behaviour changes.**
- **Team mode follows ADR-0015's table** (P2-24): `identity.overrideActors` is ignored (an override needs `gates.operate`); the initiator and the solo owner steer only as the run's requester or with `runs.act_any`; `rerun_gate` and `revert` follow their own rows; infrastructure waits belong to the directory's owner.
- **A requester withdraws, and doesn't reject,** in the web app. An approver's web `guide` is refused: the decider takes review guidance only through `github_review` (`ba2cfb4`).
- **`factory team init --github login:id`** needs the numeric GitHub id (`gh api user --jq .id`).
- **The coordinator's key is an installation id** (P2-F37): 256 random bits, 0600, in `$XDG_CONFIG_HOME/agentrail`, else `~/Library/Application Support/agentrail` on macOS or `~/.config/agentrail`, never in or around the state directory. **Back it up:** losing it locks the coordinator out of its store, and there is no rebind command, by design. The store records only its digest.
- **Leases:** solo attempts' leases stop extending at the hard cap (the stage limit plus 10 minutes, or 6 h); a close whose freeze stalls can delay re-offering the attempt by up to one TTL (P2-F28). The handover's minimum is a quarter of `min(TTL, cap − grant)` (P2-F38).
- **The model proxy** (P2-F41): a damaged or lost `model-leases.json` stops lease tokens being minted or accepted (503 with the reason) until it is recovered by hand. A taken saved port with live lease tokens refuses startup and names the port.
- **Replicas:** after an offline cold start the banner shows the last whole-page sync time. A copy made before P2-F42 shows "never synced" until its first page.
- **`factory findings`, `replay` and `ledger`** still read a bound store directly (local, read-only, a 0700 directory).
- **Bulk Retry leaves out `outcome_unknown` runs;** each needs the reviewed key (P2-F39).
- **Context:** ADR-0015 has no context rows. `accessFor` proposes read, `work_items.create`, `runs.act_any` and `workflows.propose`, not enforced by default. There are no restricted records: bodies are in event payloads.
- **For the owner's live checks:** rebuild the egress gateway image (P2-F36); P2-29 needs a public HTTPS client-metadata URL; confirm Linear returns `agentSessions` and `agentActivities` newest first for `orderBy: createdAt`, and its OAuth permissions and ack timing.

### Wave 3 (integrated into `phase-2/wave-3`, 2026-11-27)

**Every Wave 3 task is merged:** P2-30 to P2-38, and three tasks added during the wave, P2-32b, P2-37b and P2-39. So are three fix rounds: Wave 3b (P2-F45 to P2-F57), Wave 3c (P2-F58 to P2-F66) and Wave 3d (P2-F67 to P2-F72). The contracts came first, in Wave 3-0 (`b8f6bc1`). At the owner's request, every task and review ran on Claude or OpenAI models, none on Gemini.

| Task | Model | Merge | What it built |
|---|---|---|---|
| P2-32 | GPT-6.2 Astra | `0f9c80b` | `@agentrail/factory-mcp`: ten tools over Streamable HTTP, hashed expiring bearers, narrower children, leased claims, `submit` into the gates |
| P2-36 | Sonnet 5.5 | `8a96b8a` | `@agentrail/resources`: `ResourceResolver` (mirror, git catalog, optional ARR), one digest format, profiles with a CEL classifier, `lock_mismatch` failing closed |
| P2-34 | GPT-6.2 Sol | `9d0cd51` | Push intake: the webhook listener answers after a durable record; relay acks after commit; Linear polling with a saved cursor and replay |
| P2-38 | Opus 5.5 | `abb3f84` | `wireContext`; the context, connection and push routes; context in the replica's engine |
| P2-30 | GPT-6.2 Sol | `1086569` | `wireMcp`: the broker, the supervised gateway, preflight, a run JWT per lease; the DNS-checked outbound transport; ADR-0006's teardown cascade |
| P2-31 | GPT-6.2 Astra | `e193351` | `wirePeople`: one Socket Mode connection, link codes kept across restarts, the review bridge's proof, Slack and web push, webhooks through a durable outbox |
| P2-37 | Opus 5.5 | `6e3c7f5` | `fanout` (independent, blackboard, partitioned), per-branch leases, selection (`best_by`, `pareto`, `judge`, `human`), `integrate` with the gates re-run, per-branch ledger rows |
| P2-33 | Sonnet 5.5 | `d839d27` | Web: `/connections` with the Connect flow, `/notifications` with `sw.js`, `/context` |
| P2-35 | Fable 5.2 | `0cf3f19` | The Phase 2 red team, both passes: 75 Docker attacks under Vitest and Bun |
| P2-32b | Opus 5.5 | `129e97e` | `Dispatcher.claimRun`; the blackboard on the worker routes and in Factory MCP |
| P2-39 | Opus 5.5 | `05314df` | The Wave 3 assembly in `factory up`; `spec.integrations`; the credential store |
| P2-37b | GPT-6.2 Sol | `e63713d` | A git `BranchIntegrator` through the Git proxy |

**The lead's integration commits.**
- `8e0b701`, `d56eebc`, `91cd26a`: the CLI's new dependencies, agent-stage's exports (`combineSkills`, `fromResolved`), and the agent image's `.dockerignore`.
- `8047752`: `ContextStaleRevision`, the 409 for a stale context write.
- `f61ba62`: removed P2-30's `/api/v0` → `/api/` rewrite, which broke every connect once P2-38 served the handler at `/api/v0`.
- `979d819`: a `conflict` block names another run or the paths; a fanout's merge conflict is `conflict` again, not `policy_denied`.
- `972147f`: the git integrator wired into `createScheduler`.
- `aa1494c` (four test fakes in `.gitleaksignore`) and `05040d2` (the release smoke lists `apps/web/public`), after serial run 1.
- P2-39's edits outside its lane, reviewed by the lead: the server's `link` route on the tailnet only, and `mcp` on loopback only; `spec.integrations` in the schema (additive, with a changelog entry).

**Contracts and schema for the fix rounds (lead).**
- **Wave 3b-0 (`1926ed6`):** `blocked.connectionScope` (events and run summary) and `MissingConnection.scope`; `McpServer.grant` (team or requester); `WorkerHello.mcp`; `TEAM_API_ROUTES.factoryMcpSessions` and `FactoryMcpSession{Request,Response}`; `ConnectionsResponse.flows` and `servers[].grant`; `Integrations.webhooks` (`WebhookDestination`) and `Integrations.web.https` (Tailscale, or certificate and key files). With the changelog, the generated types, the `.factory/.schemas` copy and the web `TEAM_ROUTES` copy.
- **During Wave 3b:** `e6383cd` (`AccessRefusal` gains `flow_unavailable`; the `contextRecord` retry answers); `9c7b8b4` and `3094c9e` (blackboard pages, whose `after` is an opaque cursor); `f05eb35` (`DataPlaneRequest.mcp`, `DataPlaneGrant.mcpToken`); in `1e175dd`, `AgentStageHooks.lease` (workflow contract) and `LeaseAccess.git.enabledFor`.
- **Wave 3c-0:** `68008e6` (`FanoutIntegratedPayload.stats`: `"unknown"`, or paths, lines and files, with at most 10,000 paths); `dc59886` (`TEAM_API_ROUTES.factoryMcpSessionRevoke` and `FactoryMcpSessionRevoke`, and the web copy).
- **The lead's defaults:** a run uses the team's grant unless the server's `grant` is `requester`; browser sign-in only on the coordinator host, the device flow elsewhere; solo mode serves Connect on loopback, where `own` and `team` are one grant; HTTPS from either source, the owner's choice.

**Reviews and fix rounds.**
- **P2-R3a** (GPT-6.2 Astra, at `05314df`), on the Claude-written core: 10 high, 9 medium, 3 low; hold 2b and 2c.
- **P2-R3b** (Claude Opus 5.5, at `05314df`; P2-37b at `972147f`), on the GPT-written tasks: 3 high, 5 medium, 17 low; hold 2b and 2c.
- **P2-R3c** (GPT-6.2 Sol, at `05314df`), on the web app, the red team and resources: 4 high, 9 medium, 4 low; hold 2b and 2c.

| Round | From | Re-checks |
|---|---|---|
| Wave 3b | `1926ed6` | P2-R3d (Astra, at `1e175dd`): 2b and 2c no-go; 24 fixed, 12 partly; 4 new highs. P2-R3e (Opus, at `1e175dd`): 2b go, 2c no-go on (5); 35 of 36 fixed; 1 new high |
| Wave 3c | `dc59886` | P2-R3f (Astra, at `b97a247`): 2b and 2c no-go; 2 new highs. P2-R3g (Opus, at `b97a247`): 2b go; 2c go for its tasks, on two conditions; 13 of 13 fixed |
| Wave 3d | `769e80e` | P2-R3h (Astra, at `fa95262`): 2b go for owner testing; 2c no-go for sign-off; M1 and M2 open. P2-R3i (Opus, at `fa95262`): 2b go; 2c go for its tasks; no new High or Medium. Its L1 fixed by lead `3bc86f1`, L2 accepted |

Every re-check was cross-vendor except on the red team: after OpenAI's safety filter stopped P2-R3d's review of `packages/redteam`, only Claude models reviewed it (see P2-R3c's write-up).

| Fix | Model | Merge | Findings |
|---|---|---|---|
| P2-F45 | Opus 5.5 | `d935ed4` | R3a H7, H8, H9, M2, M4, L1, L3; `connectionScope` and `WorkerHello.mcp` in the engine; `effectiveStage` (R3a M5) |
| P2-F46 | GPT-6.2 Sol | `8f11293` | R3b M5, L13–L16 |
| P2-F47 | GPT-6.2 Sol | `a8db8eb` | R3b M1, M2, L1–L3; R3a H5 (= R3c H1), H1 (solo), M1; R3c H2 |
| P2-F48 | Opus 5.5 | `cd093cd` | R3a H1 (team workers) |
| P2-F49 | GPT-6.2 Astra | `a446888`, `1079b3b` | R3a H2; R3b H3, L6–L9; the blackboard tool's pages |
| P2-F50 | GPT-6.2 Astra | `8d7b515` | R3b H1, M3, L4, L5; R3a H3 (notifications), M3, M6, M9 |
| P2-F51 | GPT-6.2 Sol | `2dcc2ca` | R3b H2, M4, L10–L12 |
| P2-F52 | Sonnet 5.5 | `2d60504` | R3c H1–H3, M1–M3, L1 |
| P2-F53 | Fable 5.2 | `fb08e2b` | R3c H4, M4, M5, L2 |
| P2-F54 | Sonnet 5.5 | `04578da` | R3c M6–M9, L3, L4 |
| P2-F55 | GPT-6.2 Sol | `d3788c4` | R3a H4 |
| P2-F56 | Opus 5.5 | `fcf8455` | R3a H6, H10, M7, M8, L2; the `factory up` side of H3 and H1 (solo) |
| P2-F57 | Sonnet 5.5 | `15664d0` | The web app's solo Connections screen |
| P2-F58 | Opus 5.5 | `7844c01` | R3d H3, M1, M3, M6, L1; R3e N1 (the dispatcher's `heldFor`) |
| P2-F59 | Opus 5.5 | `9050741` | R3d H2, M5 |
| P2-F60 | GPT-6.2 Astra | `fee7149` | R3e N1 (the hold), N5, N7 (= R3d M7) |
| P2-F61 | GPT-6.2 Astra | `c9e6e17` | R3e N2, N3 |
| P2-F62 | GPT-6.2 Sol | `d26288d` | R3e N9, N10 |
| P2-F63 | GPT-6.2 Sol | `fc889c8` | R3e N4, the budget note |
| P2-F64 | GPT-6.2 Sol | `0cb74b1` | R3d H1 |
| P2-F65 | Fable 5.2 | `b97a247` | R3d H4 |
| P2-F66 | Sonnet 5.5 | `7af415b` | R3d M4; the solo Inbox dialog |
| P2-F67 | Opus 5.5 | `5a5d9f9` | R3f M1, M2, M3 |
| P2-F68 | Opus 5.5 | `09d256e` | R3f H2 |
| P2-F69 | GPT-6.2 Astra | `e7e3c3a` | R3f M5 (= R3g M1), R3g L5 |
| P2-F70 | GPT-6.2 Sol | `bb63f34` | R3g M2 |
| P2-F71 | GPT-6.2 Sol | `7005fef` | R3g M3 |
| P2-F72 | Opus 5.5 | `8a9f2be` | R3h M1; the team-restart test for R3h M2 |

**The lead's fixes and wiring during the rounds.**
- **Wiring:** `853082e` (Wave 3b: remote MCP, `passRunner`, the integrator's directory and sweep, `wireWebTls`, webhooks); `1e175dd` (P2-F47 and P2-F49); `20d5096` (the revoke route); `30af14b` (the hold); `e6f391e` (pruning finished runs); `d25f21c` (the requester directory); `7a800f8` (the hold lookup checks that the holder can claim); `81ace2e` and `fa95262` (P2-F68's red-team world; P2-F67's ADR-0014 text).
- **Fixes:** `d0a28c4` (R3d M2, R3e N8), `aa69814` (R3d L2), `1048f05` (R3f H1), `769e80e` (R3f M4), `6599677` (R3h M2), `3bc86f1` (R3i L1: a relaunch whose DNS lookups keep failing reuses its last checked pins).
- **Tests:** `a827f7a`; `3c55aff` (a 6-second lease for the git lapse test); `77d00e9` (30 s for a core-source reopen); `a8af078`; `ac1fc75`.

**Serial runs** of the full check and the Docker suites:
- Run 1 (`972147f`) failed the secret scan and the release smoke (fixed in `aa1494c` and `05040d2`); 5 of 160 Postgres tests timed out under the load of twelve fix tasks.
- Runs 2 (`fb08e2b`) and 3 (`b97a247`) passed everything, Postgres on a real postgres:17 container included, except gateway-stack.
- Gateway-stack failed one test in each of runs 1 to 3, a different test each time: the upstream's in-memory audit read back wrong. Run alone straight after, it passed (42 of 42, and 35 of 35 mutations caught). Each failure came right after the red team's Docker suite.
- Run 4 (`fa95262`) moved gateway-stack before the red team: it still failed, in its first two audit tests, so the red team isn't the cause. Everything else passed: `bun run check` (Vitest 4,085, Bun 4,091), Postgres on postgres:17, the sandbox suite, the red team (Vitest and Bun), the MCP gateway suites, factory-net, cel-wasm, packaging, and the release build and smoke test. The gateway-stack failure has shown up only in a local serial run, never alone or in CI; its cause is not found. If it shows up in CI, investigate it there.

**Behaviour changes.**
- **Connect:** browser sign-in works only on the coordinator host; elsewhere it gets 403 `flow_unavailable`, and the device flow. Solo mode serves Connect on loopback, and `factory connect` finds it (the default port, or `--port`).
- **MCP:** an MCP run needs Docker in its pool and on its worker, or it blocks with `policy_denied` and `blocked.pool`. While the gateway is down, preflight answers `mcp_preflight_unavailable` and the run waits. A coordinator restart ends running attempts' MCP; upstream access tokens expire within 300 s, not revoked. A worker host offering MCP needs `openssl`, and the coordinator's factory-net must be restarted on the new build.
- **Factory MCP:** `factory mcp session --run <id> --write <path>` writes a new 0600 client configuration; `--token-only` is for scripts; `--revoke` reads the token from stdin or `--token-file`. A session with `work.claim` holds its run (a second issue gets 409); an ineligible pool, tag or MCP profile gets 422 with the reason. A finished run's bearer gets 401. `/mcp` is loopback only.
- **Notifications:** webhooks retry with capped back-off for a day, then dead-letter (the newest 256 kept). A new destination starts at the log's head; `backfill` is API-only. The Slack link page asks for a second confirmation. A Slack tap refused while the gate drains isn't acknowledged, so Slack sends it again.
- **Intake:** a forged delivery gets 401 and no record. A signing secret shared by two sources is refused at start. A push source with an id needs its secrets to start. Linear polling overlaps by 5 minutes. A GitHub requester becomes a directory user only through a binding with their numeric id.
- **Startup and shutdown:** no input before the startup sweep; mutations stop before the drain. A warning when `web.https` has no tailnet listener.
- **Fanout:** overlapping partitions don't compile; a person's selection takes `keep: 1`; a merge's statistics are recorded in `fanout.integrated`, and over 1 MiB they are `unknown`; a cancelled branch's push is evidence, not its head; the blackboard on a fanout that doesn't share one answers `not_allowed`.
- **Secrets:** in the macOS Keychain under `agentrail-factory`, elsewhere `~/.config/agentrail/secrets/<name>` (0600 files, a 0700 directory). `mcp.client_key`, `mcp.vault_key` and `push.vapid_key` are made on first start.
- **CI:** the `redteam` job needs `openssl`, `python3` and `docker system dial-stdio`.

**Needs the owner.**
- **The 2b and 2c live checks,** on the reviews' conditions: 2c(5) on the coordinator host, on a Docker or SSH pool with no worker tags and no MCP servers in the stage's profile, with the session issued before the attempt is ready; 2c(2) with the Docker red-team suite (`REDTEAM_SUITE=1`) and the remote-worker path; 2b(2)'s approval created after `factory up` starts.
- **HTTPS certificates** for mobile push: the Tailscale certificate (the name lands in public Certificate Transparency logs; Headscale can't issue one) or PEM files, with `--web-port`; then a phone, with the app installed from the HTTPS page on iOS.
- **Accounts:** a Slack workspace and app; a Linear OAuth app with `actor=app`; Sentry and PagerDuty; a reachable hooks endpoint or the hosted relay; a public HTTPS webhook receiver; an MCP server with OAuth and the hosted CIMD document; ARR's real `arrDigest`, if ARR is wanted.
- **Docker on Linux:** no review ran the Docker suites on Linux, the broker bound to the Docker bridge, or a real worker's egress gateway.
- **Decisions:** P2-37's fanout rules (a question, no-op or budget stop fails a branch; a gate error disqualifies one; `judge` picks on its own); CEL refuses requests over 256 KiB, so a guard on merge statistics between 256 KiB and 1 MiB fails closed.

**Accepted lows.**
- R3e N6: intake's refusal counts are in no diagnostics, only a warning once a minute per source.
- R3f L1: a retried first start can skip ancestor directory syncs. It needs a failed fsync, a retry, then a power loss.
- R3f L2: the worker's front rebuilds the runner's deadline, a gap of microseconds; cancelling the attempt still cuts its streams.
- R3g L1: a session whose token is lost holds its run until it expires.
- R3g L2: a killed fetch leaves git's locks until the next start sweeps them.
- R3g L3: `backfill` can't be set from `factory up`.
- R3g L4: each claim look opens one store transaction per active run.
- P2-F58's note: a run's own lease reporting after a cancel still gets an empty success receipt. Harmless.

**Deferred.**
- **Wave 4:** P2-40 wires resources (the eligible profile set, `mcpGateway`, the harness's MCP from the resolved bundle); P2-43 keeps branch events out of a run's current artifacts; a `factory up` test of a partitioned fanout end to end, for 2d(1).
- **Open, unassigned:** a route to the Factory MCP for a developer off the coordinator host (ADR-0014); a trust anchor for a private-CA MCP upstream; the red team's `trustingGatewayRunner` drift from the product's runner (test only); Linear clock skew over 5 minutes.

### Wave 4 (integrated into `phase-2/wave-4`, 2026-11-28)

**Every Wave 4 task is merged:** P2-40a, P2-40b and P2-41 to P2-47, three tasks added during the wave (P2-48 and P2-49, the wiring; P2-50, the red team), and the fix rounds P2-F73 to P2-F82. The design and contracts came first, in Wave 4-0 (P2-00d, `7d91495`): ADR-0019 and ADR-0020. Gemini 4 Neon was back in use: P2-42 and the whole-Phase-2 review ran on it. P2-46 moved to GPT-6.2 Sol after Neon's quota stopped it twice.

| Task | Model | Merge | What it built |
|---|---|---|---|
| P2-00d | Opus 5.5 | `7d91495` | ADR-0019 (team policy, group budgets), ADR-0020 (previews, joining); the Wave 4-0 contracts, schemas and routes |
| P2-42 | Gemini 4 Neon | `d94134a` | The context pack and intent briefing in the prompt, fenced, within the profile's budget |
| P2-45 | GPT-6.2 Sol | `d8121c3` | 2d(1) end to end through `factory up`: best of three, partitions merged by the git integrator with the gates re-run, a conflict, a restart |
| P2-44 | Haiku 5.5 | `66d3669`, `b2bba36` | The weekly findings report (one per window, blobs, `findings.reported`), Insights by group, `LedgerEntry.groups` from `run.created.groups` |
| P2-46 | GPT-6.2 Sol | `4e8b702` | Profiles resolved at the coordinator (`ProfileArchive`, `AgentStageRequest.resources`); context carried on the request |
| P2-41 | GPT-6.2 Sol | `232c5dc` | Preview ports for Docker, SSH and local; the preview gate; the five worker routes; guidance turns; the session ring |
| P2-47 | GPT-6.2 Astra | `7d09cfd` | The team policy domain, `factory team policy`, the Wave 4 server routes |
| P2-43 | Sonnet 5.5 | `f5fb17f` | The web app for 2d: fanout branches, the Sandbox tab, spawn, budgets, the findings report, team policy, Insights by group |
| P2-40a | Opus 5.5 | `141d976` | Floors at compile, `validate --team-policy`, the budget book, admission in the start transaction, the stale-pin resubmit, profile selection, `allow` and `never_auto` at run time |
| P2-48 | Opus 5.5 | `ddb3b18` | Wiring, part 1: findings, previews, profile resources, the policy domain and routes, admission, one live-session ring |
| P2-40b | Fable 5.2 | `f67d77f` | Spawn, path reservations, live guidance and previews at the coordinator, the run-action parser |
| P2-49 | Opus 5.5 | `1e9768d`, `a06d4b4` | Wiring, part 2: reservations, preview ranges, tailnet names, context paths, the `factory/tasks` JSON output, run-summary fields, `explain` floors |
| P2-50 | Opus 5.5 | `644f8a0` | The Wave 4 red team: 54 attacks on previews, guidance, budgets and policy, and spawn |

**The lead's commits.**
- **Contracts and schemas:**
  - `0111b0a`: `run.created.groups`;
  - `93e597c`: `budget.reserved.override.passed`;
  - `a2276bb`: the dispatcher's and scheduler's `sessions` option;
  - `6e40feb`: harness and model are literal, spawn `inputs` reserved;
  - `cb7bbdf`: `budget.reserved.groups`;
  - `dae3063`: `LeaseRenewal.ttlMs`;
  - `a06d4b4`: `BlockedInfo.paths`, P2-49's, taken.
- **Wiring and fixes:**
  - `2cbd412`: request options through the dispatcher, and `failRequest`'s `retryable`;
  - `d01d4db`: the resource catalog isn't read as configuration;
  - `5e2d33c`: `factory worker`'s Docker preflight;
  - `7a203bb`: the request names the checked model; a policy write refuses an unmatchable `never_auto` path;
  - `8fce595`: `factory up` logs a built-in left out under policy.
  - `8741a83`: the secret guard also matches each secret's non-ASCII-escaped spellings (P2-R1d).
- **Docs:** `d2f53bc` (the README for Phase 2); `62557f7` (ADR-0014 and ADR-0018: a lease ends at its reservation's deadline).
- **Taken from P2-F77's proposal branch:** core's `Domain.leasesRead`, and the engine loading earlier task lists.

**Reviews, re-checks and fix rounds.**
- **P2-R2** (Fable 5.2, at `d01d4db`), on the GPT- and Gemini-written code: 2 high, 4 medium, 13 low; hold 2d(5).
- **P2-R1** (GPT-6.2 Astra, at `f67d77f`), on the Claude-written code: 6 high, 8 medium, 5 low; hold 2d, (6) failing.
- **P2-R3** (Gemini 4 Neon, at `f67d77f`), the whole of Phase 2 (credentials, contracts, promises): 3 high, 6 medium, 6 low.
- **P2-50,** the red team: 3 of 54 attacks succeeded, RT4-01 to RT4-03 (`packages/redteam/README.md`, "Phase 2, Wave 4").

| Fix | Model | Merge | Findings |
|---|---|---|---|
| P2-F73 | GPT-6.2 Sol | `aea65d1` | R2 H1, H2, M1, M3, L1–L5 |
| P2-F74 | Sonnet 5.5 | `1032f4d` | R2 M2, M4, L6, L7 |
| P2-F75 | GPT-6.2 Astra | `eaaf4d1` | R2 L8–L12 |
| P2-F76 | Opus 5.5 | `4eb0bce` | R1 H1–H6, M1, M5, M8, L1, L3, L4 |
| P2-F77 | Fable 5.2 | `381d523` | R1 M2, M3, M4, M7 |
| P2-F78 | Sonnet 5.5 | `636440b` | R1 M6, L2 |
| P2-F79 | GPT-6.2 Sol | `5e10e5c` | R3 M1, M3, M4, M6, L1–L4 |
| P2-F80 | Opus 5.5 | `92e6042` | R1b 1, 4, 5 |
| P2-F81 | Fable 5.2 | `a760254` | R1b 2, 3, 6 |
| P2-F82 | Opus 5.5 | `e2801e5` | RT4-01 to RT4-03; a refused built-in left out under policy |
| P2-F83 | Opus 5.5 | `4252e3e` | R1c 2 (a waiver's credit across passes), R1c 5 (JSON-escaped secrets) |

| Re-check | At | Verdict |
|---|---|---|
| P2-R2b (Fable 5.2), the GPT-written fixes | `7a203bb` | Go for 2d: 22 of 22 fixed, no new High or Medium. The Linux cross-uid preview test runs only in CI |
| P2-R1b (GPT-6.2 Astra), the Claude-written fixes | `7a203bb` | No-go: 28 checked, 2 new highs and 4 mediums. Fixed in P2-F80 and P2-F81 |
| P2-R1c (GPT-6.2 Astra), the last round | `8fce595` | No-go: 1 high, 4 medium. Two are reachable on a fresh install (a waiver's credit across passes; a JSON-escaped secret), fixed in P2-F83. Three need a store from an unreleased Wave 4 build, and are accepted as upgrade limits (below) |
| P2-R1d (GPT-6.2 Astra), P2-F83's two fixes | `4252e3e` | Both fixed, and their tests fail without them. One new medium: a secret written by a serializer that escapes non-ASCII (Python's `json`) wasn't recognised. Fixed by lead `8741a83`, whose test fails without it |

**Behaviour changes.**
- **Budgets:**
  - admission is on in every `factory up`, so `factory.yaml`'s budgets are enforced (`factory init`'s template sets $50 a day);
  - a refused run is created and blocked `budget_exceeded`, with what to change; the window's owner can start it over budget with a reason;
  - an upgraded store rebuilds its budget book from the log once (a versioned core projection).
- **Team policy:**
  - on a team coordinator only;
  - `factory team policy set` needs `--expect <version>`;
  - a built-in workflow the policy refuses is left out with a warning, and submits naming it are refused;
  - a stage with no model is checked against its harness's default.
- **Gates and approvals:**
  - a required gate kind must have its own result on the exact change applied;
  - a guarded effector needs a person's approval;
  - `never_auto` paths are checked on every bound change.
- **Leases:** a lease that holds path reservations ends in core at the reservation's last confirmed deadline (ADR-0014, ADR-0018).
- **Previews:**
  - served only while the attempt's lease lives;
  - the gate checks `Host` and strips the factory's cookie;
  - `local` previews in solo mode only;
  - Docker previews run the pinned gateway image with `--pull never`;
  - `factory worker` refuses non-loopback plain HTTP for `--relay` and `--model-proxy`, and refuses HTTPS worker tokens.
- **Guidance:** only to an attempt with a live lease, and to every running branch of a fanout.
- **Spawn:**
  - a child is created only as its parent's plan gives it;
  - a request whose dedupe key starts with `spawn:` needs `spawn`.
- **Context:**
  - agent-written records are marked line by line;
  - seeds and related records follow scope and `include`;
  - the `params.paths`, `params.seeds` and `params.contextSeeds` names are gone.
- **The secret guard** redacts keys as well as values, and Slack, Linear and Tailscale shapes.

**Needs the owner.**
- **The 2d live checks:**
  - a fanout of three with real harnesses;
  - spawn with dependencies;
  - a profile from the git catalog;
  - a preview on two machines on a tailnet: the tailnet policy must let people reach the preview ports, 7400–7449. Docker Desktop needs the pinned preview gateway image pulled by hand. Vite needs `server.allowedHosts` to list the worker's name;
  - group budgets under two concurrent starts;
  - the weekly report.
- **Decisions, with the defaults in use:**
  - a team-wide budget total (built, off by default);
  - a live kill switch for a withdrawn model (none: runs keep their policy);
  - whether sending guidance excludes the sender from approving (it doesn't);
  - previews during review (Phase 3);
  - a per-branch guidance selector (guidance goes to every branch).
- **Open questions:**
  - built-ins compiled even when unused: P2-F82 leaves a refused one out rather than compiling built-ins only when used;
  - an advisory or waived `error` doesn't satisfy a required gate kind (strict).

**Upgrade limits (accepted, P2-R1c 1, 3 and 4).** None is reachable from `main` (Wave 3), where no run has a team-policy pin and nothing reserves paths. Nothing from Wave 4 is published. Before moving between Wave 4 builds, drain running work: let runs finish or cancel them.
- A model-proxy account restored from a build before P2-F81 keeps the scope of its first mint, even when that's outside the run's pinned policy.
- A lease row from before P2-F81 has no reservation `limit`, so after a restart a path-backed fence can outlive its reservation until its next renewal.
- A run projection from before P2-F80 has no producer map. A qualified reference to the second of two equal-content producers falls back to the old lookup, and that run's replay comparison differs.

**Accepted lows.**
- R2b: an unread session stream can hold live events past the ring's 16 MiB cap; an interrupt waits a turn for each earlier queued item.
- R3 L5: unused exports and reserved schema fields. The v1beta1 freeze marks them reserved or removes them.
- A briefing capped at 10 holders can't say how many it left out.
- An older retried reservation can't recover an owning group that had no limit then.
- A run account already in the model proxy's ledger keeps the scope of its first mint.
- The web session client may retry a 204 until the run detail shows the attempt ended.
- Agent-stage `inputs` ignore a `<stage>.` qualifier. Effects refuse one at compile, so no policy check is skipped.

**Deferred.**
- `up-model-proxy`'s `workflowModels` restricted by policy as defence in depth.
- `engine.prepare` describing every change an open approval binds (today one unknown after a restart goes to a person).
- A structured key-conflict error from `coreSource.append`.
- The `worker.ts` renewal refresh for cached preview viewers.

### Wave 5 (integrated into `phase-2/wave-5`, 2026-11-29)

**Who did what (the owner's rule for this wave).** GPT-6.2 Sol and Astra built every task and every fix round. Claude and Gemini 4 Neon guided and monitored:
- the lead (Opus 5.5) wrote the briefs and the Wave 5-0 contracts, read each task's plan, steered, decided, and integrated;
- Neon reviewed the two exit suites' plans (P2-G1) and reviewed code (P2-R5b, P2-R5d);
- Claude Fable 5.2 reviewed code (P2-R5a, P2-R5e, P2-R5f), and Claude Sonnet 5.5 reviewed the docs against the code (P2-R5c, P2-R5c2).

**One task stopped under its brief's refusal rule.** P2-52 (Astra) declined to reproduce a credential-disclosure path as a test. Its tests were kept. The rest went to two tasks worded as defensive work: P2-52b (the matrix) and P2-F84 (the fix).

| Task | Model | Merge | What it built |
|---|---|---|---|
| Wave 5-0 | lead | `1be18ea` | `AttemptBriefing.omitted`; `runSession` ends with `event: end` (`SESSION_STREAM_END`) |
| P2-51, 51b–51f | GPT-6.2 Sol | `d9fb8df`, `d3149ad`, `d16e6bc`, `fce7e5f`, `3ade823`, `75d5e8b` | CI: four Vitest and three Bun shards; Go warmed before tests; the Docker and SSH files serial in the sandbox job only; MCP suites in the sandbox job; the red team on both runners; `test-shards-check.ts` with a reviewed exemption list |
| P2-52, P2-52b | GPT-6.2 Astra, Sol | `0f9398d` | The credential custody matrix (`docs/phase-2/exit-credentials.md`) and its boundary tests |
| P2-53 | GPT-6.2 Sol | `515d94a` | The recovery matrix (`docs/phase-2/exit-recovery.md`) and five process-level suites, with findings EXIT-R1 to EXIT-R3 |
| P2-54 | GPT-6.2 Sol | `5014756` | `docs/team-quickstart.md`, `docs/runbooks/` (restart, worker offline, upgrade, backups), and their doc test |
| P2-55 | GPT-6.2 Astra | `2ace761` | Model grants checked against the pinned policy's harnesses; restored accounts re-scoped; preview admissions refreshed on renewal |
| P2-56 | GPT-6.2 Sol | `4dc3e54` | A structured append error; `engine.prepare` describing every bound change; qualified agent-stage inputs |
| P2-57 | GPT-6.2 Astra | `5bc8be5` | A stalled subscriber's queue capped; an interrupt carrying queued guidance; the briefing's `omitted`; `event: end` on the server and the web client |
| P2-58 | GPT-6.2 Sol | `104461c` | `CHANGELOG.md`'s Unreleased (0.2.0) draft, `docs/design-partners.md`, README links |

| Fix | Model | Merge | Findings |
|---|---|---|---|
| P2-F84 | Sol | `ea36675` | P2-G1: structured outputs redacted after parsing; the `whsec_` shape; the judge proxy loopback or HTTPS |
| P2-F85 | Astra | `12ece19` | P2-52b: people's and clients' text scrubbed before prompts and the log (context, briefing, work item, guidance, blackboard notes) |
| P2-F86 | Sol | `9fead4e` | R5c H1 (`--git-port`), M1–M3, L1–L10; the doc test checks `factory-net` lines |
| P2-F87 | Sol | `3c8fad9` | The restart tests' lease outlives a slow restart |
| P2-F88 | Astra | `d50f8be` | R5b M1, L1 |
| P2-F89 | Astra | `339c578` | R5b M2, M3, L2, L3 |
| P2-F90 | Sol | `3f5cd3b` | EXIT-R1, EXIT-R2: Slack posts as lookup effects with the two-minute hold; a durable card update |
| P2-F91 | Astra | `6a11edc` | EXIT-R3: check-run publication as a durable job |
| P2-F92 | Sol | `fab5fa6` | R5a M1, L3–L7 |
| P2-F93 | Sol | `4a4b52c` | R5a L8, L9 |
| P2-F94 | Sol | `b4f8397` | R5a L10, L11 |
| P2-F95 | Sol | `ab53849` | The matrix cites files, test names and source fragments, not line numbers |
| P2-F96 | Astra | `d287bce` | R5d L1–L4 |
| P2-F97 | Astra | `d4af348` | R5d L5 |
| P2-F98 | Sol | `b272af0` | The lead's narrowing of P2-F93 (the Phase 1 red team had failed on CI) |
| P2-F99 | Astra | `c494a70` | R5e M2, as EXIT-R4: the intake rejection reply made durable |
| P2-F100 | Sol | `375a05c` | R5e M1, L1–L5 |
| P2-F101 | Astra | `ae1546a` | R5f L1, L2: an undeliverable intake reply stops after a day; a delivered reply's row is cleared |
| P2-F102 | Sol | `131084b` | The gated SSH preview case, never green since P2-41. The fixture's sshd refused the preview's local forward. Now permitted to one loopback port, and run in the sandbox job |

**Reviews.**

| Review | Model | At | Verdict |
|---|---|---|---|
| P2-G1, plan guidance | Gemini 4 Neon | `1be18ea` | The leads P2-52 and P2-53 then confirmed: redaction before parsing, Slack posts at least once |
| P2-R5b | Gemini 4 Neon | `5bc8be5` | No-go: 3 medium, 3 low. Fixed in P2-F88, P2-F89 |
| P2-R5c, the docs | Claude Sonnet 5.5 | `5014756` | Not ready: 1 high, 3 medium, 10 low. Fixed in P2-F86 |
| P2-R5c2 | Claude Sonnet 5.5 | `9fead4e` | Ready for a design partner |
| P2-R5a | Claude Fable 5.2 | `4dc3e54` | Go for CI, P2-F84 and P2-56; no-go for the credential evidence (1 medium, 11 low). Fixed in P2-F92 to F94, P2-51d, 51e |
| P2-R5d | Gemini 4 Neon | `3f5cd3b` | Go: 0 high, 0 medium, 5 low. Fixed in P2-F96, P2-F97 |
| P2-R5e | Claude Fable 5.2 | `3f5cd3b` | Go for CI and P2-F87; no-go for the recovery evidence (1 high, 2 medium, 9 low). Fixed in P2-F95, P2-F99, P2-F100, P2-51f |
| P2-R5f, the last re-check | Claude Fable 5.2 | `c494a70` | Go for the exit evidence (recovery and credentials): 0 high, 0 medium, 4 low. Two fixed in P2-F101; two accepted (below) |

**The lead's decisions.**
- **EXIT-R1 to EXIT-R4 are fixed to meet ADR-0018,** not written into it as exceptions: Slack posts are lookup effects, the vote's card update is durable, a check run is a durable job, and the intake rejection reply is held and looked up.
- **A credential in an agent's structured output** (P2-F93, narrowed by P2-F98): free text (summaries, titles, bodies, question prose) is stored redacted; keys and fields the factory acts on (ids, enums, `duplicateOf`, `params`, `dependsOn`, question choices) go back to the agent for correction.
- **A qualified agent-stage input** must name an earlier stage, as a spawn's `from` does (P2-F94).
- **The coordinator's credential registry** holds at most 1,024 live git tokens. A live one is never evicted. In team mode a new one at the cap is a retryable refusal, with one warning. In solo mode the in-process attempt can fail with `credential_unavailable` after its infrastructure retry, a documented limit.
- **The restart-time shape rule** recognizes factory-net's git session URLs (loopback and Docker hosts, a `gs:` path, a 43-character secret). A custom proxy URL of another form is recognized only while the issuing process lives.
- **The CI job matrix:** Docker and SSH test files run serially, in the sandbox job only, on both runners. The shards exclude them.

**CI on GitHub's runners (PR #23).**
- **Run 3** (`3ade823`, all green): Vitest 5m16s, 9m00s, 6m05s and 11m48s; Bun 4m32s, 9m52s and 6m37s; the sandbox job 12m16s of 40; the red team 9m23s.
- Wave 4's Node job had taken 23m45s of 25, and its sandbox job 34m35s of 40.
- **Runs 1, 2, 4 and 5 failed** on what the fix rounds then fixed:
  - a cold Go build inside a 120 s hook;
  - Docker contention in the parallel sandbox job;
  - a stale line anchor in the matrix;
  - the Phase 1 red team after P2-F93.
- **Run 7** (`c494a70`, the final head, all green):
  - Vitest 5m11s, 8m19s, 4m46s and 10m52s, at most 43% of 25 minutes;
  - Bun 5m23s, 8m59s and 7m32s;
  - the sandbox job 12m35s of 40;
  - the red team 10m17s on Vitest and 9m08s on Bun;
  - the gateway stack 6m15s; Postgres 2m59s.

**Behaviour changes.**
- **Slack:**
  - every post carries a delivery key in its metadata;
  - after a crash, a delivery that may have been sent is held two minutes, looked up in the channel's history, and posted only if absent;
  - a lookup that can't be settled is held for a person.
  - **The Slack app needs `channels:history`, `groups:history` and `im:history`:** reinstall existing apps.
- **Check runs** are a durable job (`check-publications.json`), retried with backoff for a day, then recorded as `effect.failed` on stream `check-publications`.
- **The intake rejection reply** is durable (`up-intake-replies.ts`), with the same hold and marker lookup.
- **Credentials:**
  - the coordinator scrubs the context pack and briefing;
  - workers redact credential shapes in the work item, context, briefing and live guidance;
  - blackboard notes are scrubbed before they're stored;
  - a fallback commit message uses the scrubbed title;
  - the secret guard knows Standard Webhooks secrets (`whsec_…`);
  - the judge's proxy URL must be HTTPS, or loopback with an explicit port.
- **Sessions:**
  - the live session stream ends with `event: end`, and a 503 during shutdown;
  - an interrupt delivers every queued item up to the last interrupt in one turn;
  - a stalled viewer's queue is capped at 1,000 events and 16 MiB.
- **Previews:** an open preview WebSocket is closed when its viewer is revoked, at the next renewal.
- **Model proxy:** grants and restored accounts follow the run's pinned policy, harnesses included.
- **Engine:**
  - a failed describe of a bound change is retried after 30 s;
  - qualified agent-stage inputs read the named earlier stage's output.

**Needs the owner.**
- **Reinstall the Slack app** with the three history scopes.
- **An SSH VM that serves previews** needs `AllowTcpForwarding yes` with `PermitOpen 127.0.0.1:<port>` for each preview port (ADR-0012).
- **Fill in** the design-partner guide's contact channel.
- **The live checks** that Wave 5's fixtures can't stand in for:
  - two machines on a tailnet: a direct argv and env scan of a worker host, and physical isolation;
  - the hosted Tailscale OAuth enrollment;
  - provider commit latency;
  - a live Slack history lookup;
  - the release, cold image pulls on GitHub's runners.
- **The decisions still on defaults,** from Wave 4's list.

**Accepted lows and limits.**
- In solo mode, saturating the 1,024-token registry can fail an attempt (see above).
- A note written after a restart, carrying a lease URL of a custom (non-factory-net) form issued before it, is not recognized by value.
- **P2-R5f L3:** `profile`, `labels`, `dependsOn` and `id` in a structured output are sent back by default (not listed as prose), but no shipped test pins each one.
- **P2-R5f L4:** the shard check recognizes one spelling of each environment gate.
- P2-R5c2's cosmetic low: `docs/team-quickstart.md` lacks a period after the installation id link.

**The lead's serial run, at `c494a70`.** Every CI suite, one at a time, all passed:
- the full check: Vitest 4,885 tests, and Bun;
- `typecheck:ci`, the shard check, actionlint, the secret scan, the web build, licences, DCO;
- factory-net, cel-wasm, the binary smoke test;
- store-postgres;
- the sandbox suite: 189 tests on each runner;
- the gateway stack;
- the red team on Vitest and on Bun;
- the MCP gateway;
- packaging, the release build and its smoke test.

The one exception was the gated SSH preview case, `SF_P2_41_SSH_PREVIEW`, which timed out at 60 s. P2-F102 found that the fixture's sshd refused the preview's local forward. The case now passes, and it runs in the sandbox job. ADR-0012 now lets operators permit local forwards to the preview ports only.
