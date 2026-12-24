# Local Models: Ollama Recipes for pi and opencode

This guide documents a live verification of the `pi` and `opencode` harnesses
against a real local [Ollama](https://ollama.com) server, routed through
`@agentrail/model-proxy`. It also records the two usage-accounting quirks the
run uncovered and the fixes that shipped with it.

## Tested setup

| Piece | Version / value |
| --- | --- |
| Ollama | 0.40.22 (local server, OpenAI-compatible endpoint) |
| Model | `qwen2.5-coder:1.5b` (Q4_K_M, ~986 MB; capabilities: completion, tools, insert) |
| Context length | 4096 (set on the model) |
| pi | 1.10.0 |
| opencode | 1.19.6 |
| Route | harness -> model-proxy (scoped run token) -> Ollama |

vLLM was **not** tested in this run; see [Not verified](#not-verified).

## Pointing the proxy at Ollama

The model proxy takes an upstream URL override per provider. For a local
Ollama server, set the OpenAI upstream to Ollama's base URL and give it any non-empty key
(Ollama ignores it). Do not append `/v1`: the proxy appends the request path
(`/v1/chat/completions`) itself, so a `/v1` suffix would double it:

```sh
export OPENAI_UPSTREAM_URL=http://127.0.0.1:11434
export OPENAI_API_KEY=ollama
```

Start Ollama (it keeps running in that terminal, so use a separate terminal
or the background for the pull) and pull the model first:

```sh
ollama serve
```

```sh
ollama pull qwen2.5-coder:1.5b
```

## Scope: manual/standalone runs only

These `pi` and `opencode` recipes apply to **manual/standalone** harness
runs pointed at `@agentrail/model-proxy`, not factory-managed runs
(`factory up --agents`). In factory-managed runs,
`packages/harness/src/isolation.ts` isolates `HOME` /
`PI_CODING_AGENT_DIR` / `OPENCODE_CONFIG_DIR` and sets
`OPENCODE_DISABLE_PROJECT_CONFIG=true`, and
`packages/harness/src/protocols.ts` injects `OPENCODE_CONFIG_CONTENT`
with a bare `openai`/`anthropic` provider, which fails for local
OpenAI-compatible endpoints (see the opencode recipe below). Configuring
user/project files therefore has no effect on factory-managed runs;
factory-managed custom provider support is a known limitation and a
follow-up, not something these recipes enable.

## pi recipe

Configure pi with an OpenAI-compatible provider whose base URL is the model
proxy (not Ollama directly), so usage is metered and the sandbox never holds
an upstream key. A direct chat completion through this route succeeded, and
the proxy recorded usage with `usageBasis: "reported"` (input 435 / output 2
tokens for the probe prompt).

One accounting detail mattered: pi reports cached input separately
(`input 1 + cacheRead 434`), and Ollama sends the same shape as
`usage.prompt_tokens_details.cached_tokens`. The proxy now counts that as
cache-read tokens and subtracts it from input, so totals are not
double-counted.

## opencode recipe

opencode needs a **custom provider** definition using
`@ai-sdk/openai-compatible`, pointed at the model proxy. Using the bare
built-in `openai` provider name fails with "Provider not found" for a local
endpoint. With the custom provider, a run through the proxy succeeded and
usage was reported (input 2050 / output 2 tokens for the probe prompt).

## Quirks found and fixed

1. **Streaming usage is opt-in.** OpenAI-compatible servers (Ollama, vLLM,
   OpenAI) only include `usage` on a streamed chat completion when the client
   sends `stream_options: { include_usage: true }`. Harnesses that omit it
   settled at the reserved worst case (`usageBasis: "reserved"`). The proxy
   now adds `include_usage: true` when a streamed OpenAI chat completion
   leaves `stream_options` unset, and leaves an explicit client setting
   untouched.
2. **Cached tokens were uncounted.** `prompt_tokens_details.cached_tokens`
   (chat completions) and `input_tokens_details.cached_tokens` (responses)
   are now recorded as cache-read tokens, normalized so input excludes the
   cached portion, matching the Anthropic shape.

## Model-size caveat

The 1.5B model answered a tool-call prompt with a JSON blob in plain text
instead of a structured `tool_calls` entry, so pi did not execute the tool.
That is a model-capability limit, not a proxy or harness bug. For real
agentic work use a 7B-class (or larger) coding model with reliable tool
calling, and give it more context than the 4096 used here.

## Not verified

- vLLM (and LM Studio) were not run; the streaming-usage and cached-token
  fixes follow the shared OpenAI-compatible shapes, but treat those servers
  as untested until someone runs them.
- Tool calling end to end (blocked by the 1.5B model above).
- Long-context behaviour beyond 4096 tokens.
