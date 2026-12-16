# Choose your agent and model

Software Factory runs agent stages through a **harness** (the agent CLI) and a **model**
(the model that harness calls). This guide explains how to set both, which environment
variables the model proxy reads, how to point the proxy at a local or hosted
OpenAI-compatible server, and how pricing and token caps interact — including for
unpriced local models.

## Harnesses

Six harness names are registered by default
([`packages/agent-stage/src/harnesses.ts`](../packages/agent-stage/src/harnesses.ts)):

| `harness:` | Agent CLI | Default model | Model route |
| --- | --- | --- | --- |
| `claude-code` | Claude Code | `anthropic/claude-sonnet-5-5` | Anthropic (fixed) |
| `codex` | OpenAI Codex | `openai/gpt-6.2` | OpenAI (fixed) |
| `opencode` | OpenCode | `anthropic/claude-sonnet-5-5` | Per model selector |
| `pi` | Pi | `anthropic/claude-sonnet-5-5` | Per model selector |
| `gemini` | Gemini CLI | — (harness chooses) | See [Gemini status](#gemini-cli-status) |
| `acp` | Any ACP-compatible agent | — (agent chooses) | Agent-defined |

Claude Code and Codex have fixed provider routes. OpenCode and Pi choose a provider
per model selector: a selector starting `openai/` routes to the proxy's OpenAI
endpoint, and `anthropic/` (or no selector) routes to the Anthropic endpoint.

## Setting `harness:` and `model:`

Set the factory-wide default harness in `.factory/factory.yaml`:

```yaml
spec:
  defaults:
    harness: claude-code
    limits: { max_cost_usd: 15, max_minutes: 60, max_gate_retries: 2 }
```

Set the model per agent stage in the workflow file
(`.factory/workflows/<workflow>.yaml`). Model ids are `vendor/model` selectors:

```yaml
  stages:
    - id: triage
      model: anthropic/claude-sonnet-5-5
    - id: implement
      model: anthropic/claude-opus-5-5
```

A stage that names no model runs its harness's default model (table above), and the
compiler checks that default against the workflow's policy. Keep the model vendor
compatible with the harness route: a `claude-code` stage takes Anthropic models, a
`codex` stage takes OpenAI models, and `opencode`/`pi` stages take either, selected
by the `vendor/` prefix.

## Environment variables and the model proxy

Real provider keys live only in the **model proxy** process that `factory up --agents`
starts on the coordinator. Agent sandboxes never see them — nor the run's scoped
`sfrun_` proxy token: the harness inside the sandbox only ever sends the placeholder
key `factory-proxy-placeholder` (`MODEL_PROXY_PLACEHOLDER_KEY`), and the egress lane
swaps it for the run's `sfrun_` token outside the box, on the sandbox's behalf. The
proxy reads exactly four variables
([`packages/model-proxy/src/env.ts`](../packages/model-proxy/src/env.ts)):

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | For Anthropic routes | — | Key the proxy presents upstream |
| `ANTHROPIC_UPSTREAM_URL` | No | `https://api.anthropic.com` | Anthropic-compatible upstream base URL |
| `OPENAI_API_KEY` | For OpenAI routes | — | Key the proxy presents upstream |
| `OPENAI_UPSTREAM_URL` | No | `https://api.openai.com` | OpenAI-compatible upstream base URL |

A provider route exists only when its key is set: with no `OPENAI_API_KEY`, OpenAI
routes are not offered, and vice versa. Inside the sandbox, the harness is pointed at
the proxy with the placeholder key as its API key — via `ANTHROPIC_BASE_URL` /
`OPENAI_BASE_URL` for most harnesses, while Codex receives the proxy URL as a config
override (`-c model_providers.factory.base_url=...`) rather than `OPENAI_BASE_URL`.
You do not set any of those yourself.

## Local and hosted OpenAI-compatible servers

Point `OPENAI_UPSTREAM_URL` at any server that speaks the OpenAI API — a local
Ollama, vLLM, or LM Studio instance, or a hosted gateway such as LiteLLM or
OpenRouter — and give `OPENAI_API_KEY` whatever credential that server expects (for
a keyless local server, any non-empty placeholder, since the route is registered
only when the variable is set):

```sh
OPENAI_API_KEY=local-placeholder \
OPENAI_UPSTREAM_URL=http://127.0.0.1:11434 \
factory up --agents --owner <your-login>
```

Then select the local model with an `openai/` selector on an `opencode` or `pi`
stage (or a `codex` stage), using the model id your server exposes:

```yaml
    - id: implement
      model: openai/<your-local-model-id>
```

The same trick works on the Anthropic side: `ANTHROPIC_UPSTREAM_URL` can point at
an Anthropic-compatible gateway, with `ANTHROPIC_API_KEY` set to that gateway's
credential.

> **Reachability:** the proxy runs on the coordinator host, so the upstream URL is
> resolved from there — a `127.0.0.1` upstream means a server on the coordinator
> machine itself, not inside the agent sandbox.

## Pricing, dollar caps, and token caps

Two independent caps bound a run:

- **Token cap** — always on. Every run keeps a token cap, priced model or not.
  Set it with `max_tokens` in workflow/factory `limits` (the `Limits` definition in
  `schemas/v1beta1/common.schema.json`); when unset, the proxy applies its default
  per-run grant of 50,000,000 tokens (`DEFAULT_RUN_MAX_TOKENS`).
- **Dollar cap** — `max_cost_usd` in workflow/factory `limits`. The proxy can
  enforce it only for models it has a price for. Supply prices with
  `factory up --agents --prices <file>`, a JSON table mapping model ids (or
  `vendor/prefix*`, or `"*"` for anything unnamed) to USD per million tokens:

```json
{
  "anthropic/claude-sonnet-5-5": { "inputPerMTok": 2, "outputPerMTok": 10 },
  "*": { "inputPerMTok": 4, "outputPerMTok": 20 }
}
```

For a local model, either omit it from the table — the run then keeps only its
token cap, and `factory up` warns at startup that dollar budgets cannot be
enforced for unpriced models — or price it explicitly (for example at `0`, or at
your real electricity/hosting cost) so `max_cost_usd` still bounds the run:

```json
{
  "openai/<your-local-model-id>": { "inputPerMTok": 0, "outputPerMTok": 0 }
}
```

`--prices` requires `--agents`. Without a price table at all, runs keep only the
token cap and `factory up` says so at startup.

## Verification status

Distinguish what is exercised live from what is covered by recorded fixtures and
fakes (see the status table in [`CHANGELOG.md`](../CHANGELOG.md)):

- **Claude Code / Codex** — live agent execution through draft-PR creation has been
  exercised (with a personal token; the full loop with a real GitHub App is not yet
  verified end to end).
- **OpenCode / Pi** — recorded-run coverage in automated tests; not yet verified
  against their live harnesses. Their per-selector provider routing
  (`openai/*` → `/openai/v1`) is implemented and unit-tested.
- **ACP** — driver implemented; treat a specific ACP agent as unverified until you
  have run it yourself.
- **Local/hosted upstreams via `*_UPSTREAM_URL`** — the override mechanism is
  implemented in the proxy; any particular server (Ollama, vLLM, LM Studio,
  LiteLLM, OpenRouter) is only as compatible as its OpenAI/Anthropic API surface,
  so verify with a small run before relying on it.

### Gemini CLI status

The `gemini` harness driver exists and is covered by recorded fixtures. Its model
traffic is pointed at the model proxy (`GOOGLE_GEMINI_BASE_URL` is set to the
proxy URL with a placeholder `GEMINI_API_KEY`, so no real Google key enters the
sandbox), but the proxy itself only registers Anthropic and OpenAI providers —
there is no Gemini upstream route and no `GEMINI_*` variable the proxy reads.
Treat Gemini model routing through the proxy as **experimental/unverified** until
a Gemini provider lands; do not rely on dollar-cap enforcement for Gemini stages.
