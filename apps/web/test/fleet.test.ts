import type { DaemonPtySessionView, RunSummary } from "@agentrail/contracts";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AccountFailoverPanel,
  type AccountFailoverPolicy,
  type AccountProfile,
  AGENT_CATALOG,
  buildCoordinatorDag,
  buildFleetDispatchPlan,
  CoordinatorDagView,
  createPromptQueue,
  DEFAULT_ACCOUNT_FAILOVER_POLICY,
  enqueuePrompt,
  FleetLauncherModal,
  flushWithInterrupt,
  popNextForIdle,
  removeQueuedPrompt,
  reorderQueuedPrompt,
  selectNextAccountProfile,
  switchSessionHarness,
} from "../src/fleet/index.ts";

function makeRun(overrides: Partial<RunSummary> & { id: string }): RunSummary {
  return {
    workItem: { id: `wi_${overrides.id}`, title: `Task ${overrides.id}` },
    workflow: { name: "software.default", version: 1 },
    status: "running",
    stages: [{ id: "implement", kind: "agent", state: "running" }],
    currentStage: "implement",
    gates: {
      total: 4,
      passed: 3,
      failed: 0,
      advisory: 0,
      inconclusive: 0,
      error: 0,
      waived: 0,
      pending: 1,
    },
    cost: { usd: 0.5 },
    time: { activeMs: 12_000, wallMs: 15_000 },
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:05:00.000Z",
    ...overrides,
  };
}

function makeSession(
  overrides: Partial<DaemonPtySessionView> & { id: string },
): DaemonPtySessionView {
  return {
    title: `Session ${overrides.id}`,
    repoRoot: "/repo",
    worktreePath: "/repo/.worktrees/w1",
    branch: "fleet/demo/claude",
    harness: "claude",
    mode: "sandbox",
    status: "running",
    unreadCount: 0,
    cols: 120,
    rows: 40,
    createdAt: "2026-12-16T00:00:00.000Z",
    lastActivityAt: "2026-12-16T00:05:00.000Z",
    queuedPrompts: 0,
    ...overrides,
  };
}

