import { createElement } from "react";
import { describe, expect, it } from "vitest";
import type { WorkItemRow } from "../src/data/client.ts";
import { createFixtureClient } from "../src/data/fixture-client.ts";
import type { RunSummary } from "../src/model/types.ts";
import { PlanReviewLayout } from "../src/screens/PlanReviewScreen.tsx";
import { WorkflowsSummary } from "../src/screens/WorkflowsScreen.tsx";
import { filterWorkItems, WorkItemsList } from "../src/screens/WorkItemsScreen.tsx";
import { HASH, run as makeRun, manualScheduler, NOW } from "./helpers.ts";
import { renderWithin, textOf } from "./wave4-render.ts";

const client = createFixtureClient({ scheduler: manualScheduler() });
const createdAt = new Date(NOW).toISOString();

function item(id: string, ...runIds: string[]): WorkItemRow {
  return {
    workItem: {
      id,
      title: id,
      source: { type: "manual" },
      requester: { kind: "user", id: "requester" },
      domain: "software",
      createdAt,
    },
    runIds,
  };
}

const runs = new Map<string, Pick<RunSummary, "state">>([
  ["blocked-run", { state: "blocked" }],
  ["failed-run", { state: "failed" }],
  ["active-run", { state: "running" }],
  ["done-run", { state: "succeeded" }],
]);
const rows = [
  item("blocked", "blocked-run"),
  item("failed", "failed-run"),
  item("mixed", "done-run", "active-run"),
  item("done", "done-run"),
  item("unlinked"),
  item("missing", "done-run", "missing-run"),
];

describe("work item filters", () => {
  it("uses linked run states and only counts an item as finished when every run is terminal", () => {
    const ids = (filter: Parameters<typeof filterWorkItems>[2]) =>
      filterWorkItems(rows, runs, filter).map(({ workItem }) => workItem.id);
    expect(ids("all")).toEqual(["blocked", "failed", "mixed", "done", "unlinked", "missing"]);
    expect(ids("attention")).toEqual(["blocked", "failed"]);
    expect(ids("active")).toEqual(["mixed"]);
    expect(ids("finished")).toEqual(["failed", "done"]);
  });

  it("renders labeled filter pills and a single failure link to the affected run", async () => {
    const html = await renderWithin(client, () =>
      createElement(WorkItemsList, { items: [rows[0], rows[2]], runs, now: NOW }),
    );
    expect(html).toContain('<legend class="sf-sr">Filter work items</legend>');
    expect(html).toContain('aria-pressed="true">All');
    expect(html).toContain('Needs attention<span class="sf-filter-pill__count">1</span>');
    expect(html).toContain('data-work-item="blocked"');
    expect(html).toMatch(/href="\/runs\/blocked-run"[^>]*>Inspect failure →<\/a>/);
    expect(html.match(/Inspect failure/g)).toHaveLength(1);
  });
});

describe("workflow summary", () => {
  it("shows the count, definition path and available actions", async () => {
    const html = await renderWithin(
      {
        ...client,
        operatorRequest: async () => {
          throw new Error("Unexpected operator request");
        },
      },
      () => createElement(WorkflowsSummary, { count: 1 }),
    );
    expect(textOf(html)).toContain("1 workflow configured");
    expect(html).toContain("<code>.factory/workflows</code>");
    expect(html).toMatch(/href="\/work-items\/new"[^>]*>New work item →<\/a>/);
    expect(html).toMatch(/href="\/operator"[^>]*>Workflow operations<\/a>/);
  });

  it("hides both links when the client cannot offer either action", async () => {
    const html = await renderWithin(
      { ...client, capabilities: { ...client.capabilities, workItems: false } },
      () => createElement(WorkflowsSummary, { count: 0 }),
    );
    expect(textOf(html)).toContain("0 workflows configured");
    expect(html).not.toContain('href="/work-items/new"');
    expect(html).not.toContain('href="/operator"');
  });

  it("omits the new work link for a team viewer without permission to start work", async () => {
    const html = await renderWithin(
      {
        ...client,
        viewer: () => ({ mode: "team", id: "viewer", roles: ["viewer"], can: new Set(["read"]) }),
      },
      () => createElement(WorkflowsSummary, { count: 2 }),
    );
    expect(textOf(html)).toContain("2 workflows configured");
    expect(html).not.toContain('href="/work-items/new"');
  });
});

describe("plan review overview", () => {
  const run = makeRun({ state: "awaiting_approval" });
  const review = {
    run,
    plan: { hash: HASH, createdAt },
    version: 2,
    versionCount: 3,
    waiting: true,
    draftCount: 2,
    now: NOW,
    children: "Plan content",
  };

  it("guides an eligible reviewer and shows the plan metadata next to the content", async () => {
    const html = await renderWithin(client, () =>
      createElement(PlanReviewLayout, { ...review, availability: { enabled: true } }),
    );
    expect(textOf(html)).toContain("Nothing is implemented until this plan is approved");
    expect(textOf(html)).toContain("Select the + beside a line to comment");
    expect(html).toMatch(/class="sf-run-overview__main sf-stack">Plan content/);
    expect(html).toContain('aria-label="Plan details"');
    expect(html).toContain(`title="${HASH}"`);
    expect(textOf(html)).toContain("Version 2 of 3");
    expect(textOf(html)).toContain("Requested by u_req");
    expect(textOf(html)).toContain("Draft line comments 2");
    expect(html).toMatch(new RegExp(`href="/runs/${run.id}"[^>]*>← Back to run</a>`));
  });

  it("shows the refusal reason and omits commenting instructions for an ineligible viewer", async () => {
    const html = await renderWithin(client, () =>
      createElement(PlanReviewLayout, {
        ...review,
        availability: { enabled: false, reason: "Deciding approvals needs the approver role" },
      }),
    );
    expect(textOf(html)).toContain("Deciding approvals needs the approver role");
    expect(textOf(html)).not.toContain("Select the + beside a line to comment");
  });
});
