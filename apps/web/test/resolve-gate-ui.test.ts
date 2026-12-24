import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { toActionRequest } from "../src/data/actions.ts";
import type { FactoryClient, RunAction } from "../src/data/client.ts";
import { toRunDetail } from "../src/data/contract-map.ts";
import { createDemoBackend } from "../src/data/demo/backend.ts";
import { OWNER, REQUESTER } from "../src/data/demo/scenarios.ts";
import { createFixtureClient } from "../src/data/fixture-client.ts";
import { FactoryProvider } from "../src/data/react.tsx";
import { actionsOf, type Viewer } from "../src/model/access.ts";
import type { GateEvidence, RunDetail } from "../src/model/types.ts";
import {
  GatesTab,
  ResolveGateDialog,
  resolveGateAccess,
  submitGateResolution,
} from "../src/screens/run/GatesTab.tsx";
import { manualScheduler, NOW } from "./helpers.ts";

const makeRun = (): RunDetail => {
  const run = createDemoBackend({ now: () => NOW }).detail("r_a14", OWNER);
  if (!run) throw new Error("Expected a demo run");
  return toRunDetail(run);
};

const gate = (
  name: string,
  result: GateEvidence["result"],
  overrides: Partial<GateEvidence> = {},
): GateEvidence => ({
  gate: name,
  result,
  artifactHash: "sha256:test-artifact",
  enforcement: "soft_mandatory",
  kind: "builtin.fail_to_pass",
  summary: "No new or changed test file found.",
  ...overrides,
});

const soloClient = () => createFixtureClient({ scheduler: manualScheduler() });

function withViewer(base: FactoryClient, viewer: Viewer): FactoryClient {
  return {
    ...base,
    me: () => ({ id: viewer.id, name: viewer.id, handle: viewer.id, kind: "user" }),
    viewer: () => viewer,
  };
}

const within = (el: ReactNode, client: FactoryClient = soloClient()) =>
  // biome-ignore lint/correctness/noChildrenProp: FactoryProvider requires children in its props type.
  renderToStaticMarkup(createElement(FactoryProvider, { client, children: el }));

