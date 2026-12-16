# Software Factory Documentation

Software Factory is an open-source, local-first orchestration and verification platform for AI coding agents (**Claude Code**, **OpenAI Codex**, **Gemini CLI**, **OpenCode**, **Pi**, and ACP agents), built by [AgentRail](https://agentrail.co/?utm_source=github&utm_medium=docs&utm_campaign=software-factory).

## Getting Started

| Guide | What it covers |
| --- | --- |
| [README](../README.md) | Overview, [live browser demo](https://factory.agentrail.co/runs/r_v913?data=fixtures&tab=gates), install, local gate run, security model, and comparison |
| [Contributor roadmap](roadmap.md) | Find a first issue, explore upcoming work, and prepare a pull request |
| [Solo Quickstart](quickstart.md) | `factory init`, Docker verifier/agent runner images, egress gateway, GitHub App, and your first live agent PR |
| [Choose Your Agent and Model](agents-and-models.md) | Setting `harness:` and `model:`, proxy and harness environment variables, OpenAI-compatible local/hosted servers, prices and token caps, and live-verification status |
| [Team Quickstart](team-quickstart.md) | Team coordinator + peer workers over Tailscale/Headscale, directory, policies, Slack/Linear/Sentry/PagerDuty intake, and read-only replicas |
| [GitHub Action & Verify-Only Mode](../action/README.md) | Run offline deterministic gates and `.factory/` config diffs on pull requests from any agent or developer |
| [Moving from Symphony, Attractor, or Custom Loops](from-symphony.md) | Concept mapping (`WORKFLOW.md` → `.factory/`), example workflows, and local gate setup |
| [Verify-Only Mode](verify-only.md) | Offline PR gates with `factory gate run --pr` or local `--base/--head`, the GitHub Action, exit codes, and verifier images |

## Features

| Guide | What it covers |
| --- | --- |
| [Approvals](approvals.md) | Exact-artifact binding (plan hash, commit SHA), invalidation on a new version, CODEOWNERS, separation of duties, and the approval channels with their verification status |
| [Team Context](team-context.md) | Context record kinds and scopes, the revision digest guard, prompt context packs and intent briefings, and read-only replicas |
| [Config Studio](config-studio.md) | Browser editor for `.factory/`: schema validation, model router form, filter and router simulator, atomic apply, and when it is read-only |

## Architecture & Security

| Guide | What it covers |
| --- | --- |
| [Security Model (Rule of Two)](security-model.md) | Trust boundaries, no upstream model keys or forge write tokens in agent sandboxes (only a scoped per-run proxy token), offline `--network=none` verifier, exact-commit approvals, and the Docker red-team suite |
| [Config Examples](../examples/README.md) | Validated `factory/v1beta1` examples: issue-to-PR, split-feature fanout, Pareto performance optimization, SRE investigation, DevOps plan/apply, and verify-only |
| [CLI Reference](../packages/cli/README.md) | `init`, `baseline`, `schemas`, `plan`, `explain`, `validate`, `doctor`, `simulate`, `run`, `change-group`, `replay`, `findings`, `up` and `github-app`, plus CEL scopes. `factory --help` lists every command, including `worker`, `runner`, `replica`, `relay`, `team`, `pack` and the `autonomy` operator commands |
| [Architecture Plan](architecture-plan.md) | Full system design, event log, coordinator/worker model, and phase history |
| [Architecture Decision Records (ADRs)](decisions/) | Individual design decisions and trade-offs |

## Deployment & Clients

| Guide | What it covers |
| --- | --- |
| [Mac App](../apps/mac/README.md) | Native macOS desktop and menu-bar shell for a local engine, team coordinator, or hosted server |
| [Deploy on Render](deploy-render.md) | Running `apps/hosted` locally or on Render with SQLite or Postgres RLS |
| [Release & Install Channels](release.md) | `get.agentrail.co` installers (`curl -fsSL https://get.agentrail.co \| sh`, `irm https://get.agentrail.co/install.ps1 \| iex`), `npm i -g agentrail-factory`, verified release archives, Mac DMG, and runner images |
| [Operator Runbooks](runbooks/) | Coordinator restarts, offline workers, backups, upgrades, and hosted operations |
