import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BlockedActions } from "../src/components/agent/BlockedActions.tsx";
import { ALL_ACTIONS } from "../src/data/client.ts";
import { toRunDetail } from "../src/data/contract-map.ts";
import { createDemoBackend } from "../src/data/demo/backend.ts";
import { createDemoConnections } from "../src/data/demo/connections.ts";
import { OWNER } from "../src/data/demo/scenarios.ts";
import { createFixtureClient } from "../src/data/fixture-client.ts";
import { FactoryProvider } from "../src/data/react.tsx";
import { blockedActions, noRetryReason } from "../src/model/phase.ts";
import type { GateEvidence } from "../src/model/types.ts";
import { ConnectionsScreen } from "../src/screens/ConnectionsScreen.tsx";
import { DecisionTab } from "../src/screens/run/DecisionTab.tsx";
import { GatesTab, sortGatesForTriage } from "../src/screens/run/GatesTab.tsx";
import { manualScheduler, NOW } from "./helpers.ts";

const detail = () => {
  const run = createDemoBackend({ now: () => NOW }).detail("r_a14", OWNER);
  if (!run) throw new Error("Expected a blocked demo run");
  return toRunDetail(run);
};

const gate = (name: string, result: GateEvidence["result"]): GateEvidence => ({
  gate: name,
  result,
  artifactHash: "test-artifact",
  enforcement: "soft_mandatory",
  kind: "command",
  summary: name,
});

const client = () => createFixtureClient({ scheduler: manualScheduler() });
const within = (el: ReactNode, factory = client()) =>
  // biome-ignore lint/correctness/noChildrenProp: FactoryProvider requires children in its props type.
  renderToStaticMarkup(createElement(FactoryProvider, { client: factory, children: el }));

describe("gate triage", () => {
  it("prioritizes evidence without mutating the input or reordering peers", () => {
    const advisory: GateEvidence = {
      ...gate("advisory-findings", "pass"),
      enforcement: "advisory",
      findings: [{ severity: "low", message: "Review this change" }],
    };
    const evidence = Object.freeze([
      gate("passing", "pass"),
      gate("pending", "pending"),
      gate("error", "error"),
      advisory,
      gate("inconclusive", "inconclusive"),
      gate("waived", "waived"),
      gate("failure", "fail"),
      gate("running", "running"),
      gate("skipped", "not_run"),
      { ...gate("clean-advisory", "pass"), enforcement: "advisory" as const },
    ]);
    expect(sortGatesForTriage(evidence).map((g) => g.gate)).toEqual([
      "error",
      "failure",
      "inconclusive",
      "advisory-findings",
      "pending",
      "running",
      "passing",
      "waived",
      "skipped",
      "clean-advisory",
    ]);
  });

  it("highlights a failing gate above a pass and shows its evidence and actions", () => {
    const run = detail();
    const hash = run.artifact?.hash;
    if (!hash) throw new Error("Expected an artifact");
    const html = within(
      createElement(GatesTab, {
        run: {
          ...run,
          evidence: [
            { ...gate("passing", "pass"), artifactHash: hash },
            { ...gate("failing", "fail"), artifactHash: hash, reproduce: "make test" },
            gate("old-failure", "fail"),
          ],
        },
      }),
    );
    expect(html).toContain("1 failing</strong> · 1 passed");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Needs attention");
    expect(html).toContain('data-gate="failing" data-gate-attention="true"');
    expect(html).toContain('data-gate="passing"');
    expect(html.indexOf('data-gate="failing"')).toBeLessThan(html.indexOf('data-gate="passing"'));
    expect(html).toContain("Re-run gate");
    expect(html).toContain("Waive gate…");
    expect(html).toContain("Reproduce");
    expect(html).toContain("earlier versions");
  });
});

describe("legacy run decisions", () => {
  it("shows the shared root cause card for a blocked run", () => {
    const html = within(createElement(DecisionTab, { run: detail(), onTab: () => {} }));
    expect(html).toContain('aria-label="Root cause"');
    expect(html).toContain('data-check-status="confirmed"');
  });

  it("surfaces the diff as the next approval step", () => {
    const run = detail();
    const factory = client();
    const hash = run.artifact?.hash;
    if (!hash) throw new Error("Expected an artifact");
    const html = within(
      createElement(DecisionTab, {
        run: {
          ...run,
          state: "awaiting_approval",
          risk: "medium",
          approvals: [],
          policy: {
            groupLabel: "Reviewers",
            eligible: [factory.me().id],
            required: 1,
            exclude: [],
          },
          evidence: [{ ...gate("passing", "pass"), artifactHash: hash }],
        },
        onTab: () => {},
      }),
      factory,
    );
    expect(html).toContain("Next: View the diff of this version to unlock approval");
  });
});

describe("blocked-run recovery", () => {
  it("keeps guidance, waiving and cancel available for a gate failure", () => {
    const run = detail();
    const block = run.blocked;
    if (!block) throw new Error("Expected a blocked run");
    const html = renderToStaticMarkup(
      createElement(BlockedActions, {
        reason: block.reason,
        label: "gate failed",
        detail: block.detail,
        actions: blockedActions(run, ALL_ACTIONS, run.evidence),
        noRetry: noRetryReason(run),
        onAction: () => {},
      }),
    );
    expect(html).toContain('aria-label="Run recovery"');
    expect(html).toContain('data-blocked-reason="gate_failed"');
    expect(html).toContain('data-action="guide"');
    expect(html).toContain(">Guide the agent<");
    expect(html).toContain(">Waive a gate<");
    expect(html).toContain(">Cancel the run<");
    expect(html).toContain("data-no-retry");
    expect(html).not.toContain('data-action="retry"');
  });

  it("provides a copy control for the connection command", () => {
    const html = renderToStaticMarkup(
      createElement(BlockedActions, {
        reason: "needs_connection",
        label: "needs connection",
        detail: "The run needs Sentry.",
        actions: [{ id: "retry", label: "Check again", hint: "Check the connection now." }],
        connect: { command: "factory connect sentry", text: "The factory checks again." },
        onAction: () => {},
      }),
    );
    expect(html).toContain('data-connect="factory connect sentry"');
    expect(html).toContain("<code>factory connect sentry</code>");
    expect(html).toContain(">Copy command<");
    expect(html).toContain(">Check again<");
  });

  it("explains the blocked run on its deep link and highlights unconnected servers", () => {
    const data = createDemoConnections(() => NOW).list(OWNER.id);
    const live = { data, error: undefined, reload: () => {} };
    const html = within(createElement(ConnectionsScreen, { initial: "sentry", live }));
    expect(html).toContain(
      "A run is waiting on <strong>sentry</strong>. Connect it below — the factory re-checks automatically and resumes the run.",
    );
    expect(html).toContain('data-server="sentry" data-connection-attention="true"');
    expect(html).not.toContain('data-server="github" data-connection-attention="true"');
    expect(within(createElement(ConnectionsScreen, { live }))).not.toContain("A run is waiting");
  });
});
