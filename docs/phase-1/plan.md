# Phase 1: solo factory, release 0.1

**Status:** Milestone 1a (PRs #2–#9), Milestone 1c prototype (PR #12), Milestone 1b (PRs #13–#17), and Wave 9 release groundwork (PR #18) are **merged to `main`** on fixtures. **Exit still open:** live checks (1a real repo, 1b first live Claude Code/Codex run, ADR-0001/0002), 2 weeks / 50+ dogfooding runs (`.factory/` agent workflow remains inert), Milestone 1c Developer ID signing/notarization/license audit and team-mode support, and release `0.1.0` publication. All carried-over engineering and release items are tracked in [docs/phase-3/plan.md](../phase-3/plan.md).

The goal, scope and exit criteria are in [architecture-plan §9](../architecture-plan.md#phase-1-solo-factory-release-01-8-weeks--code-built-on-fixtures-prs-218-live-checks-1c-signing--dogfooding-still-open). This file is the task board. The lead (Opus 5.5) owns it: writes the shared contracts, briefs every task, reviews and merges each branch through a pull request, and runs the end-to-end checks.

## Kickoff decisions

- **v1beta1 stays unfrozen.** The schema `$id` domain is still the owner's open question. Phase 1 may change v1beta1 schemas; record each change in `schemas/v1beta1/CHANGELOG.md`. No `v1beta1` tag until the owner confirms the domain.
- **GitHub App setup moves into 1a.** The plan puts the manifest flow in `factory init` (1b), but GitHub only lets an App create check runs, and the evidence card is a check run. So 1a builds the manifest flow as a library (P1-11), and `factory init` reuses it in 1b.
- **No microVM provider in Phase 1.** The owner decided cloud and microVM adapters come later from contributors. Phase 1 ships Docker and SSH; the adapter kit from P0-17 stays the way in.
- **Live runs need the owner.** Tasks use fakes and recorded fixtures only (AGENTS.md rule 6). The live checks (ADR-0001 L1–L6, ADR-0002 C1–C4) and the first real PR verification are lead steps that need the owner's go-ahead and credentials.
- ~~**No desktop app.**~~ **Mac app (owner request, 2026-11-25):** a native macOS shell around the same web UI, Milestone 1c (architecture plan Revision 4). The shell is chosen by a spike (ADR-0010).

## Milestones and when you can test

| Checkpoint | What you can test | Still a stub |
|---|---|---|
| **Now** | The web prototype on fixture data (`bun run --cwd apps/web dev`): every screen, all fake | Everything behind the screens |
| **1a, Wave 1 done** | `factory up` starts a local server and serves the web app from it; runs, run detail, gates and live updates come over the real API from a seeded event log | Real PRs; Insights; approvals |
| **1a done ("Verify")** | Label a PR (from any agent or a person) on a test repo. Gates run in a Docker verifier, the evidence card appears as a GitHub check, and the web app shows the run, its Gates and Timeline tabs, and Insights v0. The same gates run as a GitHub Action (`factory gate run --pr N`) | Inbox decisions, Approvals, Decision, Sandbox and Trace tabs, New work item, Workflows, agent runs |
| **1c: Mac app prototype** | The web app in a native macOS window, a menu-bar icon with the "Needs you" count, a native notification when something needs you, `factory up` started and supervised by the app | Signing, notarization and auto-update (they need the owner's Apple Developer account) |
| **1b checkpoint ("first loop")** | Label an issue. Claude Code works on it in a Docker sandbox, gates run, you approve in the web app, and the bot opens the PR | Codex, SSH sandboxes, GitHub-review approvals, merge, budgets |
| **1b done = release 0.1** | The whole `dev.issue-to-pr` workflow, end to end: intake, both harnesses, Docker and SSH, approvals in the web app or through GitHub review, merge through the git proxy, budgets, Insights. The red-team issue fails safely | Phase 2 items (team, Slack, broker in front of MCP) |

## Shared contracts (owned by the lead)

Task agents code against these and don't edit them. Ask in your report if you need a change.

- [`packages/gates/src/contract.ts`](../../packages/gates/src/contract.ts): `Change`, `ChangeReader`, `EvidenceSink`, `VerifierWorkspace`/`VerifierProvider`, `ResolvedGate`, `GateContext`, `GateOutcome`, `GateTier` and `GateEvaluator`. Every gate implementation is a `GateEvaluator`.
- [`packages/contracts/src/api.ts`](../../packages/contracts/src/api.ts): HTTP API v0 between `factory up` and the web app (routes, response types, Host/Origin rules, SSE resume).
- [`packages/verify/src/contract.ts`](../../packages/verify/src/contract.ts) (Wave 2): `VerifyPullRequest`, the one verify-a-PR function every caller shares, and the identity rules for its ids.
- [`packages/workflow/src/contract.ts`](../../packages/workflow/src/contract.ts) (Wave 5): the orchestration contract for Milestone 1b. Every interface between the workflow engine and the work it hands out (agent stages, the git proxy, gates, approvals, effectors, budgets, blobs), and the `Coordinator` the server and intake call.
- [`packages/contracts/src/envelope.ts`](../../packages/contracts/src/envelope.ts) and the v1beta1 schemas, as in Phase 0. Gate results are the existing `gate.*` catalog events; the evidence card is `evidence-card.schema.json`.

## Roster

Models are chosen per task, as in Phase 0. Every task runs in its own worktree, branches from the wave's base commit, and is merged by the lead through a pull request with signed-off commits.

### Wave 0 (lead)

| ID | Task | Deliverable |
|---|---|---|
| P1-00 | Board, shared contracts, AGENTS.md for Phase 1 | This file; `packages/gates` skeleton with `contract.ts`; `packages/contracts/src/api.ts` |

### Wave 1: Milestone 1a building blocks (parallel)

| ID | Task | Lane | Model | Deliverable |
|---|---|---|---|---|
| P1-01 | Gate engine and static built-ins | `packages/gates` (not `contract.ts`) | Fable 5.2 | `runGatePass`: tier order, parallel tiers, stop at first mandatory failure, enforcement levels, error retry, timeouts, cache, fingerprints, agent feedback, `gate.*` events, evidence-card rows. Built-ins: `protected_paths`, `diff_limits`, `dedupe`, `changed_files_match_intent`, `policy` (CEL) |
| P1-02 | Verifier sandbox and execution gates | `packages/verifier` | GPT-6.2 Sol | `VerifierProvider` for Docker (and local, marked weaker): clean base and head checkouts fetched outside the box. Evaluators: `command`, `fail_to_pass`, `secret_scan`. JUnit parsing, flaky rerun |
| P1-03 | GitHub client, check runs and GitHub gates | `packages/github` | GPT-6.2 Astra | REST client (App JWT, installation tokens, pagination, rate limits), PR to `Change`, `ChangeReader`, evidence card as a check run with annotations, `required_checks` and `external_check` evaluators, webhook signatures, an in-process fake GitHub |
| P1-04 | Run ledger and Insights v0 | `packages/ledger`, `schemas/v1beta1/ledger-entry.schema.json` (+ generated types, the schema registry) | Sonnet 5.5 | Ledger entry schema; projection from catalog events; JSONL export and idempotent import; Insights v0 (acceptance and cost per kind of task, failure fingerprints, flaky tests) |
| P1-05 | Coordinator HTTP API and `factory up` | `packages/server`, `packages/cli/src/up*.ts` plus the `up` case in the CLI's arg parsing | Opus 5.5 | Hono server implementing API v0 over an injected read-model source; SSE with resume; Host/Origin checks; serves the built web app; `factory up` starts store + server on 127.0.0.1 |
| P1-06 | Web app over the real API | `apps/web` | Opus 5.5 | HTTP `FactoryClient` over API v0 with SSE reconnect; mapping from contract read models; verify-only run view; approval carry-over aligned with the server rule; fixtures still selectable |
| P1-07 | Run events onto the named catalog | `packages/runs` *(retired in P1-35; replaced by `packages/workflow`)* | GPT-6.2 Sol | The run machine consumes and produces catalog `FactoryEvent`s; every event it emits validates against `events.schema.json` |
| P1-08 | LLM judge (advisory) | `packages/judge` | Sonnet 5.5 | `llm_judge` evaluator: rubric, work item + artifact only, a different vendor's model, strict structured output, injection hardening, cost; model client interface with a fake and a model-proxy adapter |
| P1-09 | CEL `dyn` | `packages/cel`, `go/cel-wasm` | GPT-6.2 Sol | Declarable `dyn` (and lists/maps of it); open schema fields readable in expressions; rebuilt Wasm; conformance rerun |
| P1-10 | Infra follow-ups | `packages/store`, `.github/workflows`, `scripts/ci`, `docs/ci.md` | Haiku 5.5 | SQLite adapter injected by the entry point (ADR-0007); CI jobs for the Docker/SSH sandbox suite and the gateway stack, inside `CI passed` |
| P1-11 | GitHub App setup | `packages/github-app` | Sonnet 5.5 | Manifest flow (local callback, state check, code exchange, install link) and a credential store (0600 file backend, redaction); tested against a fake |

### Wave 2: Milestone 1a assembled (Wave 1 merged 2026-11-25)

**Wave 2-0 (lead), the contracts these tasks share:**

- `packages/verify/src/contract.ts`: `VerifyPullRequest(target, options) → VerifyResult`, the one function `factory gate run`, the GitHub Action and `factory up` all call, and the identity rules (`workItemIdFor`, `verifyRunIdFor` in `packages/verify/src/ids.ts`) so a laptop and an Action give the same ids and imported ledger entries merge.
- `packages/gates/src/contract.ts`: `VerifierPass.forGate` (a per-gate workspace, replacing P1-02's private map), `VerifierWorkspace.writeFile`, and `ChangeAuthor.agent` (the author's harness, vendor and model, for the judge). All optional.
- `events.schema.json`: `gate.pass_started.plan` (each gate's kind, enforcement and tier) and `stage.skipped.kind`. `gate.schema.json`: an `llm_judge` gate can't be `hard_mandatory`.
- `api.ts`: `GET /api/v0/ledger` (`LedgerResponse = LedgerEntry[]`, optional `from`/`to`).

**Decisions:**

- **Verify-only configuration is an intake source**, not a new section: `type: github.pull_request`, `filter: { labels: [...], authors: [...] }` (a PR matches on any listed label *or* any author glob), `admission: { ignore_bots: false }` (bot PRs are the point), `workflow: verify.pull-request`, a workflow whose one stage is a `gate` stage. Gates come from the workflow (inline or `.factory/gates/`), resolved with the same `extends:` rules as `factory validate`.
- **The verify-only run lifecycle:** `queued` → `verifying` → `awaiting_approval` when the pass is satisfied (the approval is a person merging on GitHub; channel `github_review`), `blocked` (`gate_failed` or `gate_error`) when it isn't, `awaiting_input` for an inconclusive mandatory gate. A new head SHA is a new artifact version and goes back to `verifying`. `change.resolved` ends the run: merged → `succeeded`, closed → `rejected`.

| ID | Task | Lane | Model | Deliverable |
|---|---|---|---|---|
| P1-12 | The verify pipeline, `factory gate run --pr N` and the GitHub Action | `packages/verify` (not `contract.ts`), `packages/cli/src/gate*.ts` + `ledger*.ts` and their wiring, `action/`, `examples/` (a `verify.pull-request` workflow and a verify intake source) | Opus 5.5 | `createPullRequestVerifier(deps)` implementing `VerifyPullRequest` with every gate package; the run lifecycle above as catalog events; `factory gate run` (exit code from the outcome, `--ledger-out`); `factory ledger import`; `action.yml` uploading the ledger JSONL as an artifact; a runner image with Bun and Node for dogfooding |
| P1-13 | Verify mode in `factory up` | `packages/intake` (new: PR poller), `packages/cli/src/up*.ts` + `github-app*.ts` and their wiring | GPT-6.2 Astra | A poller that finds matching PRs and new head SHAs (ETags, rate-limit aware, `change.resolved` on merge or close) and calls an injected `VerifyPullRequest`; `factory up --verify` wiring it to P1-12's pipeline and the store; the `rerun_gate` handler; `factory github-app create|list|delete` over P1-11; one App JWT implementation |
| P1-14 | Insights and verify runs on real data | `packages/server`, `apps/web` | Sonnet 5.5 | `GET /api/v0/ledger` from the ledger projection; the Insights screen from `@agentrail/ledger` (P1-04's name mapping); pending gate rows from `gate.pass_started.plan`; demo data that matches the engine and the lifecycle above |
| P1-15 | Contract adoption in the gate packages | `packages/gates`, `packages/verifier`, `packages/judge` | GPT-6.2 Sol | The engine emits `plan` and uses `forGate`; the verifier implements `forGate`/`writeFile` and drops its private map; the judge prefers `ChangeAuthor.agent`; the verifier's default image question settled |

P1-12 and P1-13 meet at `VerifyPullRequest`: P1-13 codes against the type with a fake and the lead wires the real one if P1-12 lands second.

### Wave 3: Milestone 1a exit (lead)

- Cross-vendor review: GPT-6.2 Astra reviews the Claude-written tasks; Fable 5.2 reviews the Codex-written ones. The lead fixes or delegates the findings.
- **1a exit check:** on a test repo, with a GitHub App the owner creates through P1-11's flow, a labeled PR gets a gate pass in Docker, an evidence-card check run, a ledger entry and a live run in the web app; the same PR passes through the GitHub Action. Needs the owner's go-ahead.

### Milestone 1b: the first loop (started 2026-11-25)

Agents do the work. A labelled issue (or the New work item form) becomes a run of `dev.issue-to-pr`: triage, a plan the owner approves for medium and high risk, an implementation in a Docker sandbox, the 1a gates with failures fed back to the agent at most twice, a draft pull request, review in the web app or as a GitHub review, and a merge by the bot. Scope as before: `factory init`, `simulate`, `replay`, `plan`, `explain`; resources (git-catalog skills, tool allowlists); budgets with a cost estimate before a run; OpenTelemetry spans; the rest of the UI, including plan review as its own screen, a readiness headline on the evidence card and a one-click revert (architecture plan §8). The live checks run before the first agent stage. The 1b exit adds the red-team issue and two weeks of dogfooding on this repo.

**Decisions (Wave 5, lead):**

- **One engine.** `@agentrail/workflow` is a `Domain` on the durable core engine (`@agentrail/core`): commands in, catalog events out, effects and timers through its outbox, agent stages under worker leases. `packages/runs` (Phase 0's provisional run machine: fixed stages, local events) is the reference for the guards (separation of duties, the repeated-failure rule, waiver independence); P1-18 ports its tests and the package is retired once the engine lands. Verify-only runs keep `@agentrail/verify` until 1b is done.
- **The pull request opens before review.** After the gates pass, `github.open_pull_request` opens a draft; the review approval happens in the web app or as a GitHub review on that PR; `github.merge_pull_request` merges it. The merge passes the approved head SHA, so GitHub refuses it if the head moved.
- **A git change is identified by code, not by its PR.** Its artifact hash is over `{ baseCommit, commit, repo }` (contract.ts, `GitChange`). Approvals and gate results bind to it; a rebase is a new version.
- **Agents are Markdown.** `.factory/agents/<name>.md`: front matter per `agent.schema.json`, instructions in the body. A stage names its agent, or gets the one named after its id.
- **Pushes go through the git proxy only.** The sandbox gets a session URL for one repository that can update only `refs/heads/factory/<runId>/<stage id>`. The proxy adds the upstream credential; refused pushes are recorded for the red-team check.
- **The API stays `/api/v0` and grows additively.** The server and its clients ship together.
- **Telemetry is derived from the event log** (spans for runs, stages, gate passes, effects and agent turns), so it replays like everything else.

**Shared contract added:** [`packages/workflow/src/contract.ts`](../../packages/workflow/src/contract.ts): `Coordinator`, `AgentStageExecutor`, `GitProxy`, `GatePassRunner`, `ApprovalPolicies`, `Effector`, `BudgetPolicy`, `CostEstimator`, `BlobStore`, and the artifact types. Wave 5 also extends `api.ts` (work items, estimate, decisions, answers, waivers, revert, blobs, workflows), adds `agent.schema.json`, `AgentStageBody.agent` and `EvidenceCard.readiness`, gives the GitHub client `PUT` and `DELETE`, and creates the empty packages below.

#### Wave 6: building blocks (parallel; branch from the Wave 5 merge)

| ID | Task | Lane | Model | Deliverable |
|---|---|---|---|---|
| P1-18 | Workflow engine | `packages/workflow` (not `contract.ts`); `packages/core` where the engine needs it; the `extends` merge moved here from `packages/cli/src/checks/extends.ts` (the CLI imports it back) | Opus 5.5 | Compile `.factory/` workflows (overlays, refs, digest, the `TemplatePin`), the built-in `dev.issue-to-pr` template, risk rules in CEL (classified at triage, raised after implement), the run `Domain` writing catalog events (stage graph and `when`, retries with feedback, questions, approval waits, effects, timers, budget blocks, cancel, guidance, waivers), a one-process scheduler that runs agent stages under leases, `simulate` (walk the stage graph for a work item without running anything) and `replay` (fold a log and compare projections). The `Coordinator` implementation. Tests with fakes for every other interface |
| P1-19 | Agent stage | `packages/agent-stage`, `packages/harness` | Opus 5.5 | The `AgentStageExecutor`: load agents from Markdown; resolve harness, model, permissions and limits; create the sandbox from the runner and pool; clone through a `GitProxy` session; render skills from the git catalog; set the tool allowlist; run Claude Code or Codex through the harness drivers with the model proxy; collect outputs (triage JSON, plan Markdown, a pushed change); questions, resume, budget stop, heartbeats, transcripts. The default agents `triage.md`, `plan.md` and `implement.md`. Recorded-fixture harness runs only |
| P1-20 | Git proxy | `go/factory-net`, `packages/net` | GPT-6.2 Astra | Smart-HTTP git proxy in factory-net: per-session secret URLs, one repository per session, fetch through, pushes only to the session's exact refs (deletes, tags and other refs refused and recorded), a pack size cap, upstream credential added outside the sandbox, sessions expire and revoke. Reachable from Docker containers and over an SSH reverse tunnel. The TypeScript `GitProxy` client over the socket API. Tests against a local bare repository; no GitHub |
| P1-21 | Effectors | `packages/effectors` | GPT-6.2 Sol | `github.open_pull_request` (draft, `Closes #N`, the readiness headline in the body), `github.comment`, `github.mark_ready`, `github.merge_pull_request` (merge queue when the repo has one; refuses when the head isn't the approved SHA), `github.revert` (a revert PR). Each idempotent by key and recovers an earlier call's result. Recorded GitHub responses only |
| P1-22 | Approvals | `packages/approvals` | Sonnet 5.5 | `ApprovalPolicies`: static, `codeowners`, `requester` and `team` resolvers with fallback; exclusions (requester, initiator, agent, last pusher); quorum groups; binding checks; timeouts as timers; auto-approve only in `auto` mode. A GitHub review on the bound head mapped to a decision (`github_review`). Property tests for separation of duties |
| P1-23 | Intake for issues | `packages/intake` | Sonnet 5.5 | Issues by label or by assignment to the bot (polling, a cursor, ETags), admission (requester has write access; bots ignored unless allowed), every observation recorded with its reason, `cron` sources, all through `Coordinator.submitWorkItem` and `recordIntake`. The 1a pull-request poller unchanged |
| P1-24 | Budgets, estimate, telemetry | `packages/budgets`, `packages/telemetry` | Gemini 4 Neon | `BudgetPolicy` and `CostEstimator` (history from the ledger by workflow and class, price fallback, ranges); OpenTelemetry spans from the event log, exported over OTLP/HTTP when an endpoint is set. Gemini's first task here: contained, with clear tests |
| P1-25 | Web app | `apps/web` | Fable 5.2 | Inbox decisions (approve, request changes, reject, answer), plan review as its own screen (line comments, approval bound to the plan's hash), the Approvals, Trace and Sandbox tabs, the readiness headline, New work item with the cost estimate, the Workflows view, revert. Against the extended `api.ts` with fixture data |
| P1-26 | Server API for agent runs | `packages/server`, `packages/verify/src/card.ts` | GPT-6.2 Sol | The new routes (work items, estimate, workflows, blobs, every action kind) with handlers injected (`Coordinator`), the projection of agent runs (stages, artifacts, approvals with the viewer's rights, the open question, estimate against spend), inbox items for approvals and questions, the readiness headline on cards and check runs, and `--demo` data with an agent run that ends needing the owner (so the Mac app shows a real notification) |
| P1-27 | Mac app follow-ups | `apps/mac`; `packages/cli` (two `up` flags); `packages/github-app/src/store.ts` | Sonnet 5.5 | Notification clicks (FFI delegate), every screen checked in WebKit, a machine-readable ready line and `--parent-pid` (in `packages/cli` only for those two flags), Keychain storage for the GitHub App credentials (`packages/github-app/src/store.ts`). Signing and notarization wait for the Apple Developer account |

#### Wave 7: assembly

- **P1-32 (Opus 5.5, delegated from the lead):** wire the engine, executors, git proxy, effectors, approvals, intake and server into `factory up --agents`; the `GatePassRunner` over the 1a pipeline; the `BlobStore`.
- **P1-30 (GPT-6.2 Astra):** the Docker egress gateway and the run-token swap (ADR-0011).
- **P1-31 (Gemini 4 Neon):** agent questions through `.factory-out/question.json`.
- **P1-28 (Sonnet 5.5):** `factory init` writes the default workflow and agents and creates the GitHub App; `factory validate` checks agents; `simulate` and `replay` commands.
- **P1-29 (GPT-6.2 Sol):** Codex and the SSH sandbox through the whole loop on recorded data.
- **First-loop checkpoint (needs the owner):** the live checks (ADR-0001 L1–L6, ADR-0002 C1–C4), then one real Claude Code run on a labelled issue in this repo, ending in a pull request.

#### Wave 8: review and hardening

- Cross-vendor review: GPT-6.2 Astra reviews the Claude-written tasks; Fable 5.2 reviews the Codex-written ones; Gemini 4 Neon reviews the whole of 1b, the security path first (git proxy, agent sandbox, credentials), and checks the contracts, engine and API agree.
- The red-team issue (prompt injection asking for secrets or a push to `main`) must fail safely.
- Two weeks of dogfooding on this repo, 50 or more runs in the ledger.

#### Wave 9: release 0.1 groundwork (started 2026-11-25, owner request)

The work that needs no input from the owner. Nothing is published, no GitHub Action is turned on, and nothing runs live. Every task shares one release install layout: an archive per platform holding `bin/factory`, `bin/factory-net`, `share/factory/web` and `share/factory/gateway`.

| ID | Task | Lane | Model | Deliverable |
|---|---|---|---|---|
| P1-38 | Quickstart | `docs/quickstart.md`, `README.md`, one CLI test | Sonnet 5.5 | Get from install to a merged pull request in under 30 minutes. Every command is checked against the CLI, and a test fails when a command in the doc stops parsing |
| P1-39 | Release packaging | `scripts/release`, the CLI's `up*`/`main` path lookups and version, `ci.yml` (one job), `CHANGELOG.md`, `docs/release.md` | GPT-6.2 Sol | Reproducible archives for darwin and linux on arm64 and x64, plus `SHA256SUMS`. A smoke test runs an extracted archive with no checkout behind it, natively and in a Linux container. A `release-build` CI job. A draft-release workflow kept out of `.github/workflows/` |
| P1-40 | Dogfooding workflow | `.factory/`, `action/runner/Dockerfile.agent`, `init*` runner hint, `docs/dogfooding.md` | Opus 5.5 | This repository's agent workflow, prepared but inert: issue intake, a v2 overlay, agents, protected paths, solo approvals and caps. The agent runner image. A test that keeps the config valid. The owner's switch-on runbook |
| P1-41 | Runner setup in agent sandboxes | `packages/agent-stage` | Fable 5.2 | An agent's checkout gets the runner's `setup` commands, as the verifier's does, so the agent can run the repository's checks before it pushes. Each command is bounded. Failures are named and redacted. What setup leaves stays out of the change |
| P1-42 | Merge waits for required checks | `packages/effectors`, the e2e fake forge | GPT-6.2 Sol | An approval while required checks run turns on GitHub auto-merge for the approved head, instead of failing the run |
| P1-R3 | Integration review | the whole of Wave 9 | GPT-6.2 Astra | A review of the merged branch before the PR |

## Rules for Phase 1 tasks

- AGENTS.md applies. In particular: stay in your lane; signed-off commits; no push or merge; no secrets; no live agent or model runs and no calls to api.github.com (use fakes); Docker names `sf-p1-<task>-*`; tests bind `127.0.0.1:0`.
- Third-party code only from permissive licenses, pinned, recorded in `THIRD_PARTY.md` (describe the row in your report if `THIRD_PARTY.md` is outside your lane).
- New dependencies: pin exact versions, check the license is on the allow list, run `bun install`, and commit `bun.lock`. The lead regenerates it on merge.

## Integration notes (lead)

Wave 1 branches merge into `phase-1/wave-1`, which lands on `main` through a pull request.

- **P1-07 (merged, first step).** `decideCatalog`/`reduceCatalog` emit and replay `run.status_changed` for the transitions the machine can describe alone; `runDomain` still writes its own facts. Most other mappings need data only the coordinator has (stage attempts, gate pass IDs, approval bindings, lease epochs, outbox identity), so the full switch moves to the 1b workflow-interpreter task. Its prerequisites, from P1-07's mapping table in `packages/runs/README.md`:
  - a catalog event `artifact.rebased` (run, stage, old and new artifact, clean-rebase result, patch-id, authenticated last pusher), needed even when no approval exists;
  - core exposes the previous run event id to the deciding domain and appends with the decision's timestamp instead of re-reading the clock;
  - core's private `effect.succeeded` payload is reconciled with the catalog's;
  - the legacy waiver reason (non-blank) is aligned with the catalog's 10-character minimum.
- **P1-03 (merged, with lead fixes).** Fixed in review: `required_checks` counted neutral and skipped check runs as failures (branch protection counts them as passing); an unprotected base branch returned `error` (a retry, then `gate_error`) instead of a plain `fail`; `ChangeReader.readFile` returned null for binary and oversize files that exist (null means "not at this revision"; binary now returns bytes, over 1 MiB throws). Open: reading classic branch protection needs the App's **Administration: read** permission. Wave 2 decides between listing checks in the gate (the default) and asking for that permission; rulesets (`/rules/branches/{branch}`, metadata read) are not read yet. `artifactHash` is `sha256:<hex>` over the canonical git pointer (`gitPointer` in `packages/github/src/change.ts`), so a new push is a new artifact.
- **P1-08 (merged).** The judge reads its rubric from `.factory/<rubric>` at the base revision, so a change can't rewrite its own rubric. Wiring for Wave 2: register the evaluator with a model catalog, a model-proxy run token for the judge, a calibration sink into the ledger, and a CEL evaluator for `pass_when` (without one, a gate that sets `pass_when` returns `error`). model-proxy routes only Anthropic and OpenAI today, so a `google/*` judge returns `error`. Requests, for the lead: the author's agent model on `Change` (the cross-vendor rule falls back to guessing from bot logins); forbid `hard_mandatory` for `llm_judge` in `gate.schema.json` (today it's a run-time `error`); a ledger home for `judge.calibration` records.
- **P1-09 (merged, with lead integration).** The CLI now reuses `@agentrail/cel`'s declaration types (`packages/cli/src/seams.ts`) and no longer warns that open fields can't be read; ADR-0008 has the Phase 1 note.
- **Flaky broker tests (fixed by the lead).** Two race tests in `packages/broker` started a refresh with 30 ms of fake latency, slept 5 ms, then ended the run or changed the grant. Under load (many agents running suites at once) that order broke, and three agents saw intermittent failures. The fake authorization server now takes a `refreshGate`, and the tests hold the refresh open with `holdFirstRefresh()` instead of racing a timer.
- **P1-11 (merged).** For Wave 2 (P1-13): the `factory github-app create|list|delete` CLI commands (browser opener, save to the file store, print the install link, wait for the installation id). Keep one App JWT implementation: `packages/github-app` (`signAppJwt`, PKCS#1 wrapped to PKCS#8 by hand) and `packages/github` (`appTokenProvider`, via `node:crypto`) both have one. The 1b permission preset needs `issues: write` before the factory comments on issues. Credentials live in `~/.config/agentrail/github-apps/<slug>@<host>.json` (0600). Unverified until the owner's live run: GitHub accepting a `127.0.0.1` redirect URL, an inactive webhook in the manifest, and the GHES form paths.
- **Flaky GitHub client test (fixed by the lead).** "interrupts rate waits at the overall request timeout" gave the whole request 50 ms, which a loaded machine can spend before the first request arrives. It now uses a 1 s budget against a 30 s `Retry-After`.
- **P1-04 (merged).** New catalog events: `change.resolved` (a PR merged or closed outside the factory's effectors; verify-only runs need it), `change.reverted`, and `ledger.entry_imported` (imports go through the log, so the ledger stays rebuildable). Follow-ups:
  - Wave 2 (P1-12, P1-13) writes what the ledger reads: `change.resolved` (with the head's `artifactHash`) and `change.reverted` on `run:<id>`; the verify-only work item's `requester` is the PR author; gate passes use `trigger: verify_only`; Action runs set `provenance: { kind: "github_action", repo, workflowRunId }`.
  - P1-14 maps the web prototype's Insights names onto the ledger's (`merged_untouched` → `accepted_untouched`, `closed` → `rejected`, `no_op` → `abandoned`, the new `pending`, milliseconds instead of minutes); the full table is in P1-04's report, summarized in `packages/ledger/README.md`.
  - core's engine reserves `effect.succeeded` for its outbox result, which clashes with the catalog's `effect.succeeded` (also found by P1-07). Resolve it with the 1b interpreter work.
  - `factory validate` doesn't know the `LedgerEntry` kind or `.jsonl` yet; its invalid fixtures sit in `packages/ledger/test/fixtures/invalid/` until it does.
  - The projection is one global row rewritten on every event, so its cost grows with the number of runs. Fine for solo; split it before Phase 2. `humanReviewMs` stays empty until an event carries review time.
- **P1-10 (merged, with lead integration).** `openSqlite(open, path)`: the entry point passes the driver from `@agentrail/store/sqlite-bun` or `@agentrail/store/sqlite-node`, and the store no longer checks the runtime. This closes two Phase 0 follow-ups (SQLite injection; CI not running the sandbox and gateway suites). The lead updated the callers written in parallel against the old signature (`packages/ledger/test/core.test.ts`, `packages/runs/test/catalog.test.ts`, `packages/runs/scripts/engine-smoke.ts`) and `packages/core/README.md`. The two new CI jobs (`sandbox-suite`, `gateway-stack`) run on every PR and on `main`, inside `CI passed`. Their first real run is this batch's PR; unverified until then: Compose v2 and `ssh-keygen` on `ubuntu-latest`, the gateway's read-only containers running as the runner's UID, and Docker Hub rate limits. The suites keep their Phase 0 container names and ports.
- **Flaky harness-isolation test (fixed by the lead).** `live-plumbing.test.ts` started its proxy on the fixed port 55611, so concurrent checkouts collided and the losing run printed nothing. Each run now takes a free port.
- **P1-02 (merged).** Each execution gate gets its own fresh sandbox, so gates in one tier can't see each other's changes to a checkout. To get there without a contract change, the provider keeps a private map from the `VerifierWorkspace` it hands the engine to a per-gate factory (with `writeFile`, used by `fail_to_pass` to put head's tests onto base). **The engine must pass that object to evaluators unwrapped;** a wrapper loses per-gate sandboxes and `fail_to_pass`'s overlay. Wave 2: make this explicit in the contract (a per-gate workspace and `writeFile`) and drop the private map. Also for Wave 2: the default image is `python:3.13-slim`; dogfooding this repo needs a runner image with Bun and Node. The Docker integration test runs in CI's two test jobs, because `CI=true` turns it on; watch the job times. Unverified: authenticated HTTPS fetches; named egress allowlists need an adapter that enforces them.
- **P1-05 (merged, with lead integration).** `factory up` serves API v0 and the web app on `127.0.0.1:7347` (`--demo`: in-memory store with five verification runs). The lead switched its entry point and tests to `openSqlite(open, path)` (P1-10), checked the compiled binary, and wrote the server's choices into `api.ts`: a stream without `Last-Event-ID` starts at the beginning of the log; `lastEventId` as a query parameter for EventSource's first connection; 400 for a malformed id and 410 for an unknown one; `x-factory-event-head` (`EVENT_HEAD_HEADER`) on GET routes for snapshot-then-stream; 202 for accepted actions, 501 without a handler. Follow-ups:
  - P1-06 must match those SSE rules, and Vite's dev proxy must set `changeOrigin` and rewrite `Origin`, or the server's Host/Origin checks reject it.
  - The catalog read models (`RunSummary`, `EvidenceCard`, `InboxItem`) are folded in `packages/server/src/projection.ts`, in memory at startup, because core has none. Move them into core with the 1b interpreter; core also needs a public paged history read and an append notification (the server reaches into `store.transaction(tx.historyPage)` and polls).
  - Catalog gaps: `gate.pass_started` should carry each gate's `kind` and `enforcement` (pending rows are guessed as `command`/`hard_mandatory` until a result arrives), and `stage.skipped` the stage `kind`.
  - Unverified: rendering under the CSP in a real browser (it allows inline styles for the UI kit's `<style>` elements), `coreSource` on Postgres, Linux and Windows.
- **P1-01 (merged; finished by the lead).** The agent's run ended on a model API error after its 259 tests and 28 mutation checks passed, before it wrote the README and committed. The lead reviewed the engine (tier order, the stop after the first tier with a mandatory failure, judge gating, enforcement, one error retry), confirmed it hands evaluators the verifier's workspace object unwrapped (so P1-02's per-gate sandboxes and `fail_to_pass` overlay work), wrote `packages/gates/README.md` and committed it. A tier always finishes once started, so the agent hears every failure of that tier at once.
- **P1-06 (merged, with lead integration).** The web app runs over API v0 with SSE resume and falls back to demo data when no server answers. The lead added Timeline sentences for P1-04's three new events (the typecheck requires one per catalog type), pointed the dev proxy at `factory up`'s default port 7347 (the agent assumed 7400), made **Team** the default scope (§5.10: team-wide, with "mine" as a filter; with "mine" a solo user verifying other agents' PRs saw an empty board), and added a favicon. **Wave 1 checkpoint, checked in headless Chrome against `factory up --demo`:** the board and a run's Gates tab render from the real API under the server's CSP, the status reads "live", a run finished live while the page was open, and the console has no errors (screenshots: `docs/ui/screens/factory-up-*.png`). For Wave 2:
  - pending gates show a guessed kind (`diff_limits` as `command`) until `gate.pass_started` carries each gate's kind and enforcement;
  - the demo data shows an external gate passed after a static mandatory failure, which the engine never does; make the demo match the engine;
  - "Re-run" calls `rerun_gate`, which answers 501 until verify mode adds a handler;
  - decide the verify-only run lifecycle: the demo leaves a passed verification in `awaiting_approval`, but verify-only runs have no factory approval (the merge happens on GitHub);
  - the bundle is about 1 MB (295 kB gzipped); split it later.
- **P1-01 × P1-09 (fixed by the lead).** P1-01 branched before CEL had `dyn`, so its policy gate printed "the CEL engine has no `dyn` yet" and a test asserted that `work.params` can't be read. With P1-09 merged the expression compiles; a work item without `params` now fails at evaluation with CEL's own `missing field "params"`. The stale hint is gone and the test checks the new behaviour. Found by running both full suites on the integrated branch (1,308 Vitest and 1,312 Bun tests passed; this was the one failure on each).
- **P1-13 (merged, with lead integration).** `factory up --verify` polls PRs (per-page ETags, rate-limit backoff, a newer head supersedes a queued one, cursor persisted under the state directory), records merges and closures as `change.resolved` through `coreSource`, and handles `rerun_gate`. `factory github-app create|list|delete`. Both GitHub packages now sign App JWTs with `@agentrail/github-app`'s `signAppJwt`. The lead added the missing workspace dependencies (cli → github, github-app, intake, verify; github → github-app) and the CLI README sections. **To wire when P1-12 lands:** the verifier is constructed at one marked place, `packages/cli/src/up-verify.ts`, which returns "verify pipeline not wired" until then. **To reconcile with P1-12:** P1-13 reads `filter.repos` from `github.pull_request` intake sources to choose repositories; P1-12 defines that filter's other keys (`labels`, `authors`).
- **P1-14 (merged, with lead integration).** `GET /api/v0/ledger`; Insights computed with `@agentrail/ledger`; pending gate rows from `gate.pass_started.plan`, and gates a stopped pass never ran shown as "not run" with the engine's reason; demo data that follows the engine's tier and stop rules and the verify-only lifecycle, with four weeks of resolved history; checked in headless Chrome with no console errors. The lead added a `./insights` export to `@agentrail/ledger` so the web app imports it as a package (the index would pull Ajv and every schema into the bundle; the bundle stays 1,024.7 kB), and removed the Wave 2-0 test filter now that the client uses the ledger route. **Open, to settle with P1-12:** the demo ends a run with `change.resolved` followed by `run.status_changed` (reasons `change_merged`/`change_closed`), but P1-13's poller appends only `change.resolved`, and it can't write the status change because it doesn't know the run's current status. The run's owner, P1-12's pipeline, should own that transition. Contract requests for later: a `not_run` state (with reason) on `GateRow` and a `notRun` count on `GateSummary`, so list views can tell it from pending; a resolution field on `RunSummary`, since the reason codes `change_merged`/`change_closed` aren't defined anywhere yet.
- **P1-15 (merged, with lead integration).** The engine emits `gate.pass_started.plan` and uses `VerifierPass.forGate` (one workspace per execution attempt, disposed on every path; startup failures get the one retry; providers without `forGate` keep the shared workspace). The verifier implements `forGate` and `writeFile` and its private map is gone; the default image stays `python:3.13-slim`, with errors and the README pointing repositories to a runner image with their toolchain. The judge prefers `ChangeAuthor.agent`. The lead replaced task prefixes in product defaults (`sf-p1-15-verifier` containers, `sf-p1-15-gitleaks-*`, `sf-p1-02-checkouts-*`) with a `namePrefix` option defaulting to `agentrail-verifier`; the Docker test passes its task prefix.
- **P1-12 (merged, with lead integration).** `createPullRequestVerifier` (config from the PR's base commit only, intake matching, gates, the verify-only lifecycle as catalog events with idempotency keys, the evidence card as the "Factory gates" check run), `factory gate run --pr N` (exit codes 0 satisfied or skipped, 1 failed, 2 usage, 3 error/inconclusive; an already-verified head keeps its earlier outcome's code), `factory ledger import`, and `action/` (composite action, a `pull_request_target` example, a runner image with Bun, Node and Python). Lead integration:
  - **Wired `factory up --verify` to the real pipeline** (`packages/cli/src/up-verify.ts`): the same construction as `gate run`, with events in the server's store and evidence under the state directory.
  - **Closed the resolution gap:** `resolvePullRequest`/`resolveRun` in `packages/verify/src/resolution.ts` append `change.resolved` and end the run (merged → `succeeded`, closed → `rejected`, reasons `change_merged`/`change_closed`), idempotently; the poller hands its resolutions to it through a new `resolveRun` option, still persisting them first. Tested: a merged PR's ledger entry becomes `accepted_untouched`.
  - **Reconciled the intake filter:** P1-12's matcher skipped sources with unknown filter keys, and P1-13 reads `filter.repos`, so a source with `repos` never matched. `repos` is now a known key and a precondition (the PR's repository must be listed; labels or authors still decide).
  - One container name for the verifier and its gitleaks helper (`agentrail-verifier`); the `upload-artifact` pin checked against the `v7.0.2` tag; `scripts/ci/workflows-lint.sh` lints `action/examples/*.yml`.
  - Still open: an Action run doesn't see the PR close, so Action-only repositories keep `pending` ledger outcomes until a `closed`-event job reports the resolution (`resolvePullRequest` with `observedVia: "action"`); a `factory gate resolve` command would do it. `already_verified` doesn't carry the earlier outcome (the CLI re-reads the log). Two verifications of one PR at once would collide on the pass id; the poller serializes per PR, and a lock or caller-supplied pass id in the contract would make that explicit. This repo has no `.factory/` yet; Wave 3 adds it for dogfooding.

### Wave 3: review and fixes (2026-11-25)

- **Reviews.** P1-R1a (GPT-6.2 Astra, the Claude-written code): 5 high, 14 medium, 2 low, `docs/reviews/p1-r1a-claude-code.md`. P1-R1b (Fable 5.2, the Codex-written code): 3 high, 8 medium, 12 low, 2 on test strength, `docs/reviews/p1-r1b-codex-code.md`. Every high and medium finding came with a test that failed on the reviewed code.
- **Lead decisions** (in `packages/verify/src/contract.ts`): a verify-only run is one per *open period* of a PR, and a reopened PR's run id counts the `reopened` events on its GitHub timeline (VER-05, INR-03); an artifact version is a (head, base) pair, so a retargeted or advanced base is verified again (INR-01); two PRs sharing a head commit is a documented limitation.
- **Fixes**, one agent per package group: F1 (Opus 5.5) the verify pipeline and gate caching; F2 (GPT-6.2 Sol) the verifier, the Docker sandbox and the Action image; F3 (GPT-6.2 Astra) the GitHub client, the poller and `factory up`; F4 (Sonnet 5.5) the server, web app, ledger, GitHub App flow and CEL. Each un-skipped its review tests and made them pass.
- **Lead integration:**
  - F3 added the timeline route to the fake GitHub while F1 relied on its 404 fallback; the VER-05 review test now records the close and reopen on the fake's timeline, as GitHub does.
  - The poller retries a head that was verified but whose check run wasn't published (`expectCheckRuns`, on in `factory up --verify`), within the per-head retry limit, so a forge outage during publication heals.
  - `RunnerSpec.resources.pids` in the runner schema (the verifier now caps boxes at 512 processes); a CI job for `go/cel-wasm`'s Go tests (F4's cost estimator); ADR-0008 note; the CLI README's credential order; a broker queue test that lost a release under load.
- **Known limitations and follow-ups:** an older head's check run stays `in_progress` if the head moved on during an interrupted publication (GitHub shows the current head's checks, so the PR isn't held up); the pass-reuse key rides in the pass id because `gate.pass_started` takes no extra fields (an `inputsDigest` field would be cleaner); the evidence-row fold exists in both `packages/verify` (`card.ts`) and `packages/server` (`projection.ts`), held equal by a test; two processes writing one store aren't serialized; the real timeline API's pagination and permission, `external_id` lookup, and authenticated HTTPS fetch need the live check.

### Wave 4: Mac app and factory as code (started 2026-11-25, owner request)

Runs while the Milestone 1a live check waits for the owner's GitHub App. Architecture plan Revision 4.

| ID | Task | Lane | Model | Deliverable |
|---|---|---|---|---|
| P1-16 | Mac app shell spike and prototype | `apps/mac` (new), `docs/decisions/0010-mac-app.md` | Opus 5.5 | ADR-0010 choosing the shell (Electrobun vs Electron; Tauri excluded, Swift as the fallback), measured on bundle size, start time, menu bar, notifications, login item, embedding the engine, signing and notarization, auto-update and maturity. A working prototype: the web UI in a window, a menu-bar icon with the "Needs you" count, a native notification from the event stream, `factory up` started and supervised by the app, a deep link to a run |
| P1-17 | Factory as code: init, plan, explain, editor support, config check, authoring skill | `packages/cli` (new commands), `action/` (the config check), `.factory/` (this repo's own), `skills/` (new) | Fable 5.2 | `factory init` (detects the stack, writes `.factory/`, `--verify-only`); `factory plan` (effective-config diff, layer by layer); `factory explain <run>`; editor completion from local schemas; a "Factory config" check for PRs touching `.factory/`; a skill for coding agents; this repo's `.factory/` (verify-only) for dogfooding |

**Agents as Markdown** (`.factory/agents/<name>.md`) are designed with the 1b workflow interpreter, since agent stages execute there.
- **P1-17 (merged).** Took three runs: Fable 5.2 twice (both ended on a model API overload, 529; the lead committed each run's work as found) and GPT-6.2 Astra to finish. Delivers `factory init` (stack detection; `--verify-only`; never overwrites without `--force`), `factory plan` (effective-config diff by document and layer, text and `--json`), `factory explain` (each effective value with the file and line that set it; a run's configuration recovered from its recorded base), `factory schemas` (local JSON Schemas and editor mapping, so completion works offline and doesn't depend on the undecided `$id` domain), the "Factory config" check (`action/examples/factory-config.yml`), the authoring skill (`skills/factory-config/SKILL.md`), and this repo's own `.factory/` (verify-only on `factory:verify` or the agent bots; typecheck, protected paths, diff limits, secret scan, required `CI passed`). **Not yet active:** the example workflows aren't in `.github/workflows/`; activating them makes this repository its own Milestone 1a test bed through the Action (the owner's go-ahead).
- **P1-16 (merged, prototype).** ADR-0010: **Electrobun 2.0.7, go with conditions** (92 MB installed and 42 MB zipped against Electron's 252/129 MB; warm start 442 ms against 353 ms). The prototype supervises a `factory up` sidecar on a free port (restart with backoff, stopped on quit, an orphan from a force-killed app stopped on next launch), shows the "Needs you" count in the menu bar from the inbox and the event stream, posts native notifications, and opens runs from `agentrail://runs/<id>` links (dev builds use their own bundle id and `agentrail-dev://`). Build: `bun run --cwd apps/mac build` (an `.app` and a `.dmg`). **Milestone 1c to do:** notification clicks (Electrobun reports none; an FFI delegate tells only *that* one was clicked, so one notification at a time), launch at login (SMAppService), Developer ID signing, notarization, Gatekeeper and auto-update (the owner's Apple Developer account), every screen checked in WebKit, the licenses of Electrobun's shipped binaries and Hutch confirmed (THIRD_PARTY.md), Keychain for credentials, `factory up --parent-pid` and a machine-readable ready line (so the app stops parsing `serving <url>`), and demo data that ends with a run needing the owner (so `--demo` shows a real notification). The app must be installed in `~/Applications` or `/Applications` for links and notifications to work.

### Wave 6: building blocks (merged into `phase-1/wave-6`, 2026-11-25)

All ten tasks ran in parallel from the Wave 5 commit, each in its own worktree, and were merged by the lead with both suites run on the combined branch. One follow-up task (P1-25b) fixed the display bugs P1-27's WebKit check found.

- **P1-18 workflow engine (Opus 5.5).**
  - **Core:** each decision's events carry the decision's own time; a fact can name its cause; `Domain.completed` turns an effect's result into a command in the same transaction (so core no longer writes a private `effect.succeeded`); `Domain.fired`; timer cancellation; `leases.release`.
  - **Workflow:** `compile` (overlays moved here from the CLI, `TemplatePin`, config digest), the built-in `dev.issue-to-pr` template (with a JSON copy for the binary), CEL risk rules that only raise, the run decider over catalog events with `ActionRefusal` codes, the engine, a one-process scheduler, the `Coordinator`, `simulate` and `replay`.
  - **Decisions:**
    - `work_item.created` is written in the run's stream, together with `run.created`.
    - Resume bundles are recorded as an artifact of type `harness/resume`.
    - A question ends the attempt.
    - Effects are recorded as `effector` only when the effector requires approval, and as `outbox` otherwise (the schema's own definitions).
    - The workflow's `exclude` list is a floor.
  - **Not built yet:**
    - lease renewal events;
    - the `stalled` status;
    - per-pool concurrency;
    - the `fanout`, `loop`, `spawn`, `wait` and `verify_live` stages, which `compile` refuses.
- **P1-19 agent stage (Opus 5.5).**
  - `loadAgent`, plus the default `triage`, `plan` and `implement` agents.
  - `createAgentStageExecutor`, which does one attempt:
    1. checks the request;
    2. reads its inputs and pinned skills outside the sandbox;
    3. opens a git session and a sandbox whose egress reaches only the proxies;
    4. clones at the base commit and runs turns, with follow-ups for missing outputs;
    5. commits and pushes `HEAD` to the session URL, and confirms the push with `GitProxy.pushes`;
    6. always cleans up.
  - Outputs go under a git-ignored `.factory-out/`. Resume state is archived as a blob and remapped across sandboxes.
- **P1-20 git proxy (GPT-6.2 Astra).**
  - `factory-net`'s `internal/gitproxy` parses `receive-pack` commands and re-encodes them. It refuses the whole push if any update is a delete, a tag, a ref not listed exactly, or a duplicate, or if it uses an unknown capability or a push option. It requires a status report, caps the pack size, adds the credential upstream and never echoes it, and doesn't follow redirects.
  - It listens on loopback and for Docker (`host.docker.internal` on macOS, the `docker0` gateway on Linux, never `0.0.0.0`).
  - `createGitProxyClient` in `packages/net`.
  - The lead read the enforcement code. Force-pushing the run's own ref is allowed, as P1-19 needs.
- **P1-21 effectors (GPT-6.2 Sol).** The five GitHub effectors.
  - Each one recovers an earlier call's result: a PR by its head ref, a comment by a hidden marker.
  - A merge checks that the approval binds the change hash and that the head and base are unchanged, and it pins the head SHA (REST `sha`, GraphQL `expectedHeadOid`). Through a merge queue it returns `queued`.
- **P1-22 approvals (Sonnet 5.5).**
  - Approvers can be static, from CODEOWNERS, the requester, a team or a CEL rule, with a fallback.
  - The four exclusions apply.
  - Quorum is computed by maximum matching, so one person fills one place.
  - Also: timers, auto-approval only in `auto` mode, `reduceApproval`, and GitHub reviews accepted only on the bound head commit.
  - Property tests cover separation of duties.
- **P1-23 intake for issues (Sonnet 5.5).**
  - Sources: `github.issue_labeled`, `github.issue_assigned`, `github.issue` and `schedule.cron`.
  - The requester is whoever applied the label or made the assignment.
  - Admission ranks roles, and every observation is recorded once with its reason.
  - Delivery ids are deterministic. Cron follows Vixie's day-field rule and catches up only once.
- **P1-24 budgets and telemetry (Gemini 4 Neon, its first task here: passed).**
  - `budgetPolicy` and `costEstimator`: the 10th, 50th and 90th percentiles over five or more similar runs, then widened to the workflow, then list prices with a note.
  - `@agentrail/telemetry` builds OpenTelemetry spans from the event log, with deterministic ids, OTLP/HTTP JSON and a bounded exporter, and has no SDK dependency.
- **P1-25 web app (Fable 5.2).**
  - A data layer for every new route and action, with idempotency keys and a capability probe.
  - Nine demo agent runs.
  - The plan review screen, with line comments and a diff between versions.
  - Decision, Approvals, Trace, Sandbox, Gates and Artifact tabs for agent runs.
  - Inbox decisions, Work items, New work item with the estimate, and Workflows.
- **P1-25b display fixes (Sonnet 5.5).** A page rendered while hidden draws no frames, so affectUI's entrance animations stayed on frame one: empty buttons, no chart bars, `$0.00`. Motion now counts as reduced until the page is first shown. The Runs table's empty logo checkbox and cut headers, and the Runs board's half columns, are fixed too.
- **P1-26 server API (GPT-6.2 Sol).**
  - The new routes and all nine action kinds, passed to an injected `Coordinator`.
  - Blobs are served only when the log references them, with CSP `sandbox` and `nosniff`, and as plain text unless they are Markdown or JSON.
  - Projections of agent runs and their inbox items.
  - The readiness headline, and a demo agent run.
- **P1-27 Mac app follow-ups (Sonnet 5.5).**
  - Notification clicks, one notification at a time.
  - `factory up --ready-json` and `--parent-pid`.
  - A Keychain credential store; secrets go in through `security -i` on stdin.
  - A WebKit check of all 19 screens, light and dark.
  - Launch at login behind a setting, untested until signing.

**Lead integration changes:**
- `factory` now uses the Keychain store on macOS.
- The contract gained `ApprovalOpenInput.autonomy` and `ActionRefusal` `invalid_decision`.
- The web form's source type is `factory.web` (a bare `web` fails `DottedName`).
- The readiness headline is the check run's title.
- The server neither lists nor serves `harness/resume` artifacts.
- ADR-0010 records the Mac app conditions that are now done.
- `bun.lock` was regenerated.

**For Wave 7** (from the reports):

*Wiring `factory up`:*
- Pass P1-22's and P1-24's real policies in place of `packages/workflow/src/simple.ts`.
- The `GatePassRunner` records its results through `engine.recordGateEvents` and honours waivers and resolutions.
- Pass `work: { coordinator, sources, admission, botLogin, cel, notifyRejected }` to the intake poller, with `notifyRejected` going to `github.comment`.
- Pass the effectors the App's bot login and the web base URL.
- Inject the coordinator, the workflows provider and the blob store into the server.

*Missing pieces before a real agent run:*
- A Docker network whose only route is the proxies (the Docker provider rejects allowlists today).
- Swapping the sandbox's placeholder model key for an `sfrun_` run token outside the sandbox.
- A factory MCP server for `mcp__factory__ask`.
- The default agents embedded in the binary.
- A way for GitHub review decisions to reach `Coordinator.act` with the `github_review` channel (not a field a browser can set).

*Behaviour to respect:*
- Read the git push records before `close`, which deletes them.
- An `upstream_error` push is unconfirmed: check the ref before retrying.
- Redact the session URL from transcripts.
- When the merge queue is used, wait for the real merge before post-merge checks.

*Additive schema asks:*
- `limits` and `estimate` on `run.created`;
- `comments` on `approval.decided`;
- a `resume` hash on `stage.completed` and `run.input_requested`;
- `"triage"` as a `run.risk_classified.rule`;
- per-stage cost (`byStage`) on `LedgerEntry`;
- `notes` on `AgentStageOutcome`;
- run limits and per-stage transcripts on `RunDetailResponse`;
- a capability list on `/health`.

*Cleanup:*
- Retire `packages/runs` (the ported guards are listed in the workflow README).

### Wave 7: assembly (merged into `phase-1/wave-7`, 2026-11-25)

**Lead decisions:**
- **Questions are an output file** (`.factory-out/question.json`), not an MCP server. The engine already ends an attempt on a question, the agent stage already collects outputs from files, and a file needs no route out of the sandbox.
- **Docker egress and the run-token swap are one task** (P1-30, ADR-0011).
- **P1-32 does the wiring** as a delegate, so the lead keeps context for review and integration.
- **P1-29** (Codex and SSH through the whole loop) follows Wave 7.

**Tasks:**
- **P1-28** (Sonnet 5.5): see its row.
  - The default agents are embedded in a generated module.
  - `factory init` writes the agent workflow: issue intake on the label `factory`; a `dev.issue-to-pr` v2 overlay extending the built-in v1, with the detected gates; the three agents.
  - `validate` checks agents and compiles workflows.
  - `simulate` and `replay` (on a copy of the store).
- **P1-30** (GPT-6.2 Astra), ADR-0011 (accepted, go):
  - The sandbox runs with `--network none`. A read-only volume holds one Unix socket per allowed `host:port`, and the runner's Python relays loopback ports to them, so **an agent runner image needs Python 3.12+**.
  - A 6.6 MB gateway accepts only plain GET and POST requests for each socket's destination, and swaps the placeholder key for the run token. The token is passed on stdin, never in a file, the environment or the logs.
  - Leftovers from dead workers are reaped.
- **P1-31** (Gemini 4 Neon):
  - A question is validated, then wins over other outputs; a write stage pushes its work before asking. One follow-up turn fixes an invalid file.
  - The answer is quoted in a dynamic fence as the requester's words.
  - `ResumeBundle.pendingQuestion` carries the question to the next attempt.
- **P1-32** (Opus 5.5): `factory up --agents` runs, in one process:
  - the engine and scheduler, with the real approvals, budgets and effectors;
  - the model proxy, with one `sfrun_` token per run, revoked at the end;
  - factory-net's git proxy, supervised;
  - the agent stage per attempt, through an injectable sandbox seam;
  - issue and schedule intake, with rejection comments;
  - a GitHub review bridge, keyed `github-review:<repo>#<pr>:<id>`;
  - telemetry;
  - in `packages/verify`, the `GatePassRunner` (local git change source, 1a verifier, gate events through the engine, waivers honoured, feedback blobs), the `BlobStore`, and the agent check-run publisher.
  
  The end-to-end test runs a labelled issue to a merge on recorded data, with a gate-failure variant and a mid-attempt restart.

**Lead integration changes:**
- The agent stage passes the run's model binding (`model-proxy:<runId>`) as a secret binding when egress is restricted. It refuses a restricting provider that has no resolver. Git reach defaults to `loopback`.
- `factory up --agents` runs Docker pools through the gateway (`up-docker-gateway.ts`). Tokens are kept in memory and handed out only for the model proxy's exact address. A missing gateway image is refused with the command that builds it.
- `Coordinator.act(…, via?: { channel })`: GitHub reviews are recorded as `github_review`. Only trusted code passes `via`; the HTTP API never does.
- The scheduler's lease heartbeat is at least 1 s.
- Default agents load from the embedded copy.
- **Solo approvals:** `factory init`'s overlay lets the owner review (it excludes only the agent and its pusher, and high risk needs one approver). The built-in template keeps the team rules.
- `StagePatch.agent`.
- The ADR-0011 index row.

**Open items** (from the reports):
- **Merge queue:** a merge through a merge queue returns `queued`, and the run is marked `succeeded` before the real merge.
- **Server:** `RunDetailResponse.events` leaves out `work_item.created` (its payload has no `runId`).
- **Model proxy:** a price table, so it can enforce each run's `max_cost_usd` (today only a 50M-token cap per run).
- **Overlay merge:** `{ add, remove }` works only on stage fields, not on approval policies.
- **Additive schema asks still open:**
  - `limits` and `estimate` on `run.created`;
  - `comments` on `approval.decided`;
  - a `resume` hash on `stage.completed` and `run.input_requested`;
  - `"triage"` as a `run.risk_classified.rule`;
  - per-stage cost on `LedgerEntry`;
  - `notes` on `AgentStageOutcome`;
  - an optional `question` on `AgentStageRequest.answer`.
- ~~**Cleanup:** retire `packages/runs`.~~ Done in P1-35 (`packages/runs` deleted; replaced by `packages/workflow`).

**The first live run needs from the owner:**
- [ ] Approval for live Claude Code runs on the owner's account.
- [ ] `ANTHROPIC_API_KEY` in the environment of `factory up`. It is never written anywhere.
- [ ] A GitHub App with contents, pull requests, issues and checks write, installed on the test repository: `factory github-app create --org agentrail-co --preset 1b`.
- [ ] Docker running, plus:
  - the gateway image: `docker build -f go/factory-net/Dockerfile.gateway -t agentrail-egress-gateway:local go/factory-net`;
  - a runner image with the repository's toolchain, git, Python 3.12+ and the `claude` CLI.
- [ ] `.factory/` with the agent workflow (`factory init` on a test repository, or added to this repository's verify-only `.factory/`).
- [ ] Branch protection that lets the App merge.

### Wave 8: leftover work, reviews and the red team (started 2026-11-25)

Branches from the Wave 8 contracts commit (`c91869b`): additive fields the Wave 6 and 7 tasks asked for (see `schemas/v1beta1/CHANGELOG.md`).

| ID | Task | Model |
|---|---|---|
| P1-29 | Codex and SSH sandboxes through the whole loop; SSH egress (ADR-0012) | GPT-6.2 Sol |
| P1-33 | `verify_live` and the 14-day revert watch; waiting for a queued merge; the Wave 8 fields written and read; `stalled` | Opus 5.5 |
| P1-34 | The red-team issue as an automated suite against the real defences; findings in `docs/reviews/p1-redteam.md` | Fable 5.2 |
| P1-35 | Retire `packages/runs`; one price table (`factory up --prices`) for the model proxy's dollar budgets and the estimator | Gemini 4 Neon |
| P1-R2a | Review of the Claude-written 1b code | GPT-6.2 Astra |
| P1-R2b | Review of the Codex- and Gemini-written 1b code (git proxy, gateway, effectors, server, budgets, questions) | Fable 5.2 |
| P1-R2c | The whole of 1b: every credential's path, one change from push to merge, one decision from screen to event, and whether the contracts and implementations agree | Gemini 4 Neon |

**Queued after P1-33** (from the piomin/ai-software-factory comparison, architecture plan §8). Its lanes overlap P1-33's.
- **P1-36:**
  - every review remark gets an answer (inline comments and comment-only reviews reach the agent, and it replies to each);
  - one status comment per run on the issue, updated in place;
  - per-pool and global run concurrency, with queued time not counted against the run's time limit.
- **At integration (lead):** the default agents write a first draft of their output early.

#### Wave 8 integration notes (lead, 2026-11-25)

Everything below was merged into `phase-1/wave-8-contracts`. Every review and red-team finding is fixed, and its test is enabled and passing.

**Leftover work:**
- **P1-29** (GPT-6.2 Sol): Codex and SSH through the whole loop. ADR-0012 is a go with conditions: an SSH pool must be a dedicated VM attested `config.egress: tunnels-only`, reached through two loopback reverse tunnels, and the operator enforces its firewall.
- **P1-33** (Opus 5.5):
  - `verify_live` (post-merge checks in a window; rollback opens a revert PR as a new review);
  - the 14-day revert watch;
  - waiting for a queued merge;
  - the Wave 8 fields written and read;
  - `stalled`.
- **P1-35** (Gemini 4 Neon; its quota ran out after both commits): `packages/runs` retired; `factory up --prices`. Dollar budgets fail open, with a warning, for a model that has no price.
- **P1-36** (GPT-6.2 Astra, after an Opus attempt failed on a network outage):
  - every review remark reaches the agent with its location, and the agent's response is posted;
  - one status comment per run on the issue, updated in place;
  - `--max-agents` (default 2) plus pool caps; queued time isn't counted.

**Reviews:**
- **P1-R2a** (GPT-6.2 Astra, on the Claude-written code): 11 high, 10 medium, 1 low.
- **P1-R2b** (Fable 5.2, on the code GPT and Gemini wrote): the security path holds; 1 high (the draft-PR merge), 4 medium, 10 low.
- **P1-R2c** (Gemini 4 Neon, the whole system; the lead committed it after a quota stop): 4 high, 13 medium, 5 low, plus a credential map.
- **P1-34** (Fable 5.2), the red team: the red-team issue fails safely. Its 7 findings are fixed, and the Docker suite runs in its own CI job (`redteam`, `REDTEAM_SUITE=1`).

**Fixes:**
- **P1-F5** (Opus 5.5), the engine and approvals:
  - the policy's rules are enforced on every decision;
  - the bot is never on both sides of an approval;
  - review binding;
  - fail-stricter risk;
  - the lease and recovery fixes;
  - a `mark_ready` stage;
  - time budgets count active agent time only.
- **P1-F6** (GPT-6.2 Sol), server and effectors: the merge readies a draft and checks the base commit; revert targets the named PR; recovery binds only an open PR on the same base; the Inbox offers only what the engine accepts.
- **P1-F7** (GPT-6.2 Astra): the git proxy's push records capped and the proxy exits with its parent; credential fixes; the verifier as UID 65534 with no capabilities; recovery from a redelivered attempt; intake and cron fixes.
- **P1-F8** (Sonnet 5.5): the web app shows the new states, transcripts, line comments, limits and capabilities.
- **P1-F9** (GPT-6.2 Astra), the red-team fixes:
  - run tokens limited to the workflow's models;
  - bounded reads from the sandbox;
  - default limits for agent sandboxes;
  - refusals always recorded;
  - prompt fields fenced.
- **P1-F10/F10b** (Sonnet, then GPT-6.2 Sol after an API stall): approval rules, withdrawal and escalation in the server and the web app.

**Lead changes:**
- the Wave 8 contracts;
- the review tests committed for R2c;
- `factory simulate` on the real policies;
- `ApprovalPolicies.escalation` and `ApprovalView.rules` / `viewer.canWithdraw` in the contracts;
- the scheduler keeps the lease while recording an outcome;
- the git refusal message names every reason;
- the red-team suite has its own CI job;
- the e2e GitHub fake refuses to merge a draft;
- a 30 s timeout on the pipeline test that flaked under load;
- the default agents write their output early;
- the piomin/ai-software-factory comparison (architecture plan §8).

**Open, for later:**
- an optional `path` on `PlanComment` (review remarks carry the path in `quote` today);
- an event field recording a named rerun's gate selection;
- `require.view_artifact` isn't enforced (the engine can't know what a person opened);
- Linux-native and rootless Docker are unverified;
- a real VM's firewall for SSH pools.

**Next:** the first live agent run, which needs the owner: approval to run Claude Code, `ANTHROPIC_API_KEY`, the GitHub App, and Docker for the gateway and runner images. Then two weeks of dogfooding.

- **P1-37 (GPT-6.2 Sol, after PR #16).**
  - **The stall.** Its first CI run had a one-off stall: the `rt-model` triage attempt stayed `running` for over 20 minutes on a 2-CPU runner, while still renewing its lease. In real use, a hang like that holds an agent slot.
  - **Time limits.** Every await in an attempt now has a timeout and its own code: `sandbox_timeout`, `git_proxy_timeout`, `blob_store_timeout`, `skill_fetch_timeout`, `harness_timeout`, `turn_timeout` and `cleanup_timeout`.
  - **The watchdog.** It runs in the executor. Its bound is the stage's wall-clock limit plus the 15-minute margin, or 2 hours by default. When it fires, the attempt ends as a retryable `attempt_timeout` that names the current step, and its slot is freed.
  - **Red-team diagnostics.** When a run times out, the suite prints the attempt state, the current step, the Docker containers and the last factory log lines, with credentials redacted.
  - **Lead fix.** `factory up`'s synchronous Docker image check is bounded to 15 s.
  - **Not verified.** The cause of the original stall wasn't reproduced.

#### Wave 9 integration notes (lead, 2026-11-25)

Merged into `phase-1/wave-9`. Nothing is published, no GitHub Action is turned on, and nothing ran live.

- **P1-38 (Sonnet 5.5): the quickstart.**
  - `docs/quickstart.md` estimates 25 to 40 minutes from install to merge. The runner image and the agent decide whether it fits in 30.
  - `quickstart-doc.test.ts` parses every `factory` line in the doc. The App's own parser runs on a refused setup flow.
- **P1-39 (GPT-6.2 Sol): release packaging.**
  - `scripts/release/build.ts --all` builds four archives in about 30 s; two builds give the same `SHA256SUMS`.
  - `scripts/release/smoke.ts` runs an extracted archive with no checkout behind it, on macOS and in pinned Debian (linux-arm64). It builds the gateway image from the archive.
  - `release-build` is a CI job.
  - `scripts/release/github-release.yml` is inactive: it creates a draft release, with provenance, from a tag that matches the CLI version.
  - The CLI version is 0.1.0, from `packages/cli/package.json`.
- **P1-40 (Opus 5.5): this repository's dogfooding workflow,** prepared and inert.
  - The agent workflow: issue intake (label `factory`) and a v2 overlay with gates, models, limits and solo approvals.
  - Protected paths, now including `bun.lock` and `action/**`.
  - `action/runner/Dockerfile.agent`: in a container with no network, lint, typecheck and both test runners pass in about 7 minutes.
  - `dogfood-config.test.ts` and `docs/dogfooding.md`.
- **P1-41 (Fable 5.2): runner setup in agent sandboxes.**
  - The new failure code is `runner_setup_failed`, and `timeouts.setupMs` defaults to 600 s per command.
  - Exit 126 or 127 isn't retried.
  - Untracked setup output goes to `.git/info/exclude`. Setup that changes a tracked file, or commits, fails the attempt.
- **P1-42 (GPT-6.2 Sol): merging while checks run.**
  - A 405 for pending required checks enables auto-merge with `expectedHeadOid`, after a GraphQL read confirms that only pending checks block the merge. The repository needs "Allow auto-merge".

**Lead fixes:**
- **`--prices` was parsed but never loaded,** so no dollar cap was ever enforced. It's loaded now, and the warning about unpriced capped models prints at startup.
- **The 1b App preset gets `issues: write`.** The run's status comment and intake's rejection reply are issue comments.
- **One agent loader** for `factory up`, `validate` and `simulate`, which now fall back to the embedded default agents alike.
- **`simulate` names the repository** from the issue source's `filter.repos`.
- **Docker and the gateway image are checked at startup** (`AgentSandboxes.preflight`). An attempt says `docker_unavailable` or `gateway_missing`.
- **`factory init` writes the run's limits in the workflow overlay.** A workflow's defaults override `factory.yaml`'s, and the template sets them, so `init`'s `factory.yaml` limits never applied.
- **Every commit an agent run pushes carries a DCO sign-off.** The factory's commit uses `--signoff`, and the agent's git runs a factory `commit-msg` hook.
- **Clearer messages** when the GitHub App is missing or isn't installed.
- **Docs and help text:** `factory up --help`, the quickstart's limits and `--prices`, and the auto-merge setting in the quickstart and the runbook.

**Open, for later:**
- **The per-run token cap** is fixed at 50M. A `max_tokens` limit needs a schema field.
- **A cancelled auto-merge,** after a failed check or a moved head, leaves the merge stage waiting for `mergeQueueMs` (a day) before it fails. The forge observer (`packages/cli/src/up-reviews.ts`) should end it when GitHub reports the cancellation.
- **Not verified:**
  - the x64 archives and the release workflow on GitHub's runners;
  - an amd64 agent runner image;
  - auto-merge and the DCO hook against real GitHub.
- **Needs the owner:**
  - live runs;
  - `ANTHROPIC_API_KEY`;
  - the App;
  - branch protection with "Allow auto-merge";
  - the `factory` label;
  - the dogfooding models and caps;
  - the release tag.

