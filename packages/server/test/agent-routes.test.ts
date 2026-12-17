import { type ActionRefusal, API_ROUTES, type RunActionRequest } from "@agentrail/contracts";
import { type Coordinator, hashBytes } from "@agentrail/workflow";
import { describe, expect, it, vi } from "vitest";
import { toEvents } from "../src/index.ts";
import { demoApp, demoEvents, NOW, ORIGIN, OWNER } from "./helpers.ts";

const hash = `sha256:${"a".repeat(64)}`;
const reason = "A written explanation";
const actionPath = API_ROUTES.runActions.replace(":id", "r_demo913");
const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const form = { title: "Show delivery attempts", repo: "demo/repo", labels: ["feature"] };
const estimate = {
  usd: { low: 0.1, expected: 0.2, high: 0.3 },
  minutes: { low: 1, expected: 2, high: 3 },
  basis: { kind: "prices" as const, note: "List prices" },
  byStage: [],
};
function handlers() {
  return {
    submitWorkItem: vi.fn<Coordinator["submitWorkItem"]>(async () => ({
      ok: true,
      value: { workItemId: "w_demo", runId: "r_demo", duplicate: false },
    })),
    estimate: vi.fn<Coordinator["estimate"]>(async () => ({ ok: true, value: estimate })),
    act: vi.fn<Coordinator["act"]>(async () => ({ ok: true, value: undefined })),
  };
}

describe("agent API", () => {
  it("lists work items, with a snapshot cursor", async () => {
    // Work item reads are part of the agent API and require a coordinator.
    const { request, source } = demoApp({ coordinator: handlers() });
    const res = await request(API_ROUTES.workItems);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-factory-event-head")).toBe(await source.head());
    expect(await res.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ runIds: ["r_demo913"] })]),
    );
  });

  it("submits and estimates the web form through the coordinator", async () => {
    const coordinator = handlers();
    const { request } = demoApp({ coordinator });
    const created = await request(API_ROUTES.workItems, post(form));
    expect(created.status).toBe(202);
    expect(await created.json()).toEqual({
      ok: true,
      workItemId: "w_demo",
      runId: "r_demo",
      duplicate: false,
    });
    await request(API_ROUTES.workItems, post(form));
    const [first, second] = coordinator.submitWorkItem.mock.calls.map(([input]) => input);
    expect(first).toMatchObject({
      ...form,
      requester: OWNER,
      source: { type: "factory.web", deliveryId: expect.any(String) },
      dedupeKey: expect.any(String),
    });
    expect(first?.dedupeKey).toEqual(second?.dedupeKey);
    expect(first?.source.deliveryId).not.toBe(second?.source.deliveryId);
    const res = await request(API_ROUTES.estimate, post(form));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(estimate);
    expect(coordinator.estimate.mock.calls[0]?.[0]).toMatchObject(form);
  });

  it("validates the form on both POST routes and supports unavailable handlers", async () => {
    const { request } = demoApp();
    for (const path of [API_ROUTES.workItems, API_ROUTES.estimate]) {
      for (const bad of [
        {},
        { title: " " },
        { ...form, requester: OWNER },
        { ...form, labels: [1] },
        { ...form, params: [] },
        { ...form, repo: "single" },
      ])
        expect((await request(path, post(bad))).status).toBe(400);
      expect((await request(path, post(form))).status).toBe(501);
    }
    expect((await request(API_ROUTES.workflows)).status).toBe(501);
    expect((await request(API_ROUTES.blob.replace(":hash", hash))).status).toBe(501);
  });

  it("serves workflows from the provider", async () => {
    const value = [
      {
        name: "demo",
        version: 1,
        digest: hash,
        source: { path: "demo.yaml" },
        stages: [],
        intake: [],
      },
    ];
    const { request, source } = demoApp({ workflows: async () => value });
    const res = await request(API_ROUTES.workflows);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-factory-event-head")).toBe(await source.head());
    expect(await res.json()).toEqual(value);
  });

  it("enforces Host on each new route and Origin on both new POSTs", async () => {
    const { request } = demoApp();
    for (const path of [
      API_ROUTES.workItems,
      API_ROUTES.workflows,
      API_ROUTES.blob.replace(":hash", hash),
    ])
      expect((await request(path, { host: "evil.example" })).status).toBe(403);
    for (const path of [API_ROUTES.workItems, API_ROUTES.estimate]) {
      expect((await request(path, post(form, { host: "evil.example" }))).status).toBe(403);
      expect((await request(path, post(form, { origin: "https://evil.example" }))).status).toBe(
        403,
      );
    }
  });
});

