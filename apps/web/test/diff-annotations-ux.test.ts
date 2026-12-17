import { describe, expect, it } from "vitest";
import { createFixtureStudio } from "../src/data/fixture-studio.ts";
import {
  DESIGN_MODE_PICKER_SNIPPET,
  formatDesignFeedbackMarkdown,
  parseDesignCapture,
} from "../src/model/design-mode.ts";
import {
  formatAnnotationsGuidance,
  formatAnnotationsSummary,
  parseUnifiedDiff,
  toPlanComments,
} from "../src/model/diff-annotations.ts";
import type { Candidate } from "../src/model/types.ts";
import { applyQuickCommand, EMPTY_DRAFT } from "../src/model/work-item.ts";
import { compareCandidates } from "../src/screens/run/FanoutTab.tsx";
import { formatBytes } from "../src/screens/SettingsScreens.tsx";

describe("inline diff annotations model", () => {
  it("parses unified diff hunks and tracks old/new anchor line numbers", () => {
    const diff = [
      "@@ -10,4 +10,5 @@ export function auth() {",
      " const token = readToken();",
      "-if (!token) return false;",
      "+if (!token) throw new Error('missing token');",
      "+logAccess(token);",
      " return true;",
    ].join("\n");

    const lines = parseUnifiedDiff(diff);
    expect(lines[0]?.kind).toBe("hunk");
    expect(lines[0]?.anchorLine).toBeUndefined();
    expect(lines[1]).toMatchObject({ kind: "ctx", oldLine: 10, newLine: 10, anchorLine: 10 });
    expect(lines[2]).toMatchObject({ kind: "del", oldLine: 11, anchorLine: 11 });
    expect(lines[3]).toMatchObject({ kind: "add", newLine: 11, anchorLine: 11 });
    expect(lines[4]).toMatchObject({ kind: "add", newLine: 12, anchorLine: 12 });
    expect(lines[5]).toMatchObject({ kind: "ctx", oldLine: 12, newLine: 13, anchorLine: 13 });
  });

  it("batches annotations into PlanComment[] and structured Markdown guidance", () => {
    const annotations = [
      {
        id: "1",
        path: "src/auth.ts",
        line: 11,
        text: "Return a typed error instead of throwing.",
        snippet: "if (!token) throw new Error('missing token');",
      },
      {
        id: "2",
        path: "src/log.ts",
        line: 4,
        text: "Avoid logging raw tokens.",
      },
    ];
    expect(toPlanComments(annotations)).toEqual([
      { path: "src/auth.ts", line: 11, text: "Return a typed error instead of throwing." },
      { path: "src/log.ts", line: 4, text: "Avoid logging raw tokens." },
    ]);
    expect(formatAnnotationsSummary(annotations)).toContain("2 inline comments across 2 files");
    const md = formatAnnotationsGuidance(annotations);
    expect(md).toContain("`src/auth.ts:11`");
    expect(md).toContain("Avoid logging raw tokens.");
    expect(md).toContain("if (!token) throw new Error('missing token');");
  });
});

describe("preview design mode model", () => {
  it("parses JSON captures and bare CSS selectors and formats agent Markdown", () => {
    const json = JSON.stringify({
      selector: 'button[data-testid="approve"]',
      tagName: "button",
      textSnippet: "Approve PR",
      url: "https://preview.local:3000/runs/r_1",
      rect: { x: 40, y: 120, width: 140, height: 36 },
      computedStyles: { padding: "4px 8px", fontSize: "13px" },
    });
    const parsed = parseDesignCapture(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const md = formatDesignFeedbackMarkdown(parsed.value, "Increase horizontal padding to 16px.");
    expect(md).toContain('`button[data-testid="approve"]`');
    expect(md).toContain("140×36px at (40, 120)");
    expect(md).toContain("padding: 4px 8px");
    expect(md).toContain("Increase horizontal padding to 16px.");

    const bare = parseDesignCapture(".sf-header > h1");
    expect(bare).toEqual({ ok: true, value: { selector: ".sf-header > h1" } });

    const invalid = parseDesignCapture('{"foo":"bar"}');
    expect(invalid.ok).toBe(false);
    expect(DESIGN_MODE_PICKER_SNIPPET).toContain("getBoundingClientRect");
  });
});

describe("quick commands, worktree resource fixture & branch comparison", () => {
  it("applies a quick command preset onto a work item draft", () => {
    const draft = applyQuickCommand(
      { ...EMPTY_DRAFT, repo: "acme/app" },
      {
        id: "fix-ci",
        label: "Fix CI",
        workflow: "issue-to-pr",
        titleTemplate: "Fix CI: ",
        prompt: "Reproduce failing tests and fix.",
        labels: ["ci", "bug"],
      },
      ["issue-to-pr", "triage"],
    );
    expect(draft).toEqual({
      repo: "acme/app",
      title: "Fix CI: ",
      body: "Reproduce failing tests and fix.",
      labels: "ci, bug",
      workflow: "issue-to-pr",
    });
  });

  it("scans and prunes stale worktrees in fixture studio without touching main or active runs", async () => {
    const studio = createFixtureStudio();
    const qcs = await studio.listQuickCommands();
    expect(qcs.ok).toBe(true);
    if (qcs.ok) expect(qcs.value.commands.length).toBeGreaterThanOrEqual(3);

    const before = await studio.resources.get();
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    expect(before.value.staleWorktrees).toBe(2);
    expect(before.value.sharedCaches.some((c) => c.strategy === "cow")).toBe(true);

    const dry = await studio.resources.prune({ dryRun: true });
    expect(dry.ok).toBe(true);
    if (dry.ok) expect(dry.value.pruned).toHaveLength(2);

    const live = await studio.resources.prune({ dryRun: false });
    expect(live.ok).toBe(true);
    if (live.ok) {
      expect(live.value.pruned).toHaveLength(2);
      expect(live.value.reclaimedBytes).toBeGreaterThan(0);
    }

    const after = await studio.resources.get();
    expect(after.ok).toBe(true);
    if (after.ok) {
      expect(after.value.staleWorktrees).toBe(0);
      expect(after.value.worktrees.some((w) => w.main)).toBe(true);
      expect(after.value.worktrees.some((w) => w.activeRunId === "r_demo_running")).toBe(true);
    }
  });

  it("computes side-by-side candidate deltas and formats bytes", () => {
    const left: Candidate = {
      id: "b1",
      generation: 1,
      idea: "Indexed lookup",
      status: "kept",
      gatesPassed: 4,
      gatesTotal: 4,
      diffLines: 120,
      costUsd: 1.4,
      speedup: 1.35,
    };
    const right: Candidate = {
      id: "b2",
      generation: 1,
      idea: "Streaming parser",
      status: "passed",
      gatesPassed: 4,
      gatesTotal: 4,
      diffLines: 84,
      costUsd: 0.95,
      speedup: 1.52,
    };
    expect(compareCandidates(left, right)).toEqual({
      costDeltaUsd: -0.45,
      diffLinesDelta: -36,
      gatesDelta: 0,
      speedupDelta: 0.17,
      cheaperId: "b2",
      smallerDiffId: "b2",
      fasterId: "b2",
    });
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(620 * 1024 * 1024)).toBe("620 MB");
  });
});
