/**
 * Tests for the Agentrail-inspired setup checklist and failed/blocked run recovery UX.
 * Runs under both Vitest (Node 24) and Bun without a browser DOM.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RootCauseCard } from "../src/components/agent/RootCauseCard.tsx";
import { RunDetailsRail } from "../src/components/agent/RunDetailsRail.tsx";
import { RunFailureHero } from "../src/components/agent/RunFailureHero.tsx";
import { SetupChecklist } from "../src/components/SetupChecklist.tsx";
import { ALL_ACTIONS } from "../src/data/client.ts";
import { toRunDetail } from "../src/data/contract-map.ts";
import { createDemoBackend } from "../src/data/demo/backend.ts";
import { OWNER } from "../src/data/demo/scenarios.ts";
import { diagnoseRun, isAttentionRun, isFailedTerminalRun } from "../src/model/failure.ts";
import { computeSetupProgress, setupBannerSummary } from "../src/model/setup.ts";
import type { RunDetail } from "../src/model/types.ts";
import { NOW } from "./helpers.ts";

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const detail = (id: string, viewer = OWNER): RunDetail => {
  const d = createDemoBackend({ now: () => NOW }).detail(id, viewer);
  if (!d) throw new Error(`no run ${id}`);
  return toRunDetail(d);
};

describe("hosted setup progress & SetupChecklist", () => {
  it("guides a fresh workspace to add model access first", () => {
    const progress = computeSetupProgress({ modelKeyCount: 0, repoCount: 0, onlineRunnerCount: 0 });
    expect(progress.ready).toBe(false);
    expect(progress.requiredDone).toBe(0);
    expect(progress.nextSection).toBe("credentials");
    expect(progress.nextStep?.id).toBe("credentials");

    const banner = setupBannerSummary({ modelKeyCount: 0, repoCount: 0, onlineRunnerCount: 0 });
    expect(banner?.remaining).toBe(2);
    expect(banner?.cta).toBe("Finish setup");
  });

  it("moves focus to repository once model access or an online runner exists", () => {
    const viaKey = computeSetupProgress({ modelKeyCount: 1, repoCount: 0, onlineRunnerCount: 0 });
    expect(viaKey.ready).toBe(false);
    expect(viaKey.nextSection).toBe("repository");
    expect(viaKey.nextStep?.id).toBe("repository");

    const viaRunner = computeSetupProgress({
      modelKeyCount: 0,
      repoCount: 0,
      onlineRunnerCount: 1,
    });
    expect(viaRunner.ready).toBe(false);
    expect(viaRunner.nextStep?.id).toBe("repository");
    expect(viaRunner.steps.find((s) => s.id === "credentials")?.done).toBe(true);

    const banner = setupBannerSummary({ modelKeyCount: 1, repoCount: 0, onlineRunnerCount: 0 });
    expect(banner?.remaining).toBe(1);
    expect(banner?.cta).toBe("Connect repo");
  });

  it("marks workspace ready once required steps are done and unlocks first run", () => {
    const progress = computeSetupProgress(
      { modelKeyCount: 1, repoCount: 1, onlineRunnerCount: 0 },
      { hasRuns: false },
    );
    expect(progress.ready).toBe(true);
    expect(progress.nextStep?.id).toBe("first_run");
    expect(setupBannerSummary({ modelKeyCount: 1, repoCount: 1, onlineRunnerCount: 0 })).toBeNull();
  });

  it("renders circular progress, active step highlight, and inline CLI tabs", () => {
    const progress = computeSetupProgress({ modelKeyCount: 0, repoCount: 1, onlineRunnerCount: 0 });
    const out = html(
      createElement(SetupChecklist, {
        progress,
        onSelectSection: () => {},
        onStartTask: () => {},
        cliTabs: [
          {
            id: "claude",
            label: "Claude Code",
            command: "claude auth login && claude setup-token",
          },
          { id: "codex", label: "Codex", command: "codex login" },
        ],
      }),
    );
    expect(out).toContain('data-setup-ready="false"');
    expect(out).toContain("1/4");
    expect(out).toContain('data-step="credentials" data-done="false" data-active="true"');
    expect(out).toContain("claude auth login &amp;&amp; claude setup-token");
    expect(out).toContain("Claude Code");
    expect(out).toContain("Codex");
  });
});

describe("failed and blocked run diagnosis + Agentrail recovery components", () => {
  it("diagnoses a gate_failed block without offering retry, with confirmed vs ruled-out checks", () => {
    const run = detail("r_a14");
    const diagnosis = diagnoseRun(run, ALL_ACTIONS, { canCreateWork: true });
    if (!diagnosis) throw new Error("expected diagnosis");
    expect(diagnosis.kind).toBe("blocked");
    expect(diagnosis.primaryAction?.id).toBe("guide");
    expect(diagnosis.secondaryActions.some((a) => a.id === "retry")).toBe(false);
    expect(diagnosis.confirmedCount).toBeGreaterThan(0);
    expect(diagnosis.noRetryNote).toContain("Trying again would fail the same way");

    const hero = html(createElement(RunFailureHero, { diagnosis, onAction: () => {} }));
    expect(hero).toContain("Blocked: gate failed");
    expect(hero).toContain('data-recovery-action="guide"');
    expect(hero).not.toContain('data-recovery-action="retry"');
    expect(hero).toContain("data-hero-no-retry");

    const card = html(createElement(RootCauseCard, { diagnosis }));
    expect(card).toContain("Root cause");
    expect(card).toContain("Confirmed");
    expect(card).toContain("Ruled out");
  });

  it("offers retry and limits inspection on a budget_exceeded block", () => {
    const run = detail("r_a07");
    const diagnosis = diagnoseRun(run, ALL_ACTIONS, { canCreateWork: true });
    expect(diagnosis?.primaryAction?.id).toBe("retry");
    expect(diagnosis?.secondaryActions.some((a) => a.id === "sandbox")).toBe(true);
  });

  it("surfaces a clear recovery path for terminal failed runs", () => {
    const base = detail("r_a14");
    const failedRun: RunDetail = {
      ...base,
      state: "failed",
      blocked: undefined,
      statusDetail: "Verifier sandbox exited with status 1.",
    };
    expect(isAttentionRun(failedRun)).toBe(true);
    expect(isFailedTerminalRun(failedRun)).toBe(true);

    const diagnosis = diagnoseRun(failedRun, ALL_ACTIONS, { canCreateWork: true });
    expect(diagnosis?.kind).toBe("failed");
    expect(diagnosis?.primaryAction?.id).toBe("gates");
    expect(diagnosis?.secondaryActions.some((a) => a.id === "new_run")).toBe(true);
  });

  it("links directly to the revert PR when rolling back", () => {
    const run = detail("r_a13");
    const diagnosis = diagnoseRun(run, ALL_ACTIONS);
    expect(diagnosis?.kind).toBe("rolling_back");
    expect(diagnosis?.primaryAction?.id).toBe("revert_pr");
    expect(diagnosis?.primaryAction?.href).toContain("/pull/1081");
  });

  it("returns null for healthy non-failing runs", () => {
    const run = detail("r_a05");
    expect(diagnoseRun(run, ALL_ACTIONS)).toBeNull();
  });

  it("renders RunDetailsRail with clean workflow, cost, and requester rows", () => {
    const run = detail("r_a14");
    const out = html(
      createElement(RunDetailsRail, {
        run,
        people: new Map([[run.requesterId, { id: run.requesterId, name: "Marco Rossi" }]]),
        now: NOW,
      }),
    );
    expect(out).toContain("Run details");
    expect(out).toContain(run.template.name);
    expect(out).toContain("Marco Rossi");
  });

  it("shows workItem.repo instead of raw w_ IDs in RunDetailsRail, and omits Repository when absent", () => {
    const raw = createDemoBackend({ now: () => NOW }).detail("r_a14", OWNER);
    if (!raw) throw new Error("missing r_a14");
    const hostedWithEventRepo = toRunDetail({
      ...raw,
      run: {
        ...raw.run,
        artifact: undefined,
        workItem: {
          id: "w_hosted_123",
          title: raw.run.workItem.title,
          sourceType: "factory.web",
        },
      },
      workItem: undefined,
      evidence: [],
      artifacts: [],
      events: [
        {
          id: "node:1",
          node: "node",
          seq: 1,
          hlc: "2026-04-01T00:00:00.000Z#0000@node",
          stream: `run:${raw.run.id}`,
          type: "work_item.created",
          typeVersion: 1,
          occurredAt: "2026-04-01T00:00:00Z",
          actor: { kind: "system", component: "intake" },
          payload: {
            workItem: {
              id: "w_hosted_123",
              title: raw.run.workItem.title,
              source: { type: "factory.web" },
              requester: { id: "u_marco", kind: "user", displayName: "Marco Rossi" },
              domain: "software",
              repo: "acme/hosted-service",
              createdAt: "2026-04-01T00:00:00Z",
            },
          },
        },
      ],
    });
    expect(hostedWithEventRepo.workItem.repo).toBe("acme/hosted-service");
    const withRepoHtml = html(
      createElement(RunDetailsRail, {
        run: hostedWithEventRepo,
        people: new Map([
          [
            hostedWithEventRepo.requesterId,
            { id: hostedWithEventRepo.requesterId, name: "Marco Rossi" },
          ],
        ]),
        now: NOW,
      }),
    );
    expect(withRepoHtml).toContain("<dt>Repository</dt>");
    expect(withRepoHtml).toContain("<code>acme/hosted-service</code>");
    expect(withRepoHtml).not.toContain("w_hosted_123");

    const withoutRepo: RunDetail = {
      ...hostedWithEventRepo,
      artifact: undefined,
      request: undefined,
      versions: undefined,
      artifactViews: undefined,
      workItem: { id: "w_hosted_456", source: "factory.web", ref: "w_hosted_456" },
    };
    const withoutRepoHtml = html(
      createElement(RunDetailsRail, {
        run: withoutRepo,
        people: new Map([
          [withoutRepo.requesterId, { id: withoutRepo.requesterId, name: "Marco Rossi" }],
        ]),
        now: NOW,
      }),
    );
    expect(withoutRepoHtml).not.toContain("<dt>Repository</dt>");
    expect(withoutRepoHtml).not.toContain("w_hosted_456");
  });
});