describe("resolveGateAccess", () => {
  const softInconclusive = gate("fail_to_pass", "inconclusive", {
    enforcement: "soft_mandatory",
  });
  const hardInconclusive = gate("tests", "inconclusive", {
    enforcement: "hard_mandatory",
  });

  it("allows the solo owner to resolve their own inconclusive soft_mandatory gate", () => {
    expect(
      resolveGateAccess(
        softInconclusive,
        { state: "awaiting_input", requesterId: "u_owner" },
        true,
        { mode: "solo", id: "u_owner" },
      ),
    ).toEqual({ visible: true, disabled: false });
  });

  it("disables self-resolution on hard_mandatory gates in solo mode", () => {
    expect(
      resolveGateAccess(
        hardInconclusive,
        { state: "awaiting_input", requesterId: "u_owner" },
        true,
        { mode: "solo", id: "u_owner" },
      ),
    ).toEqual({
      visible: true,
      disabled: true,
      disabledReason: "The requester can't resolve their own gate",
    });
  });

  it("enforces separation of duties in team mode even for soft_mandatory gates", () => {
    expect(
      resolveGateAccess(softInconclusive, { state: "awaiting_input", requesterId: "u_max" }, true, {
        mode: "team",
        id: "u_max",
      }),
    ).toEqual({
      visible: true,
      disabled: true,
      disabledReason: "The requester can't resolve their own gate",
    });
    expect(
      resolveGateAccess(softInconclusive, { state: "awaiting_input", requesterId: "u_max" }, true, {
        mode: "team",
        id: "u_olivia",
      }),
    ).toEqual({ visible: true, disabled: false });
  });

  it("hides Resolve gate when the run isn't waiting on an inconclusive gate", () => {
    const independent = { mode: "team", id: "u_olivia" } as const;
    // An inconclusive advisory gate doesn't stop the run, which moved on to approval.
    expect(
      resolveGateAccess(
        gate("ai_review", "inconclusive", { enforcement: "advisory" }),
        { state: "awaiting_approval", requesterId: "u_max" },
        true,
        independent,
      ),
    ).toEqual({ visible: false, disabled: false });
    for (const state of ["awaiting_approval", "running", "verifying", "blocked"] as const) {
      expect(
        resolveGateAccess(softInconclusive, { state, requesterId: "u_max" }, true, independent),
      ).toEqual({ visible: false, disabled: false });
    }
    // awaiting_input for a question, not for an inconclusive gate.
    expect(
      resolveGateAccess(
        softInconclusive,
        { state: "awaiting_input", statusReason: "input_requested", requesterId: "u_max" },
        true,
        independent,
      ),
    ).toEqual({ visible: false, disabled: false });
    // Waiting on an inconclusive gate: offered.
    expect(
      resolveGateAccess(
        softInconclusive,
        { state: "awaiting_input", statusReason: "gate_inconclusive", requesterId: "u_max" },
        true,
        independent,
      ),
    ).toEqual({ visible: true, disabled: false });
  });

  it("hides Resolve gate when capability is missing, gate is not inconclusive, or run ended", () => {
    expect(
      resolveGateAccess(
        softInconclusive,
        { state: "awaiting_input", requesterId: "u_other" },
        false,
        { mode: "team", id: "u_priya" },
      ),
    ).toEqual({ visible: false, disabled: false });
    expect(
      resolveGateAccess(
        gate("fail_to_pass", "fail"),
        { state: "blocked", requesterId: "u_other" },
        true,
        { mode: "solo", id: "u_owner" },
      ),
    ).toEqual({ visible: false, disabled: false });
    expect(
      resolveGateAccess(softInconclusive, { state: "canceled", requesterId: "u_other" }, true, {
        mode: "solo",
        id: "u_owner",
      }),
    ).toEqual({ visible: false, disabled: false });
  });
});

