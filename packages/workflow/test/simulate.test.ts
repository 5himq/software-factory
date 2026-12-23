import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type GateScript,
  type ScriptedDecision,
  type SimulationResult,
  scenarioNameErrors,
  simulate,
} from "../src/index.ts";
import { compileWith } from "./fixture.ts";

const workflow = async () => {
  const w = (await compileWith()).get("dev.issue-to-pr");
  if (!w) throw new Error("no workflow");
  return w;
};
const path = (r: SimulationResult) =>
  r.path.map((s) => (s.skipped ? `(${s.stage.id})` : `${s.stage.id}#${s.stage.attempt}`));

describe("simulate", () => {
  it("walks the stage graph for a scripted scenario without running anything", async () => {
    const result = await simulate(
      await workflow(),
      { title: "Fix the parser", repo: "acme/app" },
      {
        triage: { risk: "medium" },
        gates: ["failed", "satisfied"],
        approvals: {
          review: [
            { decision: "request_changes", comment: "Add a test for whitespace." },
            "approve",
          ],
        },
      },
    );
    expect(result.status).toBe("succeeded");
    expect(path(result)).toEqual([
      "triage#1",
      "plan#1",
      "plan_review#1",
      "implement#1",
      "implement#2",
      "open_pr#1",
      "review#1",
      "implement#3",
      "open_pr#2",
      "review#2",
      "mark_ready#1",
      "merge#1",
      "verify_live#1",
    ]);
    expect(result.actions.map((a) => `${a.kind}:${a.stage}`)).toEqual([
      "approve:plan_review",
      "request_changes:review",
      "approve:review",
    ]);
    const retries = result.events.flatMap((e) =>
      e.type === "stage.retry_scheduled" ? [e.payload.cause] : [],
    );
    expect(retries).toEqual(["gate_failed", "changes_requested"]);
    expect(result.replayMatches).toBe(true);
  });

  it("advances past retry backoff timers for retryable effects and finishes succeeded", async () => {
    const result = await simulate(
      await workflow(),
      { title: "Retry merge", repo: "acme/app" },
      { effects: { "github.merge_pull_request": ["retryable", "ok"] } },
    );
    expect(result.status).toBe("succeeded");
    expect(path(result)).toContain("merge#1");
    expect(path(result)).toContain("verify_live#1");
    const mergeEvents = result.events.filter(
      (e) =>
        (e.type === "effect.failed" || e.type === "effect.succeeded") &&
        e.payload.effect === "github.merge_pull_request",
    );
    expect(mergeEvents.map((e) => e.type)).toEqual(["effect.failed", "effect.succeeded"]);
    expect(result.replayMatches).toBe(true);
  });

  it("stops where a person would have to act that the scenario doesn't cover", async () => {
    const same = { outcome: "failed", gate: "tests", fingerprint: "same" } as const;
    const blocked = await simulate(await workflow(), { title: "x" }, { gates: [same, same] });
    expect([blocked.status, blocked.reason]).toEqual(["blocked", "gate_failed"]);
    const rejected = await simulate(
      await workflow(),
      { title: "x" },
      { approvals: { review: ["reject"] } },
    );
    expect(rejected.status).toBe("rejected");
  });

  it("holds the engine's invariants for any scenario (property)", async () => {
    const w = await workflow();
    const gate = fc.constantFrom<GateScript>("satisfied", "failed", "error", "inconclusive", {
      outcome: "failed",
      gate: "tests",
      fingerprint: "same",
    });
    const decision = fc.constantFrom<ScriptedDecision>("approve", "request_changes", "reject");
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("low", "medium", "high" as const),
        fc.array(gate, { maxLength: 4 }),
        fc.array(decision, { maxLength: 3 }),
        fc.array(decision, { maxLength: 3 }),
        fc.constantFrom(0, 50, 900),
        async (risk, gates, plan, review, lines) => {
          const r = await simulate(
            w,
            { title: "Property" },
            {
              triage: { risk },
              gates,
              approvals: { plan_review: plan, review },
              change: { paths: ["src/a.ts"], linesChanged: lines, filesChanged: 1 },
            },
          );
          expect(r.replayMatches).toBe(true);
          let ended = false;
          const satisfied = new Map<string, string[]>();
          let change: string | undefined;
          for (const e of r.events) {
            if (e.type === "run.status_changed") {
              expect(ended).toBe(false);
              if (
                ["succeeded", "no_op", "rejected", "failed", "expired", "canceled"].includes(
                  e.payload.to,
                )
              )
                ended = true;
              if (["blocked", "awaiting_input", "awaiting_approval"].includes(e.payload.to))
                expect(e.payload.waiting).toBeDefined();
            }
            if (
              e.type === "artifact.recorded" &&
              e.typeVersion === 1 &&
              e.payload.manifest.type === "git/change"
            )
              change = e.payload.manifest.hash;
            if (e.type === "approval.satisfied")
              satisfied.set(
                e.payload.approvalId,
                e.payload.bindsTo.map((b) => b.hash),
              );
            if (e.type === "approval.invalidated") satisfied.delete(e.payload.approvalId);
            // An effector that needs approval acts only on the current change, under an approval bound to it.
            if (e.type === "effect.requested" && e.payload.kind === "effector") {
              expect(e.payload.artifactHash).toBe(change);
              expect(satisfied.get(e.payload.approvalId ?? "")).toContain(change);
            }
          }
          const tier = r.events.flatMap((e) =>
            e.type === "run.risk_classified" ? [e.payload.tier] : [],
          );
          const order = ["low", "medium", "high"];
          for (let i = 1; i < tier.length; i++)
            expect(order.indexOf(tier[i] as string)).toBeGreaterThanOrEqual(
              order.indexOf(tier[i - 1] as string),
            );
          if (tier.at(-1) !== "low" && r.status === "succeeded")
            expect(path(r)).toContain("plan_review#1");
        },
      ),
      { numRuns: 25 },
    );
  }, 60_000);

  it("rejects scenario names that match no stage, effector or gate", async () => {
    const w = await workflow();
    const scenario = {
      approvals: { reveiw: ["reject" as const] },
      agents: { implment: ["submit" as const] },
      effects: { "github.merge": ["fail" as const] },
      gates: [{ outcome: "failed" as const, gate: "no_such_gate" }],
    };
    expect(scenarioNameErrors(w, scenario)).toEqual([
      "approvals.reveiw: no approval stage in this workflow",
      "agents.implment: no agent stage in this workflow",
      "effects.github.merge: no effect stage uses this effector",
      "gates[0].gate: no gate named no_such_gate in this workflow",
    ]);
    await expect(simulate(w, { title: "Typo" }, scenario)).rejects.toThrow(/invalid scenario/);
    expect(
      scenarioNameErrors(w, {
        approvals: { review: ["approve"] },
        agents: { implement: ["submit"] },
        effects: { "github.merge_pull_request": ["ok"] },
      }),
    ).toEqual([]);
  });
});
