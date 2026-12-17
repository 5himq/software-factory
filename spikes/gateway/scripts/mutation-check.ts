/**
 * Mutation check: break one security control at a time and confirm the tests
 * notice. A negative test that still passes with its control removed proves
 * nothing, so this is the evidence that each test in the ADR's threat table is
 * load-bearing.
 *
 * Needs the stack from ../run.sh to be up, with the negative-control overlay
 * (run.sh --mutations does that). Every file is restored afterwards, also on
 * failure.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SPIKE = fileURLToPath(new URL("../", import.meta.url));
const REPO = fileURLToPath(new URL("../../../", import.meta.url));

interface Edit {
  /** Path from the repo root. */
  readonly file: string;
  readonly find: string;
  readonly replace: string;
  /** Replace every occurrence instead of exactly one. */
  readonly all?: boolean;
}

interface Mutation {
  /** The control being removed. */
  readonly name: string;
  /**
   * Usually one edit. Two where the design has two independent checks for the
   * same attack: removing only one of them changes nothing, which is the point
   * of having two, so the mutation removes both.
   */
  readonly edits: readonly Edit[];
  /** Containers that must restart to pick the change up. */
  readonly restart?: readonly string[];
  /** Compose services that must be recreated, for a change to the compose file itself. */
  readonly recreate?: readonly string[];
  readonly suite: "unit" | "e2e";
  /** A test that must fail. Matched against the runner's output. */
  readonly killedBy: string;
}

