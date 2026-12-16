import { API_ROUTES as routes, type TeamPolicyPut } from "@agentrail/contracts";
import { expect, it } from "vitest";
import { createClient } from "../src/index.ts";

const policy: TeamPolicyPut = {
  policy: { apiVersion: "factory/v1beta1", kind: "TeamPolicy", spec: {} },
  expect: 0,
};

it("requires advertised dry-run support before PUT and verifies the response", async () => {
  const methods: string[] = [];
  let supported = false,
    marked = false;
  const client = createClient({
    fetch: async (url, init) => {
      methods.push(init.method ?? "GET");
      if (init.method !== "PUT")
        return Response.json(
          { version: 0 },
          { headers: supported ? { "x-factory-dry-run": "1" } : {} },
        );
      expect(url.endsWith("?dryRun=true")).toBe(true);
      expect(new Headers(init.headers).get("x-factory-dry-run")).toBe("1");
      expect(JSON.parse(String(init.body))).toEqual(policy);
      return Response.json(
        marked
          ? { dryRun: true, impacts: [], summary: { ok: 0, raised: 0, refused: 0 } }
          : { version: 1 },
      );
    },
  });
  expect(await client.putTeamPolicy(policy, { dryRun: true })).toMatchObject({
    ok: false,
    error: { code: "dry_run_unsupported" },
  });
  expect(methods).toEqual(["GET"]);
  supported = true;
  expect((await client.putTeamPolicy(policy, { dryRun: true })).ok).toBe(false);
  marked = true;
  expect(await client.putTeamPolicy(policy, { dryRun: true })).toMatchObject({
    ok: true,
    value: { dryRun: true },
  });
});
it("uses the contract routes, preserves credentials, repeated groups, bodies and error details", async () => {
  let path = "",
    method = "",
    body: unknown;
  const origin = "https://factory.test";
  const client = createClient({
    baseUrl: origin,
    bearer: "test-token-sdk",
    cookie: "sid=test-session",
    headers: { "x-test": "sdk" },
    fetch: async (url, init) => {
      path = url.slice(origin.length);
      method = init.method ?? "GET";
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer test-token-sdk");
      expect(headers.get("cookie")).toBe("sid=test-session");
      expect(headers.get("x-test")).toBe("sdk");
      if (method !== "GET") {
        expect(headers.get("origin")).toBe(origin);
        body = JSON.parse(String(init.body));
      }
      return Response.json(
        { error: "Admin role required", code: "role_required", needs: ["admin"] },
        { status: 403 },
      );
    },
  });
  await client.listLedger({ group: ["one", "two"] });
  expect(path).toBe(`${routes.ledger}?group=one&group=two`);
  await client.getContext("id/2");
  expect(path).toBe(routes.contextRecord.replace(":id", "id%2F2"));
  for (const [request, route] of [
    [() => client.listUsers(), routes.users],
    [() => client.listNodes(), routes.nodes],
    [() => client.getTeamPolicy(), routes.teamPolicy],
    [() => client.listContext(), routes.context],
    [() => client.listConnections(), routes.connections],
    [() => client.getFindings(), routes.findingsReports],
  ] as const) {
    expect(await request()).toMatchObject({
      ok: false,
      error: { status: 403, code: "role_required", details: { needs: ["admin"] } },
    });
    expect(path).toBe(route);
  }
  const command = { kind: "set_default_role" as const, role: null };
  await client.sendDirectoryCommand(command);
  expect([method, path, body]).toEqual(["POST", routes.users, command]);
  await client.putTeamPolicy(policy);
  expect([method, path, body]).toEqual(["PUT", routes.teamPolicy, policy]);
});
it("returns blob bytes and maps transport and decoding failures", async () => {
  expect(
    await createClient({ fetch: async () => new Response(new Uint8Array([0, 255])) }).getBlob(
      "hash",
    ),
  ).toEqual({ ok: true, value: new Uint8Array([0, 255]) });
  expect(
    await createClient({
      fetch: async () => {
        throw new Error("unavailable");
      },
    }).health(),
  ).toMatchObject({ ok: false, error: { code: "transport_error" } });
  expect(await createClient({ fetch: async () => new Response("invalid") }).health()).toMatchObject(
    { ok: false, error: { code: "invalid_response" } },
  );
});
it("parses SSE comments, named events, multi-line data, split CRLFs and split UTF-8", async () => {
  const msg = {
    node: "demo",
    seq: 1,
    id: "demo:1",
    hlc: "0000000000000001-00000000-demo",
    actor: { kind: "system", component: "test" },
    stream: "run:r_demo",
    type: "test.recorded",
    typeVersion: 1,
    occurredAt: "2026-11-24T00:00:00Z",
    payload: { name: "café" },
  };
  const text = `: heartbeat\r\nevent: message\r\nid: demo:1\r\n${JSON.stringify(msg, null, 1)
    .split("\n")
    .map((line) => `data: ${line}\r\n`)
    .join("")}\r\n`;
  const bytes = new TextEncoder().encode(text);
  const client = createClient({
    fetch: async (url, init) => {
      expect(url.endsWith("/runs/r_demo/events")).toBe(true);
      expect(new Headers(init.headers).get("last-event-id")).toBe("demo:0");
      let idx = 0;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (idx === bytes.length) controller.close();
            else controller.enqueue(bytes.subarray(idx, ++idx));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const seen = [];
  for await (const item of client.streamEvents({ runId: "r_demo", lastEventId: "demo:0" }))
    seen.push(item);
  expect(seen).toEqual([msg]);
});

it("cancels a pending stream read even for a transport that ignores AbortSignal", async () => {
  const opened = Promise.withResolvers<void>();
  const controller = new AbortController();
  let cancelled = false;
  const sdk = createClient({
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull() {
            opened.resolve();
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  });
  const pending = sdk.streamEvents({ signal: controller.signal }).next();
  await opened.promise;
  controller.abort();
  expect((await pending).done).toBe(true);
  expect(cancelled).toBe(true);
});
it("finds reports that cite a given run and creates a context record", async () => {
  const sdk = createClient({
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (path === routes.context) {
        const input = JSON.parse(String(init.body));
        expect(input.content.title).toBe("A note");
        return Response.json({ recordId: "ctx_a", revision: 1, digest: "test-digest" });
      }
      if (path === routes.findingsReports)
        return Response.json([
          { id: "first", report: { json: "a" } },
          { id: "second", report: { json: "b" } },
        ]);
      return Response.json({
        findings: [{ runs: [{ runId: path.endsWith("/a") ? "r_match" : "r_other" }] }],
      });
    },
  });
  expect(await sdk.getFindings("r_match")).toMatchObject({ ok: true, value: [{ id: "first" }] });
  expect(
    await sdk.recordContext({
      kind: "note",
      content: { scope: { level: "team" }, title: "A note", body: "Review" },
    }),
  ).toMatchObject({ ok: true, value: { recordId: "ctx_a" } });
});

it("maps factory mobile reads and writes and keeps the preview key across retries", async () => {
  const calls: unknown[] = [];
  const client = createClient({
    bearer: "test-token-sdk",
    workspaceId: "ws",
    onUnauthorized: async () => true,
    fetch: async (url, init) => {
      const headers = new Headers(init.headers);
      calls.push([new URL(url).pathname, init.method ?? "GET", headers.get("idempotency-key")]);
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      if (calls.length === 1) return new Response(null, { status: 401 });
      return Response.json({});
    },
  });
  const target = {
    key: "test-key",
    artifactHash: "sha256:" + "a".repeat(64),
    headSha: "b".repeat(40),
  };
  expect((await client.requestRunPreview("r_demo", target)).ok).toBe(true);
  expect((await client.stopRunPreview("r_demo", "rv_one")).ok).toBe(true);
  await client.listResources();
  await client.listQuickCommands();
  await client.getBudgets();
  await client.listFindingsReports();
  await client.listBenchmarks();
  await client.getBenchmarkSuite("a/b");
  await client.pruneResources();
  await client.createWorkItem({ title: "Test" });
  await client.estimateWorkItem({ title: "Test" });
  await client.actOnRun("r_demo", { kind: "cancel" });
  const preview = routes.runPreviews.replace(":id", "r_demo");
  expect(calls).toEqual([
    [preview, "POST", target.key],
    [preview, "POST", target.key],
    [preview + "/rv_one", "DELETE", null],
    ...[
      routes.resources,
      routes.quickCommands,
      routes.budgets,
      routes.findingsReports,
      routes.benchmarks,
      routes.benchmarks + "/a%2Fb",
    ].map((path) => [path, "GET", null]),
    ...[
      routes.resourcesPrune,
      routes.workItems,
      routes.estimate,
      routes.runActions.replace(":id", "r_demo"),
    ].map((path) => [path, "POST", expect.any(String)]),
  ]);
});
