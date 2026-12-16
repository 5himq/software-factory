import type { ApprovalAsk, RunDetailResponse } from "@agentrail/contracts";
import { createClient } from "@agentrail/sdk";
import { describe, expect, it, vi } from "vitest";
import { createRunReviewController } from "../src/review/controller.ts";
import { numberedLines } from "../src/review/diff-parser.ts";
import { browserUrl, transcriptTrace } from "../src/review/model.ts";

const hash = `sha256:${"a".repeat(64)}`;
const spec = `sha256:${"b".repeat(64)}`;
const headSha = "c".repeat(40);
const diff = {
  artifactHash: hash,
  path: "src/lib.ts",
  side: "new" as const,
  line: 8,
  body: "Test this branch.",
};
const gate = { artifactHash: hash, gate: "unit", reason: "Known flaky test" };
const approval = {
  approvalId: "approval",
  status: "open",
  bindsTo: [
    { name: "change", hash },
    { name: "plan", hash: spec },
  ],
  viewer: { canDecide: true },
};
const ask: ApprovalAsk = {
  approvalId: "approval",
  policy: "standard",
  approving: [
    { name: "change", hash, type: "git/change" },
    { name: "plan", hash: spec, type: "text/spec" },
  ],
  quorum: { required: 1, received: 0 },
  friction: { viewArtifact: false, channels: ["mobile_push"], reason: false },
};

function review(
  status: RunDetailResponse["run"]["status"] = "awaiting_approval",
  riskTier = "low",
  role: "maintainer" | "reviewer" = "maintainer",
  authenticate = true,
) {
  const writes: { url: string; method: string; body: unknown; key: string | null }[] = [];
  const authenticateOverride = vi.fn(async () => authenticate);
  const client = createClient({
    bearer: "test-token-mobile",
    baseUrl: "https://factory.example",
    fetch: async (url, init) => {
      if (init.method === "POST" || init.method === "DELETE") {
        writes.push({
          url,
          method: init.method,
          body: init.body ? JSON.parse(String(init.body)) : null,
          key: new Headers(init.headers).get("idempotency-key"),
        });
        return Response.json({ ok: true, reviewId: "review" });
      }
      if (url.includes("/blobs/")) return new Response("Lines");
      if (url.endsWith("/inbox"))
        return Response.json([{ kind: "approval", run: { id: "r_demo" }, approval: ask }]);
      return Response.json({
        run: {
          id: "r_demo",
          riskTier,
          status,
          artifact: { name: "change", type: "git/change", hash, git: { commit: headSha } },
        },
        approvals: status === "awaiting_approval" ? [approval] : [],
        events: [],
        evidence: [
          {
            approving: ask.approving,
            gates: [
              {
                name: "unit",
                state: "done",
                result: "fail",
                enforcement: "soft_mandatory",
                artifactHash: hash,
              },
              { name: "judge", state: "done", result: "inconclusive", artifactHash: hash },
            ],
          },
        ],
        question: status === "awaiting_input" ? { questionId: "q" } : undefined,
      });
    },
  });
  const controller = createRunReviewController({
    client,
    role,
    authenticateOverride,
    runId: "r_demo",
    deviceSessionId: "session",
    serverOrigin: "https://factory.example",
  });
  return { controller, writes, authenticateOverride };
}