const MUTATIONS: readonly Mutation[] = [
  {
    name: "gateway: the CEL rule allows every tool",
    edits: [
      {
        file: "spikes/gateway/gateway/config.yaml",
        find: '- allow: "mcp.tool.target in jwt.allowed && mcp.tool.name in jwt.allowed[mcp.tool.target].tools"',
        replace: '- allow: "true"',
      },
    ],
    restart: ["sf-p0-08-gateway"],
    suite: "e2e",
    killedBy: "tools/list returns exactly the profile's tools",
  },
  {
    name: "gateway: exchanged tokens are cached (default settings)",
    edits: [
      {
        file: "spikes/gateway/gateway/config.yaml",
        find: "maxEntries: 0",
        replace: "maxEntries: 8192",
        all: true,
      },
    ],
    restart: ["sf-p0-08-gateway"],
    suite: "e2e",
    killedBy: "a token reused after its run ended is refused",
  },
  {
    name: "broker: treats a run it was never told about as alive",
    edits: [
      {
        file: "packages/broker/src/runs.ts",
        find: '      if (entry === undefined) return "unknown";\n      if (entry.ended) return "ended";',
        replace:
          '      if (entry === undefined) return "active";\n      if (entry.ended) return "ended";',
      },
    ],
    restart: ["sf-p0-08-broker"],
    suite: "e2e",
    killedBy: "a token for a run the coordinator never started is refused",
  },
  {
    // Two layers stop an ended run: the registry marks it ended, and the token
    // source refuses to mint for a run it has revoked. Either alone is enough.
    name: "broker: forgets that a run ended (registry and token source)",
    edits: [
      // Two edits: since P2-F19 the upstream expiry is recorded between these lines.
      {
        file: "packages/broker/src/runs.ts",
        find: "      entry.ended = true;\n",
        replace: "",
      },
      {
        file: "packages/broker/src/runs.ts",
        find: "      entry.tokens.clear();\n",
        replace: "",
      },
      {
        file: "packages/broker/src/upstream.ts",
        find: "      endedRuns.add(runId);",
        replace: "",
      },
    ],
    restart: ["sf-p0-08-broker"],
    suite: "e2e",
    killedBy: "a token reused after its run ended is refused",
  },
  {
    name: "broker: accepts a run token without authenticating the gateway",
    edits: [
      {
        file: "packages/broker/src/exchange.ts",
        find: "  if (!client.ok) return deny(ctx, client.error, {});\n  const gateway = ctx.gateways.get(client.value.clientId);",
        replace: "  const gateway = [...ctx.gateways.values()][0];",
      },
    ],
    restart: ["sf-p0-08-broker"],
    suite: "e2e",
    killedBy: "a valid run token alone does not buy an upstream token",
  },
  {
    // Two layers stop a just-expired token: the broker verifies `exp` with no
    // leeway, and it never reports a lifetime past the run's own `exp`.
    name: "broker: allows the gateway's 60 s expiry leeway (verification and lifetime cap)",
    edits: [
      {
        file: "packages/broker/src/run-token.ts",
        find: "clockTolerance: options.clockToleranceSeconds ?? 0,",
        replace: "clockTolerance: options.clockToleranceSeconds ?? 60,",
      },
      {
        file: "packages/broker/src/exchange.ts",
        find: "    claims.exp - ctx.now(),\n",
        replace: "",
      },
    ],
    restart: ["sf-p0-08-broker"],
    suite: "e2e",
    killedBy: "a token that expired seconds ago gets nothing",
  },
  {
    name: "upstream server: does not check the token's audience",
    edits: [
      {
        file: "packages/broker/src/testing/resource-server.ts",
        find: "      audience: options.audience,\n",
        replace: "",
      },
    ],
    restart: ["sf-p0-08-upstream-tracker", "sf-p0-08-upstream-wiki"],
    suite: "e2e",
    killedBy: "a gateway that sends one server's token to another gets it refused upstream",
  },
  {
    name: "broker: does not check that the run is alive (unit)",
    edits: [
      {
        file: "packages/broker/src/runs.ts",
        find: '      if (entry === undefined) return "unknown";\n      if (entry.ended) return "ended";',
        replace: '      if (entry === undefined || entry.ended) return "active";',
      },
    ],
    suite: "unit",
    killedBy: "a token works only between run.start and run.end",
  },
  {
    name: "broker: does not cap scope at the run's maximum",
    edits: [
      {
        file: "packages/broker/src/exchange.ts",
        find: "  if (excess.length > 0) {",
        replace: "  if (excess.length < 0) {",
      },
    ],
    suite: "unit",
    killedBy: "refuses scope beyond the run's maximum",
  },
  {
    name: "broker: does not check the resource against the run's allowed set",
    edits: [
      {
        file: "packages/broker/src/exchange.ts",
        find: "  if (allowed === undefined) {",
        replace: "  if (allowed === null) {",
      },
    ],
    suite: "unit",
    killedBy: "refuses a resource outside the run's allowed set",
  },
  {
    name: "broker: accepts a run token with several audiences",
    edits: [
      {
        file: "packages/broker/src/run-token.ts",
        find: '  if (typeof payload.aud !== "string") {\n    return err({ code: "wrong_audience"',
        replace: '  if (payload.aud === undefined) {\n    return err({ code: "wrong_audience"',
      },
    ],
    suite: "unit",
    killedBy: "is rejected when aud is a list that merely includes the gateway",
  },
  {
    name: "broker: accepts a replayed client assertion",
    edits: [
      {
        file: "packages/broker/src/client-auth.ts",
        find: '    return err(oauthError("invalid_client", "client assertion replayed"));',
        replace: "",
      },
    ],
    suite: "unit",
    killedBy: "refuses a client assertion that was already used",
  },
  {
    name: "broker: accepts a replayed admin command",
    edits: [
      {
        file: "packages/broker/src/admin.ts",
        find: ' return err("command replayed");',
        replace: ";",
      },
    ],
    suite: "unit",
    killedBy: "works once: a captured command cannot be replayed",
  },
  {
    name: "broker: refreshes one connection concurrently",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: "      if (!queue.busy) {\n        start(connection, queue, waiter);\n        return;\n      }\n      waiter.timer",
        replace:
          "      if (Date.now() > 0) {\n        start(connection, queue, waiter);\n        return;\n      }\n      waiter.timer",
      },
    ],
    suite: "unit",
    killedBy: "serializes concurrent refreshes so rotation never looks like theft",
  },
  {
    name: "broker: sends an empty scope upstream",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: "    if (scopes.length === 0 && grant.scopes.length > 0) {",
        replace: "    if (scopes.length < 0) {",
      },
    ],
    suite: "unit",
    killedBy: "refuses an empty scope, which upstream would read as 'everything'",
  },
  {
    name: "broker: keeps a token minted while its run was ending",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: '    if (endedRuns.has(request.runId)) return refuse("run_ended", "run ended during refresh");',
        replace: "",
      },
    ],
    suite: "unit",
    killedBy: "does not hand out a token when the run ends while the refresh is in flight",
  },
  {
    name: "broker: leaves a run's upstream tokens live when the run ends",
    edits: [
      {
        file: "packages/broker/src/broker.ts",
        // Since P2-07 a run's tokens are revoked per scope (the run and each lease): revoke none.
        find: "      const batches = await Promise.all(scopes.map((scope) => tokens.revokeRun(scope)));",
        replace: "      const batches = [] as never[];",
      },
    ],
    suite: "unit",
    killedBy: "revokes the run's upstream tokens at the authorization server when the run ends",
  },
  {
    name: "broker: reports the upstream lifetime even past the run's own",
    edits: [
      {
        file: "packages/broker/src/exchange.ts",
        find: "    claims.exp - ctx.now(),\n",
        replace: "",
      },
    ],
    suite: "unit",
    killedBy: "never reports a lifetime beyond the run's, the upstream's or the cap",
  },
  // ---- Added with P0-20: the controls the P0-14b review found unmutated, and
  // ---- one mutation for each finding that was fixed.
  {
    name: "gateway: runs without a session key (session ids become readable)",
    edits: [
      {
        file: "spikes/gateway/docker-compose.yaml",
        find: "    env_file: ./.run/keys/gateway.env\n",
        replace: "",
      },
    ],
    recreate: ["gateway"],
    suite: "e2e",
    killedBy: "session ids are opaque",
  },
  {
    name: "gateway: the access log prints the path with its query string (default)",
    edits: [
      {
        file: "spikes/gateway/gateway/config.yaml",
        find: "      remove:\n        - http.path\n      add:\n        http.path: request.path\n",
        replace: "      add:\n        sf.unused: request.method\n",
      },
    ],
    restart: ["sf-p0-08-gateway"],
    suite: "e2e",
    killedBy: "a token put in a query string never reaches the gateway's access log",
  },
  {
    name: "gateway: the default config also carries a route without rules (GW-01)",
    edits: [
      {
        file: "spikes/gateway/gateway/config.yaml",
        find: "          - name: mcp\n            matches:\n              - path:\n                  exact: /mcp\n",
        replace:
          "          - name: extra\n            matches:\n              - path:\n                  exact: /extra/mcp\n            backends:\n              - mcp:\n                  targets:\n                    - name: tracker\n                      mcp:\n                        host: http://upstream-tracker:59040/mcp\n          - name: mcp\n            matches:\n              - path:\n                  exact: /mcp\n",
      },
    ],
    suite: "e2e",
    killedBy: "has one port, one listener and one route, with every control on and nothing else",
  },
  {
    name: "upstream server: trusts a signed token without asking whether it was revoked (GW-02)",
    edits: [
      {
        file: "packages/broker/src/testing/resource-server.ts",
        find: '  if (!active) return err({ ...seen, reason: "revoked" });\n',
        replace: "",
      },
    ],
    restart: ["sf-p0-08-upstream-tracker", "sf-p0-08-upstream-wiki"],
    suite: "e2e",
    killedBy: "an upstream token that outlives its run is refused by the upstream server itself",
  },
  {
    name: "broker: accepts an upstream token of any lifetime (GW-02)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: "    if (lifetime > maxTtl) {",
        replace: "    if (lifetime > Number.MAX_SAFE_INTEGER) {",
      },
    ],
    suite: "unit",
    killedBy: "refuses a token that outlives the bound set for its upstream, and revokes it",
  },
  {
    name: "broker: revokes only the token it last cached when a run ends (GW-03)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: "      cache.delete(runId);\n      return retire([...(outstanding.get(runId) ?? [])]);",
        replace:
          "      const cached = [...(cache.get(runId)?.values() ?? [])].map((entry) => entry.issuance);\n      cache.delete(runId);\n      return retire(cached);",
      },
    ],
    suite: "unit",
    killedBy: "accounts for every live issuance across an early refresh and run teardown",
  },
  {
    name: "broker: forgets a token whose revocation failed (GW-04)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: "        if (done) forget(issuance);",
        replace: "        forget(issuance);",
      },
    ],
    suite: "unit",
    killedBy: "finishes outstanding revocations when teardown is retried after recovery",
  },
  {
    name: "broker: treats a scope that is not a string as an omitted scope (GW-05)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: "    if (fields.scope !== undefined) {",
        replace: '    if (typeof fields.scope === "string") {',
      },
    ],
    suite: "unit",
    killedBy: "rejects a token response with a present but incorrectly typed scope",
  },
  {
    name: "broker: repeats the provider's error text in its audit detail (GW-06)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: '      const known = typeof fields.error === "string" && OAUTH_ERROR_CODES.has(fields.error);',
        replace: '      const known = typeof fields.error === "string";',
      },
    ],
    suite: "unit",
    killedBy: "keeps provider diagnostic strings out of error details passed to the audit sink",
  },
  {
    name: "broker: preflight checks that a connection exists, not its scopes (GW-07)",
    edits: [
      {
        file: "packages/broker/src/broker.ts",
        find: "        const missingScopes = scopes.filter((scope) => !granted.includes(scope));",
        replace: "        const missingScopes = scopes.filter(() => false);",
      },
    ],
    suite: "unit",
    killedBy: "blocks run start when the stored grant lacks a scope required by the profile",
  },
  {
    name: "broker: keeps serving cached tokens after a connection's grant is replaced (GW-08)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: "      const dropped = invalidate(connection);\n      // The write takes",
        replace: "      const dropped: Issuance[] = [];\n      // The write takes",
      },
    ],
    suite: "unit",
    killedBy: "revalidates cached scope after a connection is replaced with a narrower grant",
  },
  {
    name: "broker: caches a token whose grant was replaced while it was being fetched (GW-08)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: '    if (!current()) return refuse("unavailable", "connection changed during refresh");\n',
        replace: "",
      },
    ],
    suite: "unit",
    killedBy:
      "discards a refresh that was in flight when the grant changed, and keeps the new grant",
  },
  {
    // Two layers stop a queued request of an ended run: it is cancelled when
    // the run ends, and it checks again when its turn comes. Either alone is enough.
    name: "broker: a queued request still refreshes after its run ended (GW-09, both layers)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: '          giveUp(queue, waiter, { code: "run_ended", detail: "run ended" });',
        replace: "",
      },
      {
        file: "packages/broker/src/upstream.ts",
        find: '        if (endedRuns.has(request.runId)) return fail("run_ended", "run ended");\n        // Another caller',
        replace: "        // Another caller",
      },
    ],
    suite: "unit",
    killedBy: "discards an ended run's queued refresh before spending another provider call",
  },
  {
    name: "broker: lets a request wait for its connection without limit (GW-09)",
    edits: [
      {
        file: "packages/broker/src/upstream.ts",
        find: "        maxQueueWaitMs,\n      );",
        replace: "        2 ** 30,\n      );",
      },
    ],
    suite: "unit",
    killedBy: "refuses a request whose turn does not come in time, and never sends it",
  },
  {
    name: "model proxy: reserves budget for a revoked run (MP-01)",
    edits: [
      {
        file: "packages/model-proxy/src/registry.ts",
        find: '    if (s.revoked) return { ok: false, code: "revoked", reason: "run revoked" };\n',
        replace: "",
      },
    ],
    suite: "unit",
    killedBy: "checks run liveness at budget reservation before dispatch",
  },
  {
    name: "model proxy: claims a run only after hashing its token (MP-02)",
    edits: [
      {
        file: "packages/model-proxy/src/registry.ts",
        find: "    this.#byRun.set(grant.runId, { state });\n    const token = newToken();",
        replace: "    const token = newToken();",
      },
      {
        file: "packages/model-proxy/src/registry.ts",
        find: "    this.#byHash.set(hash, { state });\n    return token;",
        replace:
          "    this.#byRun.set(grant.runId, { state });\n    this.#byHash.set(hash, { state });\n    return token;",
      },
    ],
    suite: "unit",
    killedBy: "issues at most one model credential across concurrent coordinator retries",
  },
  {
    name: "model proxy: charges nothing when a successful answer reports no usage (MP-03)",
    edits: [
      {
        file: "packages/model-proxy/src/proxy.ts",
        find: "  if (!billed || (reported !== undefined && final && totalTokens(reported) > 0)) {",
        replace: "  if (billed || !billed) {",
      },
    ],
    suite: "unit",
    killedBy: "accounts for billable output when a successful response omits usage",
  },
];

