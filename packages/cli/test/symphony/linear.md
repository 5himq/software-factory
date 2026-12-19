---
tracker:
  kind: linear
  provider:
    project_slug: web-1234
    api_key: test-token-not-a-real-key
  required_labels: []
  active_states: [Todo, In Progress]
  terminal_states: [Done, Canceled]
polling:
  interval_ms: 5000
workspace:
  root: ~/symphony
hooks:
  after_create: |
    git clone https://example.invalid/acme/web .
  timeout_ms: 1000
agent:
  max_concurrent_agents: 10
  max_turns: 500
  max_concurrent_agents_by_state: { todo: 2 }
codex:
  command: codex --config 'model="gpt-5.5"' --config model_reasoning_effort=high app-server
  approval_policy: never
  stall_timeout_ms: 1000
server:
  port: 4000
made_up:
  option: 1
---

You are working on `{{ issue.identifier }}`.

{% if attempt %}
This is attempt {{ attempt }}.
{% endif %}

State: {{ issue.state }}
