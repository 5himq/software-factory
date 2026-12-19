---
tracker:
  kind: github
  provider:
    repo: acme/web
  required_labels: [agent-ready]
agent:
  max_concurrent_agents: 4
  max_turns: 12
codex:
  command: codex app-server
---

Fix the issue below.

Title: {{ issue.title }}
Details: {{ issue.description }}