// Compose runs the gateways as the invoking user (see docker-compose.yaml).
const ENV = {
  ...process.env,
  SF_UID: process.env.SF_UID ?? String(process.getuid?.() ?? 1000),
  SF_GID: process.env.SF_GID ?? String(process.getgid?.() ?? 1000),
};

function run(command: string, args: readonly string[], cwd: string) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: ENV,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status ?? 1, output: `${result.stdout}\n${result.stderr}` };
}

const COMPOSE = [
  "compose",
  "-f",
  "docker-compose.yaml",
  "-f",
  "negative-controls/docker-compose.yaml",
];

async function waitForStack(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const [gateway, negative, broker, tracker, wiki] = await Promise.all([
        fetch("http://127.0.0.1:59000/mcp", { method: "POST" }),
        fetch(`http://127.0.0.1:${process.env.SF_NEGATIVE_GATEWAY_PORT ?? 59002}/no-rules/mcp`, {
          method: "POST",
        }),
        fetch("http://127.0.0.1:59020/healthz"),
        fetch("http://127.0.0.1:59040/healthz"),
        fetch("http://127.0.0.1:59041/healthz"),
      ]);
      // The broker reports healthy before it has stored its connections; give it a moment.
      if (gateway.status === 401 && negative.status === 401 && broker.ok && tracker.ok && wiki.ok) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return;
      }
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("stack did not come back up");
}