describe("mobile review actions", () => {
  it("anchors deleted, added and context lines across asymmetric hunks", () => {
    expect(
      numberedLines({ header: "@@ -4,2 +8,3 @@", lines: ["-a", "+b", "+c", " d"] }).map((l) => [
        l.side,
        l.line,
      ]),
    ).toEqual([
      ["old", 4],
      ["new", 8],
      ["new", 9],
      ["new", 10],
    ]);
  });
  for (const decision of ["request_changes", "approve"] as const)
    it(`batches bound diff and plan comments into ${decision}`, async () => {
      const { controller, writes } = review();
      await controller.reload();
      expect(controller.addDiffComment(diff)).toBe(false);
      await controller.loadDiff(hash);
      await controller.loadDiff(spec);
      expect(controller.addDiffComment({ ...diff, path: "../untrusted" })).toBe(false);
      expect(controller.addDiffComment(diff)).toBe(true);
      expect(controller.addPlanComment(spec, 2, "Explain the rollout")).toBe(true);
      expect((await controller.submit(decision, "Review the comments")).ok).toBe(true);
      expect(writes[0]?.body).toMatchObject({
        kind: "decide",
        decision,
        diffComments: [diff],
        comments: [{ line: 2, text: "Explain the rollout" }],
      });
      expect(controller.getSnapshot().diffComments).toEqual([]);
    });
  it("sends guidance with diff comments and an explicit live mode", async () => {
    const { controller, writes } = review("running");
    await controller.reload();
    await controller.loadDiff(hash);
    expect(controller.addDiffComment(diff)).toBe(true);
    await controller.act({ kind: "guide", message: "Use the review", live: "next_turn" });
    expect(writes[0]?.body).toEqual({
      kind: "guide",
      message: "Use the review",
      live: "next_turn",
      diffComments: [diff],
    });
  });
  it("requires the current question id", async () => {
    const { controller, writes } = review("awaiting_input");
    await controller.reload();
    for (const questionId of ["old", "q"])
      await controller.act({ kind: "answer", text: "Yes", questionId });
    expect(writes.map((w) => w.body)).toEqual([{ kind: "answer", text: "Yes", questionId: "q" }]);
  });
  it("requires a current diff and device authentication for medium-risk overrides", async () => {
    const { controller, writes, authenticateOverride } = review("blocked", "medium");
    const waiver = { kind: "waive_gate" as const, ...gate };
    await controller.reload();
    await controller.act({ kind: "rerun_gate", gate: "unit" });
    expect((await controller.act(waiver)).ok).toBe(false);
    await controller.loadDiff(hash);
    controller.markDiffViewed("", hash);
    expect((await controller.act(waiver)).ok).toBe(true);
    expect(authenticateOverride).toHaveBeenCalledTimes(1);
    expect(writes.map((w) => w.body)).toEqual([{ kind: "rerun_gate", gate: "unit" }, waiver]);
  });
  it("prevents high, unclassified, unauthenticated and reviewer overrides", async () => {
    for (const { controller, writes } of [
      review("blocked", "high"),
      review("blocked", "unknown"),
      review("blocked", "low", "maintainer", false),
      review("blocked", "low", "reviewer"),
    ]) {
      await controller.reload();
      await controller.act({ kind: "waive_gate", ...gate });
      await controller.act({ kind: "resolve_gate", ...gate, gate: "judge", pass: true });
      expect(writes).toHaveLength(0);
    }
  });
  it("resolves only inconclusive evidence and binds previews to the git head", async () => {
    const { controller, writes } = review("blocked");
    await controller.reload();
    await controller.act({ kind: "resolve_gate", ...gate, gate: "judge", pass: false });
    await controller.requestPreview();
    await controller.stopPreview("review");
    expect(writes[0]?.body).toMatchObject({ kind: "resolve_gate", gate: "judge", pass: false });
    expect(writes[1]?.body).toEqual({ artifactHash: hash, headSha, key: writes[1]?.key });
    expect(writes[2]?.method).toBe("DELETE");
    expect(writes[2]?.url.endsWith("/previews/review")).toBe(true);
    expect(browserUrl("javascript:alert(1)")).toBeUndefined();
  });
  it("skips malformed transcript records", () => {
    expect(
      transcriptTrace(
        '{"turn":1,"seq":2,"type":"turn.started"}\nbad\n{"turn":1,"seq":9,"type":"turn.completed"}',
      ),
    ).toEqual([{ label: "Turn 1", start: 2, end: 9 }]);
  });
});

import { applyQuickCommand, createRunsController } from "../src/runs/controller.ts";

describe("mobile task composer", () => {
  const command = {
    id: "cover",
    label: "Tests",
    titleTemplate: "Cover ",
    prompt: "Exercise boundary cases",
    workflow: "test",
    labels: ["coverage"],
  };
  const draft = applyQuickCommand({ title: "", repo: " org/demo " }, command);
  const estimate = {
    usd: { low: 1, expected: 2, high: 3 },
    minutes: { low: 2, expected: 3, high: 4 },
    basis: { kind: "history", runs: 5 },
    byStage: [],
  };
  it("loads presets and sends identical normalized estimate and creation inputs", async () => {
    const sent: unknown[] = [];
    const client = createClient({
      bearer: "test-token-runs",
      fetch: async (url, init) => {
        if (url.endsWith("/quick-commands")) return Response.json({ commands: [command] });
        if (!init.body) return Response.json([]);
        sent.push(JSON.parse(String(init.body)));
        return Response.json(
          url.endsWith("/estimate")
            ? estimate
            : { ok: true, runId: "r_existing", workItemId: "w_id", duplicate: true },
        );
      },
    });
    const runs = createRunsController(client, 1);
    expect((await runs.load()).commands).toEqual([command]);
    const result = await new Promise((resolve) => {
      runs.estimate({ title: "obsolete" }, resolve);
      runs.estimate(draft, resolve);
    });
    expect(result).toEqual({ ok: true, value: estimate });
    expect(await runs.submit(draft)).toMatchObject({
      ok: true,
      value: { duplicate: true, runId: "r_existing" },
    });
    const expected = {
      title: "Cover",
      repo: "org/demo",
      workflow: "test",
      body: command.prompt,
      labels: command.labels,
    };
    expect(sent).toEqual([expected, expected]);
  });
  it("ignores late estimates, blocks blank titles and reports role refusal", async () => {
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const obsolete = vi.fn();
    const client = createClient({
      fetch: async (url, init) => {
        if (url.endsWith("/estimate")) {
          if (String(init.body).includes("first")) {
            start();
            return pending;
          }
          return Response.json(estimate);
        }
        return Response.json({ error: "Forbidden" }, { status: 403 });
      },
    });
    const runs = createRunsController(client, 1);
    runs.estimate({ title: "first" }, obsolete);
    await started;
    const current = new Promise((resolve) => runs.estimate(draft, resolve));
    finish(Response.json(estimate));
    await current;
    expect(obsolete).not.toHaveBeenCalled();
    expect((await runs.submit({ title: " " })).ok).toBe(false);
    expect(await runs.submit(draft)).toMatchObject({
      ok: false,
      error: { status: 403, message: expect.stringContaining("role") },
    });
  });
});
