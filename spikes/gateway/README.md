# Spike P0-08: MCP gateway and credential broker

The security boundary between an agent and the tools it calls. An agent holds at most a **run token**. With it, the agent can see and call only the tools its task profile allows, and no real credential ever comes back to it.

The decision record is [ADR-0006](../../docs/decisions/0006-gateway-broker.md). This README is how to run the evidence.

## Run it

```sh
source ~/.nvm/nvm.sh && nvm use && bun install   # once, at the repo root
spikes/gateway/run.sh                # everything, then tear down (about 25 s)
spikes/gateway/run.sh --mutations    # also break each control and check the tests notice (about 2.5 min)
spikes/gateway/run.sh --keep         # leave the default stack up to poke at
spikes/gateway/run.sh --down         # remove a stack left by --keep
```

It needs Docker, Bun ≥ 1.2.15 and Node 24. It uses ports 59000–59041 on `127.0.0.1` and containers named `sf-p0-08-*`. Every key is generated at the start and deleted at the end; nothing secret is committed and no real credential is involved.

`run.sh` does ten things and stops at the first failure:

1. Typechecks the spike.
2. Runs the broker's and the model proxy's unit tests (no Docker) on Node and on Bun.
3. Generates keys and starts the **default stack**: one gateway listener. It fails if anything answers on the negative-control port.
4. Runs the end-to-end tests on Node 24 (Vitest).
5. Runs the same tests on Bun.
6. Adds the **negative controls**: a second gateway container that is wrong on purpose.
7. Runs the negative-control tests on Node 24 and on Bun.
8. Scans every container log for token or key material.
9. Prints what the mock upstream logged for each bearer token it received (audience and expiry).
10. Measures the latency the security path adds.

Container output is only ever printed through `scripts/log-scan.ts`, also after a failure: it scans first, reports findings as a service, a category and a count, and prints redacted tails only for containers whose log is clean.

## What is running

```
 test process                     Docker network sf-p0-08-net
 (coordinator + agent)
        │  run token            ┌──────────────┐  upstream token   ┌──────────────────┐
        ├──────────────────────▶│ agentgateway │──────────────────▶│ upstream-tracker │
        │  :59000 /mcp          │   v1.7.0     │  (aud = tracker)  │ upstream-wiki    │
        │                       └──────┬───────┘                   └────────┬─────────┘
        │                              │ RFC 8693 exchange                  │ JWKS
        │  run.start / run.end         ▼                                    ▼
        ├──────────────────────▶┌──────────────┐  refresh_token    ┌──────────────────┐
        │  :59020 (signed)      │    broker    │──────────────────▶│   upstream-as    │
        │                       └──────┬───────┘  grant            │   (simulated)    │
        │                              │ JWKS                      └──────────────────┘
        │                              ▼
        └─ signs with the key ─▶┌──────────────┐
           published here       │ coordinator  │  (JWKS only)
                                └──────────────┘
```

| Container | Port | What it is |
| --- | --- | --- |
| `sf-p0-08-gateway` | 59000 | agentgateway v1.7.0, open source, pinned by digest. Validates the run token, filters tools with CEL, exchanges tokens at the broker. Its one listener is the whole agent-facing surface. |
| `sf-p0-08-coordinator` | 59010 | Publishes the coordinator's public keys. Minting is done by `src/coordinator.ts`, a library and a script. |
| `sf-p0-08-broker` | 59020 | `@agentrail/broker`: RFC 8693 token exchange. The only holder of refresh tokens. |
| `sf-p0-08-upstream-as` | 59030 | A simulated upstream OAuth authorization server. |
| `sf-p0-08-upstream-tracker` | 59040 | Mock MCP server: `read_issue`, `comment_issue`, `delete_repo`. Asks the authorization server about every token it is shown (introspection, no cache). |
| `sf-p0-08-upstream-wiki` | 59041 | Mock MCP server: `search_pages`, `delete_page`. Same. |

The negative controls are not in that table because they are not in the default stack. `negative-controls/docker-compose.yaml` is an overlay that only the test run adds:

| Container | Port | What it is |
| --- | --- | --- |
| `sf-p0-08-gateway-negative` | 59002 in the container, any free loopback port on the host (`SF_NEGATIVE_GATEWAY_PORT`) | A second agentgateway that is **wrong on purpose** (token passthrough, confused target, no rules). It has its own client key at the broker (`sf-gateway-negative`, registered only when the overlay is on) and its own run-token audience, so a run token minted for port 59000 is refused here, and the reverse. |

## Layout

| Path | Contents |
| --- | --- |
| `gateway/config.yaml` | The agentgateway config. Read this first: each policy is commented. One port, one listener, one route; a test checks the whole file. |
| `docker-compose.yaml` | The default stack. Images pinned by digest, loopback ports only, read-only containers. |
| `negative-controls/` | The opt-in overlay: the misconfigured gateway's config, its compose file, its key setup and its tests. |
| `src/config.ts` | Every name, port and identifier, in one place. |
| `src/coordinator.ts` | The coordinator stand-in: task profiles, `mintRun`, `startRun`, `endRun`. |
| `src/setup.ts` | Generates the runtime keys into `.run/` (git-ignored). |
| `src/broker.ts`, `src/upstream-as.ts`, `src/upstream-mcp.ts`, `src/jwks-server.ts` | The services. |
| `test/gateway.test.ts` | Tool filtering, refused calls, run-token validation, the access log, run lifecycle, revocation as the upstream server sees it. |
| `test/perimeter.test.ts` | Audience binding upstream, the broker under direct attack, leak checks, the shape of the default deployment. |
| `test/log-scan.test.ts`, `test/review/` | The log scanner and the P0-14b review's deployment checks. These need no Docker. |
| `scripts/mutation-check.ts` | Breaks one control at a time and expects a named test to fail. |
| `scripts/log-scan.ts` | Scans container logs for token and key material; the only way `run.sh` prints container output. |
| `scripts/measure.ts` | Latency of a call through the gateway. |
| `scripts/mint-run-token.ts` | Mint a token by hand (with `--keep`). |

The broker itself is in [`packages/broker`](../../packages/broker); its unit tests run in `bun run check` and need no Docker.

## Poke at it by hand

```sh
spikes/gateway/run.sh --keep
cd spikes/gateway
bun scripts/mint-run-token.ts --profile triage-readonly   # prints a token and a run id
bun scripts/mint-run-token.ts --end <run id>              # ends the run; the token is dead
```

Point any MCP client at `http://127.0.0.1:59000/mcp` with `Authorization: Bearer <token>`. Profiles are in `src/coordinator.ts`. `--keep` leaves the default stack only: the negative controls are removed before the stack is handed over.