/** Makes the running stack match the files on disk: restarts containers, recreates services. */
async function reload(mutation: Mutation): Promise<void> {
  const restart = mutation.restart ?? [];
  const recreate = mutation.recreate ?? [];
  if (restart.length === 0 && recreate.length === 0) return;
  if (restart.length > 0) {
    const result = run("docker", ["restart", ...restart], SPIKE);
    if (result.status !== 0) throw new Error(`docker restart failed: ${result.output}`);
  }
  if (recreate.length > 0) {
    const result = run(
      "docker",
      [...COMPOSE, "up", "-d", "--force-recreate", "--no-deps", ...recreate],
      SPIKE,
    );
    if (result.status !== 0) throw new Error(`docker compose up failed: ${result.output}`);
  }
  await waitForStack();
}

function test(suite: Mutation["suite"]) {
  return suite === "unit"
    ? run("bun", ["test", "packages/broker", "packages/model-proxy"], REPO)
    : run("bun", ["test", "./test", "./negative-controls"], SPIKE);
}

function apply(edit: Edit, source: string, mutation: string): string {
  const occurrences = source.split(edit.find).length - 1;
  if (occurrences === 0 || (!edit.all && occurrences !== 1)) {
    throw new Error(`${mutation}: expected to find the code once, found it ${occurrences} times`);
  }
  return edit.all
    ? source.replaceAll(edit.find, edit.replace)
    : source.replace(edit.find, edit.replace);
}