const cases: { good: RunActionRequest; bad: unknown }[] = [
  { good: { kind: "rerun_gate" }, bad: { gate: "bad gate" } },
  {
    good: {
      kind: "decide",
      approvalId: "ap_1",
      decision: "approve",
      bindsTo: [{ name: "spec", hash }],
      comments: [{ text: "Looks good", line: 1, quote: "Plan" }],
    },
    bad: { comments: [{ text: "Look", line: 0 }] },
  },
  { good: { kind: "answer", questionId: "q_1", text: "Use HTTPS" }, bad: { text: "" } },
  { good: { kind: "guide", message: "Use HTTPS" }, bad: { message: 1 } },
  {
    good: {
      kind: "decide",
      approvalId: "ap_1",
      decision: "request_changes",
      bindsTo: [{ name: "change", hash }],
      comment: "See the diff",
      diffComments: [{ path: "src/a.ts", side: "old", line: 3, endLine: 4, body: "Keep this" }],
    },
    bad: { diffComments: [{ path: "../a.ts", side: "old", line: 3, body: "Keep this" }] },
  },
  {
    good: {
      kind: "guide",
      message: "See the diff",
      diffComments: [
        { path: "src/a.ts", side: "new", line: 3, body: "Name this", artifactHash: hash },
      ],
    },
    bad: { diffComments: [{ path: "src/a.ts", side: "new", line: 3 }] },
  },
  { good: { kind: "retry" }, bad: { message: "again" } },
  { good: { kind: "cancel", reason }, bad: { reason: null } },
  {
    good: { kind: "waive_gate", gate: "tests", artifactHash: hash, reason },
    bad: { artifactHash: "wrong" },
  },
  {
    good: { kind: "resolve_gate", gate: "tests", artifactHash: hash, reason, pass: false },
    bad: { pass: "false" },
  },
  { good: { kind: "revert", reason }, bad: { reason: "" } },
];
for (const { good, bad } of cases) {
  it(`validates and dispatches ${good.kind}`, async () => {
    const coordinator = handlers();
    const { request } = demoApp({ coordinator });
    const fallback = demoApp({ actions: async () => ({ ok: true }) });
    expect(
      (await request(actionPath, post(good, { "Idempotency-Key": "test-action-key" }))).status,
    ).toBe(202);
    expect(coordinator.act).toHaveBeenCalledWith("r_demo913", good, OWNER, "test-action-key");
    expect((await request(actionPath, post({ ...good, ...(bad as object) }))).status).toBe(400);
    if (good.kind !== "rerun_gate")
      expect((await fallback.request(actionPath, post(good))).status).toBe(501);
    expect((await demoApp().request(actionPath, post(good))).status).toBe(501);
  });
}

it("mints distinct action keys and preserves every refusal code", async () => {
  const coordinator = handlers();
  const { request } = demoApp({ coordinator });
  const codes: ActionRefusal[] = [
    "not_eligible",
    "stale_binding",
    "not_applicable",
    "already_decided",
    "reason_required",
    "separation_of_duties",
  ];
  for (const code of codes) {
    coordinator.act.mockResolvedValue({ ok: false, error: { code, message: "Action refused" } });
    const res = await request(actionPath, post({ kind: "retry" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, code, error: "Action refused" });
  }
  const keys = coordinator.act.mock.calls.map((args) => args[3]);
  expect(keys).toEqual(codes.map(() => expect.any(String)));
  expect(new Set(keys).size).toBe(codes.length);
});

it("serves only referenced blobs and neutralizes active media", async () => {
  const bytes = new TextEncoder().encode("<script>example</script>");
  const get = vi.fn(async () => ({ mediaType: "text/html; charset=utf-8", content: bytes }));
  const { request, source } = demoApp({ blobs: { get } });
  const recorded = demoEvents().find((e) => e.type === "artifact.recorded" && e.typeVersion === 1);
  if (!recorded || recorded.type !== "artifact.recorded" || recorded.typeVersion !== 1)
    throw Error("missing demo artifact");
  const referenced = hashBytes(bytes);
  source.append(
    toEvents(
      [{ ...recorded, payload: { manifest: { ...recorded.payload.manifest, hash: referenced } } }],
      "html",
    ),
  );
  const path = (value: string) => API_ROUTES.blob.replace(":hash", value);
  expect((await request(path(hash))).status).toBe(404);
  // The app reads pinned configurations for approval rules, never an unreferenced blob.
  expect(get).not.toHaveBeenCalledWith(hash);
  const res = await request(path(referenced));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
  expect(res.headers.get("content-security-policy")).toBe("sandbox");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("x-factory-event-head")).toBe(await source.head());
  expect(await res.text()).toBe("<script>example</script>");
  source.append(
    toEvents(
      [
        {
          type: "artifact.tombstoned",
          typeVersion: 1,
          actor: { kind: "system", component: "retention" },
          stream: `artifact:${referenced}`,
          at: NOW,
          payload: { hash: referenced, reason: "retention" },
        },
      ],
      "retention",
    ),
  );
  expect((await request(path(referenced))).status).toBe(410);
  expect(get).toHaveBeenCalledTimes(1);
});
