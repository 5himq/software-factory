# Aider

Run [Aider](https://aider.chat) as the coding agent in a factory sandbox. The driver is written against Aider 0.86. Its test fixtures are recorded from Aider 0.86.0 talking to a scripted local model server; it has not been run against a hosted model yet.

## Configure it

Install `aider` on the `PATH` of the image your sandbox runs, then choose the harness in the front matter of `.factory/agents/implement.md`, the agent that edits code:

```yaml
harness: aider
model: anthropic/claude-sonnet-5-5 # the default
```

Aider only serves stages whose output is a change (such as `implement`). `triage` and `plan` stay on another harness, so don't set Aider in `spec.defaults`. It also needs an exact model, not a pattern such as `openai/gpt-6.2*`.

## Model proxy

`factory up` points Aider at the model proxy. There is nothing to configure, and the sandbox never holds a real key. The driver passes:

| Provider | Arguments |
| --- | --- |
| Anthropic (the default) | `--set-env ANTHROPIC_API_BASE=<proxy>/anthropic --api-key anthropic=factory-proxy-placeholder` |
| OpenAI-compatible (an `openai/…`, `ollama/…` or `openai-compatible/…` model) | `--openai-api-base <proxy>/<route>/v1 --api-key openai=factory-proxy-placeholder` |

These are arguments rather than environment variables because Aider lets a `.env` file in the checkout override its environment.

When you use `@agentrail/harness` directly, the base URL selects the provider:

```ts
const driver = harnessDriverFactories.aider({ runner });
const session = await driver.start({
  runId: "r_1",
  stageId: "implement",
  cwd: "/workspace/repo",
  env: { PATH: "/usr/local/bin:/usr/bin:/bin" },
  model: "my-local-model",
  modelProxy: { baseUrl: "http://127.0.0.1:7360/openai/v1" },
  permissions: { mode: "sandbox-boundary", allowTools: [], denyTools: [], onDenied: "continue" },
  isolation: { configDir: "/workspace/run/aider" },
});
```

With a `modelProxy`, `model` is sent as the native id, and the proxy URL picks the provider: one ending in `/openai`, `/ollama` or `/openai-compatible` (with or without `/v1`) is OpenAI-compatible, and any other is Anthropic.

Warning: direct use skips the factory's config check. Before every turn, not only the first (a turn can create these files), make sure neither `.aider.conf.yml` nor `.env` exists in the checkout or Aider's `HOME`: Aider always loads them, and they can run commands.

## Tool permissions

Aider's only tool here is editing files; the driver turns off its shell commands, linting and tests. An allowlist must include both `Edit` and `Write` for Aider to edit. Otherwise, or when either is denied, Aider runs in its read-only `ask` mode.

## Limits

- **Code changes only:** Aider won't edit files that git ignores, and the factory's output directory is one. Use it for stages whose only output is a `git/change`, such as `implement`; the factory refuses other stages.
- **Cost limit:** Aider has no cost flag, so a stage's cost limit is checked between turns, not during one. The model proxy's run limits still apply to every request, except that it can't enforce a dollar limit for a model with no known price; the token limit still applies.
- **No shell, MCP or skills:** Aider can't run the project's tests or use the factory's `ask` tool. Gates still verify its changes.
- **Repository config:** Aider can't be told to ignore `.aider.conf.yml` or `.env`, and either can run commands or set variables, so the stage refuses a turn when one exists in the checkout or the harness home. Aider still reads `.aider.model.settings.yml`; review it before running Aider on a repository you don't trust.
- **Prompt size:** the prompt is a command-line argument, which Linux caps at 128 KiB.
- **Approximate token counts:** Aider prints rounded counts, such as `2.3k`.
- **Failures:** Aider exits 0 when a model call fails. The driver treats a turn as completed only if Aider printed a token report for its last model call.
- **Resume:** the chat history file carries a session into another sandbox.
