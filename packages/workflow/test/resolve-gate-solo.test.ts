import type { FactoryEvent } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { agent, owner, requester, reviewer, type SetupOptions, setup } from "./fixture.ts";

const ofType = <T extends FactoryEvent["type"]>(events: FactoryEvent[], type: T) =>
  events.filter((e): e is Extract<FactoryEvent, { type: T }> => e.type === type);

describe("solo-mode resolve_gate on inconclusive gates", () => {
  it("allows the solo owner to settle their own inconclusive soft_mandatory gate as pass", async () => {
    const t = await setup({ gates: [{ outcome: "inconclusive", gate: "fail_to_pass" }] });
    const runId = await t.submit({ requester: owner });
    await t.drain();
    const v = await t.view(runId);
    expect(v.status).toBe("awaiting_input");
    expect(v.current.kind).toBe("inconclusive");
    const hash = v.artifacts.change?.hash as string;

    // Written reason >= 10 trimmed chars is still required.
    expect(
      await t.act(
        runId,
        {
          kind: "resolve_gate",
          gate: "fail_to_pass",
          artifactHash: hash,
          pass: true,
          reason: "   short   ",
        },
        owner,
      ),
    ).toMatchObject({ ok: false, error: { code: "reason_required" } });

    // Agent can never settle a gate even in solo mode.
    expect(
      await t.act(
        runId,
        {
          kind: "resolve_gate",
          gate: "fail_to_pass",
          artifactHash: hash,
          pass: true,
          reason: "Docs-only change reviewed by hand.",
        },
        agent,
      ),
    ).toMatchObject({ ok: false });

    // Non-owner user without override rights is still refused.
    expect(
      await t.act(
        runId,
        {
          kind: "resolve_gate",
          gate: "fail_to_pass",
          artifactHash: hash,
          pass: true,
          reason: "Docs-only change reviewed by hand.",
        },
        reviewer,
      ),
    ).toMatchObject({ ok: false, error: { code: "not_eligible" } });

    // Solo owner settles their own inconclusive soft_mandatory gate.
    const res = await t.act(
      runId,
      {
        kind: "resolve_gate",
        gate: "fail_to_pass",
        artifactHash: hash,
        pass: true,
        reason: "  Docs-only change; no test file change expected.  ",
      },
      owner,
    );
    expect(res.ok).toBe(true);
    await t.drain();

    expect((await t.view(runId)).current).toMatchObject({
      kind: "approval",
      stage: { id: "review" },
    });
    const resolved = ofType(await t.events(runId), "gate.inconclusive_resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.payload).toMatchObject({
      gate: "fail_to_pass",
      artifactHash: hash,
      resolution: "pass",
      reason: "Docs-only change; no test file change expected.",
    });
    expect((await t.checkLog()).matches).toBe(true);
  });

  it("allows the solo owner to settle their own inconclusive soft_mandatory gate as fail and feeds it back", async () => {
    const t = await setup({
      gates: [{ outcome: "inconclusive", gate: "fail_to_pass" }, "satisfied"],
    });
    const runId = await t.submit({ requester: owner });
    await t.drain();
    const v = await t.view(runId);
    const hash = v.artifacts.change?.hash as string;

    const res = await t.act(
      runId,
      {
        kind: "resolve_gate",
        gate: "fail_to_pass",
        artifactHash: hash,
        pass: false,
        reason: "This bug fix still needs a regression test.",
      },
      owner,
    );
    expect(res.ok).toBe(true);
    await t.drain();

    const resolved = ofType(await t.events(runId), "gate.inconclusive_resolved");
    expect(resolved[0]?.payload).toMatchObject({
      gate: "fail_to_pass",
      resolution: "fail",
      reason: "This bug fix still needs a regression test.",
    });
    const retry = ofType(await t.events(runId), "stage.retry_scheduled")[0]?.payload;
    expect(retry).toMatchObject({
      cause: "gate_failed",
      gate: "fail_to_pass",
      fingerprint: "inconclusive:fail_to_pass",
    });
    expect((await t.view(runId)).current).toMatchObject({ kind: "approval" });
    expect((await t.checkLog()).matches).toBe(true);
  });

  it("still enforces separation of duties for non-owner requesters in solo mode", async () => {
    const t = await setup({ gates: [{ outcome: "inconclusive", gate: "fail_to_pass" }] });
    const runId = await t.submit({ requester });
    await t.drain();
    const hash = (await t.view(runId)).artifacts.change?.hash as string;

    expect(
      await t.act(
        runId,
        {
          kind: "resolve_gate",
          gate: "fail_to_pass",
          artifactHash: hash,
          pass: true,
          reason: "Confirmed manually that no test is needed.",
        },
        requester,
      ),
    ).toMatchObject({ ok: false, error: { code: "separation_of_duties" } });
  });

  it("keeps separation of duties for hard_mandatory inconclusive gates and waivers in solo mode", async () => {
    // hard_mandatory inconclusive gate ('tests' is hard_mandatory in dev.issue-to-pr)
    const hard = await setup({ gates: [{ outcome: "inconclusive", gate: "tests" }] });
    const hardRunId = await hard.submit({ requester: owner });
    await hard.drain();
    const hardHash = (await hard.view(hardRunId)).artifacts.change?.hash as string;

    expect(
      await hard.act(
        hardRunId,
        {
          kind: "resolve_gate",
          gate: "tests",
          artifactHash: hardHash,
          pass: true,
          reason: "Trying to self-resolve a hard mandatory gate.",
        },
        owner,
      ),
    ).toMatchObject({ ok: false, error: { code: "separation_of_duties" } });

    // waive_gate on a failed soft_mandatory gate still enforces separation of duties
    const fail = {
      outcome: "failed",
      gate: "diff_limits",
      fingerprint: "diff_limits:big",
    } as const;
    const waive = await setup({ gates: [fail, fail] });
    const waiveRunId = await waive.submit({ requester: owner });
    await waive.drain();
    const waiveHash = (await waive.view(waiveRunId)).artifacts.change?.hash as string;

    expect(
      await waive.act(
        waiveRunId,
        {
          kind: "waive_gate",
          gate: "diff_limits",
          artifactHash: waiveHash,
          reason: "Trying to self-waive a failed soft mandatory gate.",
        },
        owner,
      ),
    ).toMatchObject({ ok: false, error: { code: "separation_of_duties" } });
  });
  it("limits the solo self-resolution exception to the configured owner when other override actors exist", async () => {
    const other = reviewer;
    const resolve = (artifactHash: string) =>
      ({
        kind: "resolve_gate",
        gate: "fail_to_pass",
        artifactHash,
        pass: true,
        reason: "Docs-only change; no test file change expected.",
      }) as const;
    const inconclusive = {
      gates: [{ outcome: "inconclusive", gate: "fail_to_pass" }],
    } satisfies SetupOptions;

    // Another override actor can't settle their own inconclusive soft_mandatory gate.
    const own = await setup({ ...inconclusive, overrideActors: [owner, other] });
    const ownRun = await own.submit({ requester: other });
    await own.drain();
    const ownHash = (await own.view(ownRun)).artifacts.change?.hash as string;
    expect((await own.view(ownRun)).current.kind).toBe("inconclusive");
    expect(await own.act(ownRun, resolve(ownHash), other)).toMatchObject({
      ok: false,
      error: { code: "separation_of_duties" },
    });

    // The same override actor can still settle a gate on a run they didn't request or start.
    const theirs = await setup({ ...inconclusive, overrideActors: [owner, other] });
    const theirsRun = await theirs.submit({ requester });
    await theirs.drain();
    const theirsHash = (await theirs.view(theirsRun)).artifacts.change?.hash as string;
    expect((await theirs.act(theirsRun, resolve(theirsHash), other)).ok).toBe(true);

    // The configured owner can still settle their own gate with other override actors configured.
    const owned = await setup({ ...inconclusive, overrideActors: [owner, other] });
    const ownedRun = await owned.submit({ requester: owner });
    await owned.drain();
    const ownedHash = (await owned.view(ownedRun)).artifacts.change?.hash as string;
    expect((await owned.act(ownedRun, resolve(ownedHash), owner)).ok).toBe(true);
    await owned.drain();
    expect((await owned.view(ownedRun)).current).toMatchObject({ kind: "approval" });
    expect((await owned.checkLog()).matches).toBe(true);
  });
});