describe("GatesTab resolve_gate UI", () => {
  it("renders an enabled Resolve gate button for a solo owner on their own inconclusive soft_mandatory gate", () => {
    const client = soloClient();
    const run = makeRun();
    const hash = run.artifact?.hash;
    if (!hash) throw new Error("Expected an artifact");
    const html = within(
      createElement(GatesTab, {
        run: {
          ...run,
          state: "awaiting_input",
          statusReason: "gate_inconclusive",
          requesterId: client.me().id,
          evidence: [
            gate("fail_to_pass", "inconclusive", {
              artifactHash: hash,
              enforcement: "soft_mandatory",
            }),
            gate("tests", "pass", { artifactHash: hash, enforcement: "hard_mandatory" }),
          ],
        },
      }),
      client,
    );
    expect(html).toContain("Resolve gate…");
    expect(html).not.toContain("The requester can&#x27;t resolve their own gate");
    expect(html).toContain("1 inconclusive");
  });

  it("disables Resolve gate for a team-mode maintainer who requested the run, and hides it for roles without gates.operate", () => {
    const run = makeRun();
    const hash = run.artifact?.hash;
    if (!hash) throw new Error("Expected an artifact");
    const inconclusiveRun: RunDetail = {
      ...run,
      state: "awaiting_input",
      statusReason: "gate_inconclusive",
      requesterId: "u_max",
      evidence: [
        gate("fail_to_pass", "inconclusive", {
          artifactHash: hash,
          enforcement: "soft_mandatory",
        }),
      ],
    };

    const maxTeamClient = withViewer(soloClient(), {
      mode: "team",
      id: "u_max",
      roles: ["maintainer"],
      can: actionsOf(["maintainer"]),
    });
    const maxHtml = within(createElement(GatesTab, { run: inconclusiveRun }), maxTeamClient);
    expect(maxHtml).toContain("Resolve gate…");
    expect(maxHtml).toContain("The requester can&#x27;t resolve their own gate");

    const oliviaTeamClient = withViewer(soloClient(), {
      mode: "team",
      id: "u_olivia",
      roles: ["maintainer"],
      can: actionsOf(["maintainer"]),
    });
    const oliviaHtml = within(createElement(GatesTab, { run: inconclusiveRun }), oliviaTeamClient);
    expect(oliviaHtml).toContain("Resolve gate…");
    expect(oliviaHtml).not.toContain("The requester can&#x27;t resolve their own gate");

    const priyaTeamClient = withViewer(soloClient(), {
      mode: "team",
      id: "u_priya",
      roles: ["requester"],
      can: actionsOf(["requester"]),
    });
    const priyaHtml = within(createElement(GatesTab, { run: inconclusiveRun }), priyaTeamClient);
    expect(priyaHtml).not.toContain("Resolve gate…");
  });

  it("does not render Resolve gate for non-inconclusive gates or ended runs", () => {
    const run = makeRun();
    const hash = run.artifact?.hash;
    if (!hash) throw new Error("Expected an artifact");
    const passingHtml = within(
      createElement(GatesTab, {
        run: {
          ...run,
          state: "awaiting_approval",
          evidence: [gate("fail_to_pass", "pass", { artifactHash: hash })],
        },
      }),
    );
    expect(passingHtml).not.toContain("Resolve gate…");

    const endedHtml = within(
      createElement(GatesTab, {
        run: {
          ...run,
          state: "canceled",
          evidence: [gate("fail_to_pass", "inconclusive", { artifactHash: hash })],
        },
      }),
    );
    expect(endedHtml).not.toContain("Resolve gate…");
  });

  it("renders ResolveGateDialog with verdict selector, reason input, and disabled submit when reason is empty", () => {
    const html = within(
      createElement(ResolveGateDialog, {
        gate: gate("fail_to_pass", "inconclusive"),
        runId: "r_a14",
        onClose: () => {},
      }),
    );
    expect(html).toContain("Resolve fail_to_pass");
    expect(html).toContain("No new or changed test file found.");
    expect(html).toContain('aria-label="Gate resolution verdict"');
    expect(html).toContain("Fail");
    expect(html).toContain("Pass");
    expect(html).toContain("Resolve as fail");
    expect(html).toContain('data-reason-ok="false"');
  });
});

describe("demo and fixture self-resolution by mode", () => {
  const settle = (
    backend: ReturnType<typeof createDemoBackend>,
    actor: typeof OWNER,
    gateName: string,
  ) => {
    const stored = backend.peek("r_a05");
    const row = stored?.evidence[0]?.gates.find((g) => g.name === gateName);
    if (!stored || !row) throw new Error(`Expected ${gateName} gate on r_a05`);
    stored.workItem.requester = actor;
    row.enforcement = "soft_mandatory";
    row.result = "inconclusive";
    return backend.act(
      "r_a05",
      {
        kind: "resolve_gate",
        gate: gateName,
        artifactHash: row.artifactHash,
        pass: true,
        reason: "Docs-only change verified manually.",
      },
      actor,
    );
  };

  it("refuses a team-mode requester settling their own soft_mandatory gate in the demo backend", () => {
    const team = createDemoBackend({ now: () => NOW, solo: false });
    expect(settle(team, OWNER, "ai_review")).toMatchObject({ code: "separation_of_duties" });
    const teamOther = createDemoBackend({ now: () => NOW, solo: false });
    expect(settle(teamOther, REQUESTER, "ai_review")).toMatchObject({
      code: "separation_of_duties",
    });
    // Solo mode: only the solo owner may settle their own gate.
    const soloOther = createDemoBackend({ now: () => NOW, solo: true });
    expect(settle(soloOther, REQUESTER, "ai_review")).toMatchObject({
      code: "separation_of_duties",
    });
    const soloOwner = createDemoBackend({ now: () => NOW });
    expect(settle(soloOwner, OWNER, "ai_review")).toEqual({ ok: true });
  });
});