describe("AGENT_CATALOG and parallel fleet dispatch planner", () => {
  it("lists all 6 Software Factory harnesses with capabilities and models", () => {
    expect(AGENT_CATALOG.map((h) => h.id)).toEqual([
      "claude",
      "codex",
      "gemini",
      "opencode",
      "pi",
      "acp",
    ]);
    for (const h of AGENT_CATALOG) {
      expect(h.defaultMode).toBe("sandbox");
      expect(h.supportedModes).toContain("sandbox");
      expect(h.supportedModes).toContain("local_byos");
      expect(h.models.length).toBeGreaterThan(0);
    }
  });

  it("validates 1..8 parallel variants, unique labels, branch slugs, and Direct Local warnings", () => {
    const planRes = buildFleetDispatchPlan({
      prompt: "Add keyboard shortcuts to the workspace diff viewer",
      repo: "agentrail/software-factory",
      baseBranch: "main",
      variants: [
        { label: "Claude Sonnet", harness: "claude", model: "claude-sonnet-4-6", mode: "sandbox" },
        { label: "Codex Fast", harness: "codex", model: "gpt-5.3-codex", mode: "local_byos" },
        { label: "Gemini Pro", harness: "gemini", model: "gemini-2.5-pro", mode: "sandbox" },
      ],
    });

    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;

    expect(planRes.plan.variants).toHaveLength(3);
    expect(planRes.plan.hasDirectLocal).toBe(true);
    expect(planRes.plan.warnings[0]).toContain("Rule of Two is NOT enforced");
    expect(planRes.plan.warnings[0]).toContain("isolates files, not privileges");
    // Direct local variant contributes $0.00 estimated proxy spend
    expect(planRes.plan.estimatedTotalUsd).toBe(1.55);
    const branches = planRes.plan.variants.map((v) => v.branch);
    expect(new Set(branches).size).toBe(3);
    expect(branches[0]).toMatch(/^fleet\/add-keyboard-shortcuts/);
  });

  it("rejects duplicate labels, invalid base refs, empty prompts, and > 8 variants", () => {
    const dup = buildFleetDispatchPlan({
      prompt: "Fix bug",
      repo: "org/repo",
      baseBranch: "main",
      variants: [
        { label: "Alpha", harness: "claude" },
        { label: "alpha", harness: "codex" },
      ],
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.errors.join(" ")).toContain("Duplicate variant label");

    const badRef = buildFleetDispatchPlan({
      prompt: "Fix bug",
      repo: "org/repo",
      baseBranch: "../main",
      variants: [{ label: "One", harness: "claude" }],
    });
    expect(badRef.ok).toBe(false);

    const tooMany = buildFleetDispatchPlan({
      prompt: "Fix bug",
      repo: "org/repo",
      baseBranch: "main",
      variants: Array.from({ length: 9 }, (_, i) => ({
        label: `Agent ${i + 1}`,
        harness: "claude" as const,
      })),
    });
    expect(tooMany.ok).toBe(false);

    const zero = buildFleetDispatchPlan({
      prompt: "Fix bug",
      repo: "org/repo",
      baseBranch: "main",
      variants: [],
    });
    expect(zero.ok).toBe(false);
  });
});

describe("Coordinator DAG builder", () => {
  it("constructs parent/child delegation trees and aggregates cost, gates, unread, and queues", () => {
    const parent = makeRun({
      id: "r_root",
      workItem: { id: "wi_root", title: "Coordinate release prep" },
      cost: { usd: 0.4 },
      gates: {
        total: 2,
        passed: 2,
        failed: 0,
        advisory: 0,
        inconclusive: 0,
        error: 0,
        waived: 0,
        pending: 0,
      },
      childRunIds: ["r_child_1", "r_child_2"],
    });
    const child1 = makeRun({
      id: "r_child_1",
      parentRunId: "r_root",
      workItem: { id: "wi_c1", title: "Migrate preview routes" },
      status: "succeeded",
      cost: { usd: 0.85 },
      gates: {
        total: 3,
        passed: 3,
        failed: 0,
        advisory: 0,
        inconclusive: 0,
        error: 0,
        waived: 0,
        pending: 0,
      },
    });
    const child2 = makeRun({
      id: "r_child_2",
      parentRunId: "r_root",
      workItem: { id: "wi_c2", title: "Audit failover policies" },
      status: "running",
      cost: { usd: 0.65 },
      gates: {
        total: 3,
        passed: 1,
        failed: 1,
        advisory: 0,
        inconclusive: 0,
        error: 0,
        waived: 0,
        pending: 1,
      },
    });

    const sessions: DaemonPtySessionView[] = [
      makeSession({ id: "pty_c2", runId: "r_child_2", unreadCount: 3, queuedPrompts: 2 }),
      makeSession({
        id: "pty_local",
        title: "Scratchpad shell",
        mode: "local_byos",
        status: "idle",
        unreadCount: 1,
        queuedPrompts: 0,
      }),
    ];

    const dag = buildCoordinatorDag([parent, child1, child2], sessions);
    expect(dag.roots).toHaveLength(2);
    expect(dag.totalNodes).toBe(4);
    expect(dag.totalCostUsd).toBe(1.9);
    expect(dag.totalUnread).toBe(4);
    expect(dag.activeCount).toBe(2);

    const rootNode = dag.roots[0];
    expect(rootNode?.id).toBe("r_root");
    expect(rootNode?.children).toHaveLength(2);
    expect(rootNode?.aggregatedCostUsd).toBe(1.9);
    expect(rootNode?.aggregatedGates).toEqual({
      passed: 6,
      total: 8,
      failed: 1,
      allPassed: false,
    });
    expect(rootNode?.unreadCount).toBe(3);
    expect(rootNode?.queuedPrompts).toBe(2);

    const standalone = dag.roots[1];
    expect(standalone?.kind).toBe("session");
    expect(standalone?.mode).toBe("local_byos");
  });

  it("handles cyclic parent links safely without infinite recursion", () => {
    const a = makeRun({ id: "r_a", parentRunId: "r_b" });
    const b = makeRun({ id: "r_b", parentRunId: "r_a" });
    const dag = buildCoordinatorDag([a, b], []);
    expect(dag.totalNodes).toBe(2);
    expect(dag.roots.length).toBeGreaterThanOrEqual(1);
  });
});

describe("Harness switching context handoff", () => {
  it("preserves conversation history, redacts inline secrets, and notes omitted turns", () => {
    const session = makeSession({
      id: "pty_1",
      title: "Refactor auth",
      harness: "claude",
      branch: "feat/auth-refactor",
    });

    const result = switchSessionHarness(
      session,
      "codex",
      [
        { role: "user", text: "Start by auditing token refresh." },
        { role: "assistant", text: "Found a race condition in refreshToken()." },
        { role: "tool", toolName: "shell", text: "Using test token sfrun_abc1234567890xyz" },
        { role: "user", text: "Switch to Codex to finish the regression tests." },
      ],
      { maxMessages: 3 },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.plan.fromHarness).toBe("claude");
    expect(result.plan.toHarness).toBe("codex");
    expect(result.plan.preservedMessageCount).toBe(3);
    expect(result.plan.omittedMessageCount).toBe(1);
    expect(result.plan.handoffMarkdown).toContain("Context Handoff: claude → Codex");
    expect(result.plan.handoffMarkdown).toContain("feat/auth-refactor");
    expect(result.plan.handoffMarkdown).toContain("[REDACTED]");
    expect(result.plan.handoffMarkdown).not.toContain("sfrun_abc1234567890xyz");
  });

  it("rejects switching to the same harness without a model override", () => {
    const session = makeSession({ id: "pty_same", harness: "claude" });
    expect(switchSessionHarness(session, "claude", []).ok).toBe(false);
    expect(switchSessionHarness(session, "claude", [], { nextModel: "claude-opus-4-6" }).ok).toBe(
      true,
    );
  });
});

describe("Account failover policy and cooldowns", () => {
  const baseProfiles: AccountProfile[] = [
    {
      id: "p_primary",
      label: "Anthropic Primary",
      provider: "anthropic",
      priority: 1,
      enabled: true,
    },
    {
      id: "p_backup_1",
      label: "Anthropic Backup 1",
      provider: "anthropic",
      priority: 2,
      enabled: true,
    },
    {
      id: "p_backup_2",
      label: "Anthropic Backup 2",
      provider: "anthropic",
      priority: 3,
      enabled: true,
    },
    { id: "p_openai", label: "OpenAI Primary", provider: "openai", priority: 1, enabled: true },
  ];

  it("rotates deterministically within the same provider, applies cooldowns, and expires them", () => {
    const t0 = 1_700_000_000_000;
    const first = selectNextAccountProfile(
      baseProfiles,
      "p_primary",
      t0,
      DEFAULT_ACCOUNT_FAILOVER_POLICY,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.selectedProfile.id).toBe("p_backup_1");
    expect(first.auditEvent.outcome).toBe("switched");
    expect(first.auditEvent.fromProfileId).toBe("p_primary");
    expect(first.auditEvent.toProfileId).toBe("p_backup_1");

    // Second rate limit while primary is still cooling down picks backup_2
    const second = selectNextAccountProfile(first.updatedProfiles, "p_backup_1", t0 + 60_000, {
      ...DEFAULT_ACCOUNT_FAILOVER_POLICY,
      auditLog: [first.auditEvent],
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.selectedProfile.id).toBe("p_backup_2");

    // Third rate limit with all Anthropic backups cooling down exhausts cleanly (never crosses to OpenAI)
    const third = selectNextAccountProfile(second.updatedProfiles, "p_backup_2", t0 + 120_000, {
      ...DEFAULT_ACCOUNT_FAILOVER_POLICY,
      auditLog: [second.auditEvent, first.auditEvent],
    });
    expect(third.ok).toBe(false);
    if (!third.ok) {
      expect(third.reason).toBe("no_available_backup");
      expect(third.auditEvent?.outcome).toBe("exhausted");
    }

    // After cooldown expires (15m + 1s), p_primary is eligible again
    const afterCooldown = selectNextAccountProfile(
      second.updatedProfiles,
      "p_backup_2",
      t0 + 15 * 60_000 + 1_000,
      DEFAULT_ACCOUNT_FAILOVER_POLICY,
    );
    expect(afterCooldown.ok).toBe(true);
    if (afterCooldown.ok) {
      expect(afterCooldown.selectedProfile.id).toBe("p_primary");
    }
  });

  it("enforces disabled policy and hourly failover caps", () => {
    const t0 = 1_700_000_000_000;
    const disabled: AccountFailoverPolicy = {
      ...DEFAULT_ACCOUNT_FAILOVER_POLICY,
      enabled: false,
    };
    const resDisabled = selectNextAccountProfile(baseProfiles, "p_primary", t0, disabled);
    expect(resDisabled.ok).toBe(false);
    if (!resDisabled.ok) expect(resDisabled.reason).toBe("disabled");

    const capped: AccountFailoverPolicy = {
      ...DEFAULT_ACCOUNT_FAILOVER_POLICY,
      maxFailoversPerHour: 1,
      auditLog: [
        {
          id: "fo_prev",
          atMs: t0 - 10_000,
          provider: "anthropic",
          fromProfileId: "p_primary",
          toProfileId: "p_backup_1",
          reason: "rate_limited",
          cooldownUntilMs: t0 + 100_000,
          outcome: "switched",
        },
      ],
    };
    const resCapped = selectNextAccountProfile(baseProfiles, "p_primary", t0, capped);
    expect(resCapped.ok).toBe(false);
    if (!resCapped.ok) {
      expect(resCapped.reason).toBe("failover_limit_reached");
      expect(resCapped.auditEvent?.outcome).toBe("blocked_by_limit");
    }
  });
});

describe("Busy-agent prompt queue reducer", () => {
  it("supports FIFO enqueue, reorder, remove, popNextForIdle, and flushWithInterrupt", () => {
    let q = createPromptQueue();
    q = enqueuePrompt(q, { id: "m1", text: "Run unit tests", enqueuedAt: "2026-12-16T00:00:00Z" });
    q = enqueuePrompt(q, {
      id: "m2",
      text: "Fix lint warnings",
      enqueuedAt: "2026-12-16T00:00:01Z",
    });
    q = enqueuePrompt(q, { id: "m3", text: "Summarize diff", enqueuedAt: "2026-12-16T00:00:02Z" });
    expect(q.items.map((i) => i.id)).toEqual(["m1", "m2", "m3"]);

    q = reorderQueuedPrompt(q, 2, 0);
    expect(q.items.map((i) => i.id)).toEqual(["m3", "m1", "m2"]);

    q = removeQueuedPrompt(q, "m1");
    expect(q.items.map((i) => i.id)).toEqual(["m3", "m2"]);

    const popped = popNextForIdle(q);
    expect(popped.next?.id).toBe("m3");
    expect(popped.state.items.map((i) => i.id)).toEqual(["m2"]);
    expect(popped.state.lastDispatched?.id).toBe("m3");

    q = enqueuePrompt(popped.state, {
      id: "m4",
      text: "Stop and rebase onto main",
      enqueuedAt: "2026-12-16T00:00:05Z",
    });
    const flushed = flushWithInterrupt(q);
    expect(flushed.flushed.map((i) => i.id)).toEqual(["m2", "m4"]);
    expect(flushed.combinedPrompt).toBe("Fix lint warnings\n\nStop and rebase onto main");
    expect(flushed.state.items).toHaveLength(0);
    expect(flushed.state.interruptedCount).toBe(1);
  });
});

describe("Fleet UI components SSR smoke tests", () => {
  it("renders CoordinatorDagView, AccountFailoverPanel, and FleetLauncherModal cleanly", () => {
    const dagHtml = renderToString(
      createElement(CoordinatorDagView, {
        runs: [makeRun({ id: "r_1" })],
        sessions: [makeSession({ id: "pty_1", runId: "r_1", queuedPrompts: 2 })],
      }),
    );
    expect(dagHtml).toContain("Governed Sandbox");
    expect(dagHtml).toContain("2 queued");

    const failoverHtml = renderToString(
      createElement(AccountFailoverPanel, {
        profiles: [
          {
            id: "p_1",
            label: "Anthropic Primary",
            provider: "anthropic",
            priority: 1,
            enabled: true,
          },
        ],
        nowMs: 1_700_000_000_000,
      }),
    );
    expect(failoverHtml).toContain("Rate-Limit Account Failover");
    expect(failoverHtml).toContain("Anthropic Primary");

    const launcherHtml = renderToString(
      createElement(FleetLauncherModal, {
        open: true,
        onOpenChange: () => {},
        onLaunch: () => {},
        defaultPrompt: "Build preview inspector",
      }),
    );
    expect(launcherHtml).toContain("Launch Parallel Agent Fleet");
    expect(launcherHtml).toContain("Governed Sandbox");
    expect(launcherHtml).toContain("Rule of Two enforced");
  });
});
