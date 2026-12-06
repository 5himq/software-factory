import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createFixtureClient } from "../src/data/fixture-client.ts";
import { insightsView } from "../src/model/insights.ts";
import { InsightsBody, topInsightAction } from "../src/screens/InsightsScreen.tsx";
import { ReviewQueueScreen } from "../src/screens/ReviewQueueScreen.tsx";
import {
  DemoConnectionsScreen,
  RunnersScreen,
  sortDemoConnections,
} from "../src/screens/SettingsScreens.tsx";
import { manualScheduler, NOW } from "./helpers.ts";
import { renderWithin, textOf } from "./wave4-render.ts";

const clean = insightsView([], NOW);
const lastSeen = new Date(NOW).toISOString();
const recurring = {
  gate: "test",
  fingerprint: "checkout-timeout",
  count: 5,
  runs: 3,
  taskKinds: ["bugfix"],
  lastSeen,
};
const flaky = { gate: "test", test: "checkout.spec.ts", runs: 2, lastSeen };
const withFailures = {
  ...clean,
  span: {
    ...clean.span,
    topFingerprints: [recurring, { ...recurring, fingerprint: "cache-timeout", count: 2 }],
    flakyTests: [flaky],
  },
};

describe("Insights focus", () => {
  it("prioritizes this week's reverts over recurring failures and flaky tests", () => {
    const view = {
      ...withFailures,
      current: { ...clean.current, outcomes: { ...clean.current.outcomes, reverted: 2 } },
    };
    expect(topInsightAction(view)).toMatchObject({
      kind: "reverts",
      title: "2 reverts this week",
    });
  });

  it("picks the highest-ranked recurring fingerprint when there are no current reverts", () => {
    expect(topInsightAction(withFailures)).toMatchObject({
      kind: "fingerprint",
      detail: expect.stringContaining("checkout-timeout"),
    });
  });

  it("prioritizes flaky tests over an isolated fingerprint", () => {
    const isolated = { ...recurring, count: 1, runs: 1 };
    expect(
      topInsightAction({
        ...clean,
        span: { ...clean.span, topFingerprints: [isolated], flakyTests: [flaky] },
      }),
    ).toMatchObject({ kind: "flaky", detail: expect.stringContaining("checkout.spec.ts") });
  });

  it("returns null for a clean window", () => {
    expect(topInsightAction(clean)).toBeNull();
  });

  it("renders the focus and a runs link inside InsightsBody without a router", () => {
    const markup = renderToStaticMarkup(
      createElement(InsightsBody, {
        view: withFailures,
        entries: [],
        source: "fixture ledger",
        picker: null,
      }),
    );
    expect(markup).toContain("Recurring failure");
    expect(markup).toMatch(/<a[^>]*href="\/runs"[^>]*>View runs<\/a>/);
  });
});

it("shows the audit context and breaks down the review queue", () => {
  const markup = renderToStaticMarkup(createElement(ReviewQueueScreen));
  const copy = textOf(markup);
  expect(copy).toContain("Spot audits don't change already-merged runs");
  for (const count of [
    "2 spot audits",
    "1 judge calibration",
    "1 shadow comparison",
    "11 reviewed",
  ]) {
    expect(copy).toContain(count);
  }
});

it("shows total capacity, saturated pools, and a utilization meter for each pool", () => {
  const markup = renderToStaticMarkup(createElement(RunnersScreen));
  expect(textOf(markup)).toContain("6/8 runner slots leased");
  expect(textOf(markup)).toContain("cloud (4/4) at capacity");
  expect(textOf(markup)).toContain("Route new runs to a pool with free slots or add capacity");
  expect(markup.match(/<meter /g)).toHaveLength(3);
  expect(markup).toMatch(/<meter[^>]*aria-label="cloud utilization"[^>]*value="4"[^>]*max="4"/);
});

it("sorts disconnected connections first, preserving order within each group and the input", () => {
  const connections = [
    { id: "github", connected: true },
    { id: "sentry", connected: false },
    { id: "slack", connected: true },
    { id: "datadog", connected: false },
  ];
  expect(sortDemoConnections(connections).map((c) => c.id)).toEqual([
    "sentry",
    "datadog",
    "github",
    "slack",
  ]);
  expect(connections.map((c) => c.id)).toEqual(["github", "sentry", "slack", "datadog"]);
});

it("shows a Sentry unblock message and puts its Connect button before connected integrations", async () => {
  const client = createFixtureClient({ scheduler: manualScheduler() });
  const markup = await renderWithin(client, () => createElement(DemoConnectionsScreen));
  const copy = textOf(markup);
  const banner = "1 integration not connected — connect Sentry below to resume blocked runs.";
  expect(copy).toContain(banner);
  expect(copy).toContain("Connect Sentry");
  expect(copy.indexOf(banner)).toBeLessThan(copy.indexOf("Connect Sentry"));
  expect(copy.indexOf("Connect Sentry")).toBeLessThan(copy.indexOf("GitHub App"));
});