describe("submitGateResolution & fixture client flow", () => {
  it("validates reason length before calling client.act and trims submitted reasons", async () => {
    const act = vi.fn<FactoryClient["act"]>().mockResolvedValue({ ok: true, value: undefined });
    const target = gate("fail_to_pass", "inconclusive", { artifactHash: "sha256:abc" });

    // Empty / short / whitespace reasons are rejected client-side without calling act.
    expect(await submitGateResolution({ act }, "r_1", target, "pass", "")).toMatchObject({
      ok: false,
    });
    expect(
      await submitGateResolution({ act }, "r_1", target, "pass", "   too short  "),
    ).toMatchObject({
      ok: false,
    });
    expect(act).not.toHaveBeenCalled();

    // Pass verdict submits pass: true with trimmed reason.
    expect(
      await submitGateResolution(
        { act },
        "r_1",
        target,
        "pass",
        "  Docs-only change verified by hand.  ",
      ),
    ).toEqual({ ok: true, value: undefined });
    expect(act).toHaveBeenLastCalledWith("r_1", {
      kind: "resolve_gate",
      gate: "fail_to_pass",
      artifactHash: "sha256:abc",
      pass: true,
      reason: "Docs-only change verified by hand.",
    } satisfies RunAction);

    // Fail verdict submits pass: false.
    expect(
      await submitGateResolution(
        { act },
        "r_1",
        target,
        "fail",
        "Missing regression test coverage.",
      ),
    ).toEqual({ ok: true, value: undefined });
    expect(act).toHaveBeenLastCalledWith("r_1", {
      kind: "resolve_gate",
      gate: "fail_to_pass",
      artifactHash: "sha256:abc",
      pass: false,
      reason: "Missing regression test coverage.",
    } satisfies RunAction);

    // Server errors are surfaced cleanly.
    act.mockResolvedValueOnce({ ok: false, error: "That version is no longer the current one." });
    expect(
      await submitGateResolution({ act }, "r_1", target, "pass", "Docs-only change verified."),
    ).toEqual({ ok: false, error: "That version is no longer the current one." });
  });

  it("resolves an inconclusive soft_mandatory gate end-to-end through the action mapper and demo backend", async () => {
    const backend = createDemoBackend({ now: () => NOW });
    const stored = backend.peek("r_a05");
    const row = stored?.evidence[0]?.gates.find((g) => g.name === "ai_review");
    if (!stored || !row) throw new Error("Expected ai_review gate on r_a05");
    // Simulate solo owner as the requester with an inconclusive soft_mandatory gate.
    stored.workItem.requester = OWNER;
    row.enforcement = "soft_mandatory";
    row.result = "inconclusive";
    const hash = row.artifactHash;

    const client: Pick<FactoryClient, "act"> = {
      async act(runId, action) {
        const mapped = toActionRequest(action);
        if (!mapped.ok) return mapped;
        const outcome = backend.act(runId, mapped.request, OWNER);
        return outcome.ok ? { ok: true, value: undefined } : { ok: false, error: outcome.error };
      },
    };

    // Stale artifactHash is rejected.
    expect(
      await submitGateResolution(
        client,
        "r_a05",
        { gate: "ai_review", artifactHash: "sha256:stale" },
        "pass",
        "Docs-only change verified manually.",
      ),
    ).toMatchObject({ ok: false });

    // Valid pass resolution succeeds and updates the gate result on the run detail.
    expect(
      await submitGateResolution(
        client,
        "r_a05",
        { gate: "ai_review", artifactHash: hash },
        "pass",
        "Docs-only change verified manually.",
      ),
    ).toEqual({ ok: true, value: undefined });

    const after = backend.detail("r_a05", OWNER);
    const updated = after?.evidence[0]?.gates.find((g) => g.name === "ai_review");
    expect(updated?.result).toBe("pass");

    // Resolving an already-settled gate is rejected.
    expect(
      await submitGateResolution(
        client,
        "r_a05",
        { gate: "ai_review", artifactHash: hash },
        "fail",
        "Attempting to settle a second time.",
      ),
    ).toMatchObject({ ok: false });
  });
});
