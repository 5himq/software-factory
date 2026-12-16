# Phase 0 build plan: contracts, core skeleton and spikes

**Status:** complete, pending the v1beta1 freeze (see the [Phase 0 report](report.md)) · **Date:** 2026-11-22, closed 2026-11-24 · **Owner:** maintainers, reviewing and integrating all work

Phase 0 comes from [architecture-plan.md §9](../architecture-plan.md#phase-0-contracts-and-spikes-23-weeks--built-2026-11-24-live-checks--v1beta1-freeze-still-open). It produces three things:
- **the contracts** everything else builds on
- **the core engine skeleton**
- **one go/no-go decision record per open technical question**

Phase 1 then builds on all three.

## Decisions taken at kickoff (2026-11-22)

- **Repository:** `github.com/agentrail-co/software-factory`. Task branches stay local until reviewed and merged; `main` is pushed after each verified merge.
- **Sandboxes:** build the contributor-ready base, not a cloud adapter. P0-06 ships the interface, a conformance test kit adapter authors can run, reference adapters for Docker, SSH and local processes, and an adapter guide. Cloud adapters (E2B, Vercel, Daytona and others) come later, from us or contributors.
- **No live agent runs in Phase 0.** P0-03 builds the `HarnessDriver` contract against recorded event streams and a fake harness instead of driving real Claude Code or Codex sessions. P0-04 builds the isolation matrix, the canary repo and the model-key proxy without running any agent; one short live run at the start of Phase 1 confirms both P0-03 and P0-04. ADR-0001 and ADR-0002 are therefore provisional.
- **UI gets its own track.** P0-01 adds the read models the UI needs (Inbox item, run summary, evidence card). P0-16 builds a clickable prototype on fixture data, after the schemas land and the direction in [docs/ui/mockups-v0.html](../ui/mockups-v0.html) is agreed.
- **Design system: [affectUI](https://www.affectui.com/design-system)** (added 2026-11-22; build starts 2026-11-23). It provides tokens (colors, typography, radius, shadows, spacing, motion, iconography, focus, layers) in light and dark as CSS variables, and components installed with the shadcn CLI or copied as single files. It also offers an MCP server and an agent skill for coding agents.
  - **Access token:** read from the `AFFECTUI_TOKEN` environment variable (a local `.env`, which git ignores) or the secure prompt. It never goes into the repo, task briefs, logs or CI config. If CI ever needs it, it becomes a GitHub Actions secret.
  - **License: settled (2026-11-24).** affectUI's [license page](https://www.affectui.com/license) allows Pro items "in an open-source product with a public repository – with the affectUI notice kept in those files". Those files stay under the Pro license, not ours. Not allowed: publishing Pro source on its own (files, package, registry, download), or shipping Pro items in a UI kit, template or component library, open source or not. Consequences for us:
    - every Pro file carries the notice at its top; `bun run ui:check` enforces it
    - `apps/web` never becomes a published component package, and the domain-pack renderer SDK (§4) must expose only our own components or free (MIT) affectUI items, never Pro ones
    - a seat covers one person who works with the Pro source; a second human developer on the UI means the Team plan
    - anyone who forks the project may run it, but needs their own license to reuse the Pro files elsewhere
  - **Vendored (P0-16a, done by the lead):** 37 free and 40 Pro items in `apps/web/src/components/ui/`, listed in `apps/web/affectui.json`, with hashes in `affectui.lock.json`. `bun run affectui:pull` refreshes them and needs the key only for Pro items. Each item is one self-contained `.tsx` file with its own styles: React 19, no Tailwind, dark mode when an ancestor has the class `dark` or `data-theme="dark"`.
  - **Fit with T3 Code components.** affectUI components depend on nothing but React, so there's no primitive clash. T3 Code's diff panel uses Tailwind and Base UI; P0-16 decides whether to port it or use affectUI's `diff-timeline` plus a plain diff view.
- **License and contributor terms:** Apache License 2.0 (see `LICENSE` and `NOTICE`) with DCO sign-off (`CONTRIBUTING.md`).

## Exit criteria

1. JSON Schemas at `v1beta1` for `factory.yaml`, WorkflowTemplate, Gate, ApprovalPolicy, Runner, TaskProfile and the event catalog, with valid and invalid examples. **Frozen** at the end of the phase.
2. A core engine on both SQLite and Postgres, under both Bun and Node 24. It covers:
   - the event store
   - the reducer
   - the transactional outbox
   - timers
   - replay

   Property tests prove replay is deterministic and effects run once.
3. `factory validate` works offline, as a compiled single-file binary.
4. Decision records (ADRs) for the harness driver, harness isolation, ARR, sandboxes, networking, the gateway and broker, the runtime, and CEL. Each ends in a go/no-go.
5. **The harness driver is chosen.**
6. The end-to-end check below passes, run by the lead agent, not self-reported by subagents.

## How the work is organized

- **Waves.** Wave 0 is the foundation. Wave 1 is ten independent tasks run in parallel. Wave 2 holds three tasks that depend on wave 1. Wave 3 is review, integration and the exit check.
- **Wave 2 started early (2026-11-24, at the user's request).** P0-11, P0-12 and P0-13 run alongside wave 1. Each builds behind a seam (stub schema validator and CEL checker, a pure state machine, CI for what exists today), reads its dependencies' in-progress worktrees to stay aligned, and switches to the real code once the lead has merged it. P0-14 starts as soon as the code it reviews has merged, since a review needs finished code.
- **One git worktree and branch per task.** The lead agent reviews each branch, runs its tests and merges it into `main`, then pushes `main`. Task branches are never pushed.
- **Rules for every agent** live in `AGENTS.md` at the repo root:
  - Work only in the directories your task owns.
  - Docker containers are named `sf-p0-<id>-*` and use only the task's port range.
  - No secrets in files, logs, commits or task text. Keys come through the secure prompt, and only when a task needs one.
  - Record findings in an ADR under `docs/decisions/`.
  - Done means: your tests pass, your ADR is written, and your report lists what you could not verify.
- **No live agent runs and no real credentials** in Phase 0 (see the kickoff decisions).
- **Model choice** follows the task. Stronger models go on contracts, security and tricky integrations; faster ones on well-scoped implementation, evaluation and CI. Several pieces are reviewed by a model from the *other* vendor, applying the plan's own rule that a judge should come from a different vendor than the author.

## Roster

| ID | Task | Deliverables | Depends on | Agent (model, effort) | Why this model |
|---|---|---|---|---|---|
| **P0-00** | Repo foundation | Git repo; Bun workspace; `tsconfig`; Biome; Vitest; `bun run check`; `AGENTS.md`; ADR template; event-envelope type; Node 24 via nvm; Docker running | — | **Lead** (Claude Opus 5.5) | Every later task branches from it, so the lead owns it |
| **P0-01** | Schemas v1beta1 | `schemas/v1beta1/*.schema.json`. Examples (`dev.issue-to-pr`, `sre.investigate`, `perf.optimize`, a profile, a runner) that validate. Invalid fixtures that are rejected. Generated TS types in `packages/contracts`. UI read models: Inbox item, run summary, evidence card. ADR-0009 on versioning | P0-00 | **Claude Fable 5.2**, high | The contract frozen at the end of the phase. Mistakes are expensive and it takes judgment to turn the plan into exact schemas, so it gets the strongest model available |
| **P0-02** | Core engine | `packages/core` and `packages/store`: the `EventStore` interface; the reducer runner; one transaction for events, projections, outbox and timers; idempotency keys; `node:seq` IDs with a hybrid logical clock; replay. SQLite (Bun and Node) and Postgres via Kysely. Property tests (fast-check) and a test that kills the process mid-effect | P0-00 | **GPT-6.2 Astra**, high | Subtle durable-execution correctness. OpenAI positions Astra as its strongest at implementing *and testing* complex changes. A Claude model reviews it |
| **P0-03** | Harness driver contract | `packages/harness`: the `HarnessDriver` interface and capability matrix; normalized run events; mappers from Claude Code `stream-json` and Codex `exec --json` recordings; a fake harness CLI that replays recordings (including interrupts, errors and usage); a conformance suite every driver must pass. A paper comparison of Rivet Sandbox Agent vs a thin exec driver. **ADR-0001, provisional** until one live run at the start of Phase 1. No live agent runs | P0-00 | **Claude Opus 5.5**, high | Cross-vendor event models and a contract Phase 1 keeps |
| **P0-04** | Harness isolation, prepared without live runs | `spikes/harness-isolation`: a "canary" repo (`CLAUDE.md`, hooks, `.mcp.json`, skills, `AGENTS.md`). A matrix of which canaries load under `CLAUDE_CONFIG_DIR`, `--setting-sources user`, `--strict-mcp-config` and `--plugin-dir`, and under a throwaway `HOME`/`CODEX_HOME`. Checks on the `system/init` event. Built and dry-run only: the expected matrix comes from the official docs, and a `--live` mode is left for the first Phase 1 run. `packages/model-proxy`: the base-URL proxy that adds model keys outside the box, tested against a fake upstream. ADR-0002, provisional | P0-00 | **Claude Sonnet 5.5**, high | A well-defined test matrix. Sonnet is fast and thorough, and a Claude model knows Claude Code's config surface |
| **P0-05** | ARR spike | `spikes/arr`: self-host ARR pinned to a commit; publish two profile bundles; render them with `observal agent pull --strict --no-prompt --output json` for Claude Code and Codex. Check lock and digest enforcement. Measure footprint. Test multi-tenancy. Confirm the secret-leak issue. ADR-0003, with a recommendation on hosted ARR | P0-00 | **GPT-6.2 Sol**, high | Operations-heavy integration with a fast-changing project. Sol scores close to Astra at much lower cost, and this task runs long |
| **P0-06** | Sandbox interface and adapter kit | `packages/sandbox`: the `SandboxProvider` and `Sandbox` interfaces with capability flags. A conformance test kit that adapter authors import and run. Reference adapters: local process, Docker, SSH. An adapter template and an authoring guide for contributors. A rehydrate-through-git test. A paper comparison with ComputeSDK's adapters, including whether a ComputeSDK bridge adapter is worth having. No cloud adapter. ADR-0004 | P0-00 | **GPT-6.2 Sol**, high | Well-scoped by the interface in the plan, but real code Phase 1 keeps, so it needs a strong implementer |
| **P0-07** | Networking: `factory-net` | `go/factory-net`: a `tsnet` node joining a local Headscale (in Docker) through `ControlURL`. `WhoIs` exposed over a Unix socket for the TS side. Two tagged worker nodes and one user node talking encrypted HTTP over the tailnet (WireGuard). ADR-0005 | P0-00 | **Claude Opus 5.5**, high | Go plus Tailscale internals, with little documentation off the main path |
| **P0-08** | Gateway and credential broker | `spikes/gateway`: agentgateway validating run JWTs and filtering tools per call with CEL; a mock upstream MCP server; a TS broker doing RFC 8693 token exchange for short-lived, audience-bound tokens. Negative tests: hidden tool, refused call, wrong audience, expired token. ADR-0006, including whether open-source token exchange is enterprise-only | P0-00 | **Claude Fable 5.2**, high | Security-critical and protocol-heavy (OAuth, the MCP auth spec), so it gets the strongest model. GPT-6.2 Astra reviews it |
| **P0-09** | Runtime spike | `spikes/runtime`: Bun-compiled binaries for macOS arm64 and Linux x64/arm64, running SQLite, Hono, JSON Schema validation and one sandbox SDK. The same suite on Node 24. Binary size and startup time. ADR-0007 | P0-00 | **Claude Sonnet 5.5**, medium | Well-scoped measurement work |
| **P0-10** | CEL selection | Run the official cel-spec conformance suite against `@bufbuild/cel`, `cel-ts`, and cel-go compiled to Wasm as a baseline. `packages/cel`: a wrapper with a typed environment (`work`, `change`, `risk`, `run`) and compile-time checks. ADR-0008 | P0-00 | **GPT-6.1 Terra**, high | A contained evaluation plus a small wrapper. Terra appears to sit below Sol (unconfirmed), which suits a task this scoped |
| **P0-11** | `factory validate` v0 | `packages/cli`: offline validation of `.factory/`, covering schemas, CEL type checks and reference resolution. Golden tests over the examples. Compiled with Bun | P0-01, P0-09, P0-10 | **Claude Sonnet 5.5**, high | Well-scoped once the schemas and CEL are settled |
| **P0-12** | Run state machine on the core | Typed events from the catalog; a reducer for the §2.4 run state machine (states and transitions only, no execution). Property tests: no illegal transitions, and replay always matches | P0-01, P0-02 | **GPT-6.2 Astra**, high | Builds on P0-02's code. Correctness-critical |
| **P0-13** | CI pipeline | A GitHub Actions workflow and `bun run ci` locally: lint, typecheck, tests on Bun and Node 24, store tests on SQLite and Postgres, a smoke test of the compiled binary, a secret scan and a dependency-license check (the repo will be public) | P0-02, P0-09, P0-11 | **Claude Haiku 5.5**, medium | Simple, well-specified configuration. The fastest and cheapest model fits |
| **P0-14** | Cross-vendor reviews | A read-only review of P0-02 and P0-12 (the core), and of P0-08 (gateway and broker). A findings list for each | P0-02, P0-08, P0-12 | **Claude Fable 5.2** reviews the core; **GPT-6.2 Astra** reviews the gateway | A reviewer from the author's own vendor shares its blind spots |
| **P0-16** | UI prototype | **16a (lead, done):** `apps/web` scaffold (React 19, Vite) and the vendored affectUI items. **16b:** the app shell and routes; Inbox, decision view, run detail and live fanout on fixture data, composed from affectUI components; our semantic states (pass, fail, waiting, blocked, stale) mapped onto affectUI's tokens; light and dark; keyboard triage; component tests. Uses local view-model types until P0-01's generated read-model types land, then switches | P0-01 for the final types. Started 2026-11-24 | **Claude Opus 5.5**, high | Design judgment plus a component base Phase 1 keeps |
| **P0-15** | Integration and exit check | Merge every branch; fix small review findings; run the end-to-end check; update the architecture plan with the decisions; tag `v1beta1`; write the Phase 0 report | All | **Lead** (Claude Opus 5.5) | Ownership of the whole build stays with one agent |

## Integration notes from review (lead)

Gaps found while merging, to close before or early in Phase 1:

- ~~**Harness ↔ sandbox seam.**~~ Closed by P0-17. P0-03's `ProcessRunner` writes the prompt to **stdin** and interrupts with **SIGINT → SIGTERM → SIGKILL**. P0-06's `Sandbox.exec` has no stdin and a single `kill()`. Add `stdin` to `ExecOptions` and a signal to `kill()` (and to the conformance kit), then write `sandboxProcessRunner(sandbox)`.
- ~~**Projections**~~ Fixed by P0-18 (one row per stream, paged replay). In P0-02 they were one JSON blob per projection, rewritten on every event, and replay loads the whole history. Move to per-entity rows and paginated replay.
- **Run events** in P0-12 carry the accepted command as their payload; map them onto P0-01's named event catalog. A rejected command currently returns an empty success.
- **Approval carry-over.** The UI's model carries an approval across a rebase when the patch-id matches; the server-side state machine also requires a clean rebase. The server's rule wins; align the UI.
- **SQLite adapter selection** in `packages/store` uses a runtime check and dynamic import; ADR-0007 says the entry point injects it.
- **Global gitignores** can silently drop files from agent branches (it happened with the P0-04 canary). Check `git status --ignored` in each worktree before merging.

## Sequence

```mermaid
flowchart LR
  P00["P0-00 foundation (lead)"] --> P01["P0-01 schemas"]
  P00 --> P02["P0-02 core engine"]
  P00 --> P03["P0-03 harness driver"]
  P00 --> P04["P0-04 harness isolation (prep)"]
  P00 --> P05["P0-05 ARR"]
  P00 --> P06["P0-06 sandboxes"]
  P00 --> P07["P0-07 factory-net"]
  P00 --> P08["P0-08 gateway + broker"]
  P00 --> P09["P0-09 runtime"]
  P00 --> P10["P0-10 CEL"]
  P01 --> P11["P0-11 factory validate"]
  P09 --> P11
  P10 --> P11
  P01 --> P12["P0-12 run state machine"]
  P02 --> P12
  P02 --> P13["P0-13 CI"]
  P09 --> P13
  P11 --> P13
  P02 --> P14["P0-14 reviews"]
  P12 --> P14
  P08 --> P14
  P03 --> P15["P0-15 integrate + exit check (lead)"]
  P04 --> P15
  P01 --> P16["P0-16 UI prototype"]
  P16 --> P15
  P05 --> P15
  P06 --> P15
  P07 --> P15
  P13 --> P15
  P14 --> P15
```

## Ports and containers

Each task uses its own port range and container prefix, so parallel tasks can't collide.

| Task | Container prefix | Ports |
|---|---|---|
| P0-02 | `sf-p0-02-*` | 55400–55499 (Postgres on 55432) |
| P0-03 | `sf-p0-03-*` | 55500–55599 |
| P0-04 | `sf-p0-04-*` | 55600–55699 |
| P0-05 | `sf-p0-05-*` | 56000–56999 (ARR runs about 10 services) |
| P0-06 | `sf-p0-06-*` | 57000–57099 (sshd on 57022) |
| P0-07 | `sf-p0-07-*` | 58000–58099 (Headscale on 58080) |
| P0-08 | `sf-p0-08-*` | 59000–59099 |
| P0-09 | `sf-p0-09-*` | 59100–59199 |
| P0-12 | `sf-p0-12-*` | 59200–59249 |
| P0-13 | `sf-p0-13-*` | 59250–59299 |
| P0-16 | `sf-p0-16-*` | 59300–59399 |
| P0-17 | `sf-p0-17-*` | 57100–57199 (sshd on 57122) |

## Review and integration

For each branch, the lead agent:
1. reads the full diff
2. runs the task's tests and its spike reproduction script
3. checks the ADR's claims against the evidence the spike recorded
4. merges into `main`, or sends specific fixes back through a new delegate task

Small fixes the lead makes directly.

## End-to-end check (the exit gate)

`bun run phase0:e2e`, run by the lead agent on a clean checkout:
1. Lint and typecheck across the workspace.
2. Unit and property tests under Bun **and** Node 24.
3. Store tests on SQLite **and** Postgres (Docker).
4. The compiled `factory` binary validates every example, and rejects every invalid fixture with the expected error.
5. A replay check: a seeded random command stream gives identical projections on SQLite and Postgres, and when replayed.
6. Every spike's reproduction script re-runs. Anything that needs a key or a live agent run is marked "skipped", never "passed".
7. Every ADR exists, ends in go/no-go, and lists what it could not verify.

## What needs you

- **Sign-off on the UI direction** before P0-16 starts.
- Nothing more for affectUI: the key was given through the secure prompt and the license question is answered.
- **License and contributor terms** before the repo goes public.
- Nothing else: Phase 0 needs no other keys and makes no live agent runs.

## Notes on model tiers

The tiers are taken from vendor descriptions, not our own tests.
- **OpenAI:** GPT-6.2 Astra is described as the strongest at implementing and testing complex changes. GPT-6.2 Sol came "within half a point" of Astra at about a fifth of the cost ([OpenAI](https://openai.com/index/introducing-gpt-6-2-astra-sol)). Terra's position below Sol isn't confirmed by an official page. Luna is the smallest ([OpenAI](https://openai.com/blog/introducing-gpt-6-sol-and-luna)).
- **Claude:** guides describe Fable as the tier above Opus, but I found no official page for Fable 5.2 specifically ([Anthropic models overview](https://docs.anthropic.com/en/docs/about-claude)).

Phase 0 itself will show whether these assignments were right. The lead agent records which model produced which branch, how many review findings it had, and how much rework it needed.