const survivors: string[] = [];
for (const mutation of MUTATIONS) {
  const originals = new Map<string, string>();
  const mutated = new Map<string, string>();
  for (const edit of mutation.edits) {
    const path = `${REPO}${edit.file}`;
    if (!originals.has(path)) originals.set(path, readFileSync(path, "utf8"));
    const source = mutated.get(path) ?? originals.get(path) ?? "";
    mutated.set(path, apply(edit, source, mutation.name));
  }
  let outcome: ReturnType<typeof test>;
  try {
    for (const [path, contents] of mutated) writeFileSync(path, contents);
    await reload(mutation);
    outcome = test(mutation.suite);
  } finally {
    for (const [path, contents] of originals) writeFileSync(path, contents);
    await reload(mutation);
  }
  // Bun prints each failure where it happens and again in its summary.
  const failures = [
    ...new Set(
      outcome.output
        .split("\n")
        .filter((line) => line.startsWith("(fail)"))
        .map((line) => line.replace(/^\(fail\) /, "").replace(/ \[[\d.]+ms\]$/, "")),
    ),
  ];
  const killed = outcome.status !== 0 && failures.some((line) => line.includes(mutation.killedBy));
  console.log(`${killed ? "KILLED  " : "SURVIVED"}  ${mutation.name}`);
  console.log(`          ${mutation.suite}: ${failures.length} test(s) failed`);
  for (const failure of failures.slice(0, 4)) console.log(`            - ${failure}`);
  if (failures.length > 4) console.log(`            ... and ${failures.length - 4} more`);
  if (!killed) {
    survivors.push(mutation.name);
    console.log(`          expected a failure in: ${mutation.killedBy}`);
  }
}

// The files are restored; make sure the unmutated code still passes.
const clean = test("unit");
if (clean.status !== 0) throw new Error("unit tests fail after restoring the files");

console.log(`\n${MUTATIONS.length - survivors.length}/${MUTATIONS.length} mutations killed`);
if (survivors.length > 0) {
  console.error(`survivors: ${survivors.join("; ")}`);
  process.exit(1);
}
