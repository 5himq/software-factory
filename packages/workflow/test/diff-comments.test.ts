import { describe, expect, it } from "vitest";
import { compileFactory, type FactoryDocument } from "../src/index.ts";
import { coordinatorFor } from "./dispatch-harness.ts";
import { factoryYaml, loadAgent, requester, reviewer, runnerYaml } from "./fixture.ts";

const sha = (n: number) => n.toString(16).padStart(40, "0");

const flow: FactoryDocument = {
  file: ".factory/workflows/diff-comments.yaml",
  data: {
    apiVersion: "factory/v1beta1",
    kind: "WorkflowTemplate",
    metadata: { name: "acme.diff-comments", version: 1 },
    spec: {
      artifacts: { change: { type: "git/change" } },
      gates: { tests: { kind: "command", run: "bun test", enforcement: "hard_mandatory" } },
      approvals: { review: { approvers: { static: ["user:reviewer"] }, binds_to: "change" } },
      stages: [
        {
          id: "implement",
          kind: "agent",
          agent: "implementer",
          permissions: "workspace_write",
          outputs: ["change"],
          gates: ["tests"],
        },
        { id: "review", kind: "approval", policy: "review" },
      ],
    },
  },
};

describe("inline diffComments persistence on decide and guide", () => {
  it("records diffComments on request_changes and delivers them as review feedback", async () => {
    const compiled = await compileFactory([factoryYaml(), runnerYaml, flow], { loadAgent });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.error));
    const c = await coordinatorFor({
      factory: compiled.value,
      workflow: "acme.diff-comments",
      specsFrom: "acme.diff-comments",
      ttlMs: 6_000,
    });
    const worker = c.worker("dev-mbp");
    await worker.hello();
    const runId = await c.submit();
    await c.t.drain();
    const assigned = await worker.assigned("a-1");
    c.git.push(assigned.access.git?.id ?? "", assigned.request.pushRef ?? "", sha(1));
    await worker.report(assigned.lease.fence, worker.change(assigned.request, sha(1)));
    await c.t.drain();

    const state = await c.t.view(runId);
    expect(state.current.kind).toBe("approval");
    if (state.current.kind !== "approval" || !state.current.approvalId) {
      throw new Error("expected open approval");
    }
    const approval = state.approvals[state.current.approvalId];
    if (!approval) throw new Error("missing approval");

    const res = await c.t.act(
      runId,
      {
        kind: "decide",
        approvalId: approval.approvalId,
        decision: "request_changes",
        bindsTo: approval.bindsTo,
        diffComments: [
          {
            path: "src/auth.ts",
            side: "new",
            line: 42,
            endLine: 45,
            body: "Avoid logging session tokens.",
          },
        ],
      },
      reviewer,
    );
    expect(res.ok).toBe(true);
    const nextState = await c.t.view(runId);
    const recorded = nextState.approvals[approval.approvalId]?.decisions.at(-1);
    expect(recorded?.comments).toEqual([
      {
        text: "Avoid logging session tokens.",
        line: 42,
        quote: "File: src/auth.ts:42-45",
      },
    ]);
    expect(nextState.lastComment).toContain("File: src/auth.ts:42-45");
    expect(nextState.lastComment).toContain("Avoid logging session tokens.");
  });

  it("appends diffComments to live guide messages", async () => {
    const compiled = await compileFactory([factoryYaml(), runnerYaml, flow], { loadAgent });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.error));
    const c = await coordinatorFor({
      factory: compiled.value,
      workflow: "acme.diff-comments",
      specsFrom: "acme.diff-comments",
      ttlMs: 6_000,
    });
    const worker = c.worker("dev-mbp");
    await worker.hello();
    const runId = await c.submit();
    await c.t.drain();
    const assigned = await worker.assigned("a-1");

    const res = await c.t.act(
      runId,
      {
        kind: "guide",
        message: "Fix the failing assertion.",
        live: "next_turn",
        diffComments: [
          {
            path: "src/parser.ts",
            side: "old",
            line: 18,
            body: "Restore the null check removed here.",
          },
        ],
      },
      requester,
    );
    expect(res.ok).toBe(true);
    const renewed = await worker.renew(assigned.lease.fence);
    if (!renewed.ok) throw new Error("renewal refused");
    const delivered = renewed.value.guidance?.[0]?.message ?? "";
    expect(delivered).toContain("Fix the failing assertion.");
    expect(delivered).toContain("src/parser.ts:18 (removed)");
    expect(delivered).toContain("Restore the null check removed here.");
  });

  it("refuses inline diffComments whose artifactHash is stale", async () => {
    const compiled = await compileFactory([factoryYaml(), runnerYaml, flow], { loadAgent });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.error));
    const c = await coordinatorFor({
      factory: compiled.value,
      workflow: "acme.diff-comments",
      specsFrom: "acme.diff-comments",
      ttlMs: 6_000,
    });
    const worker = c.worker("dev-mbp");
    await worker.hello();
    const runId = await c.submit();
    await c.t.drain();
    const assigned = await worker.assigned("a-1");
    c.git.push(assigned.access.git?.id ?? "", assigned.request.pushRef ?? "", sha(3));
    await worker.report(assigned.lease.fence, worker.change(assigned.request, sha(3)));
    await c.t.drain();

    const state = await c.t.view(runId);
    if (state.current.kind !== "approval" || !state.current.approvalId) {
      throw new Error("expected open approval");
    }
    const approval = state.approvals[state.current.approvalId];
    if (!approval) throw new Error("missing approval");

    const stale = await c.t.act(
      runId,
      {
        kind: "decide",
        approvalId: approval.approvalId,
        decision: "request_changes",
        bindsTo: approval.bindsTo,
        diffComments: [
          {
            path: "src/auth.ts",
            side: "new",
            line: 10,
            body: "Stale comment",
            artifactHash: `sha256:${"f".repeat(64)}`,
          },
        ],
      },
      reviewer,
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("stale_binding");
  });
});
