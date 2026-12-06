/**
 * Insights v0 (§5.10 item 7) from the run ledger: cost per accepted outcome, autonomy, approval
 * latency and acceptance, per week and per kind of task; the failures that keep coming back and
 * the flaky tests; recent merges. Every number is `@agentrail/ledger`'s (model/insights.ts), over
 * `GET /api/v0/ledger` or the fixture ledger.
 */
import type { LedgerEntry } from "@agentrail/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { GroupPicker } from "../components/team/GroupPicker.tsx";
import { AgentLedger, type LedgerEntry as EffectEntry } from "../components/ui/agent-ledger.tsx";
import { ChangeSummary } from "../components/ui/change-summary.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import { Skeleton } from "../components/ui/skeleton.tsx";
import { StatCard } from "../components/ui/stat-card.tsx";
import { TrendChart } from "../components/ui/trend-chart.tsx";
import { useFactory, useGroupNames, useLedgerOf, useViewer } from "../data/react.tsx";
import { minutes, money, plural } from "../lib/format.ts";
import {
  type InsightsView,
  insightsView,
  ledgerNow,
  OUTCOME_LABEL,
  pctChange,
  series,
  toMinutes,
} from "../model/insights.ts";

const round = (n: number | null) => (n === null ? "—" : `${Math.round(n)}%`);

export function topInsightAction(view: InsightsView) {
  const reverts = view.current.outcomes.reverted;
  if (reverts > 0) {
    return {
      kind: "reverts" as const,
      title: `${plural(reverts, "revert")} this week`,
      detail: "Review the affected runs to see why the changes were reverted.",
    };
  }
  const failure = view.span.topFingerprints.find((item) => item.count > 1);
  if (failure) {
    return {
      kind: "fingerprint" as const,
      title: "Recurring failure",
      detail: `${failure.fingerprint} appeared ${plural(failure.count, "time")} in ${failure.gate}.`,
    };
  }
  const flaky = view.span.flakyTests[0];
  if (flaky) {
    return {
      kind: "flaky" as const,
      title: "Flaky tests",
      detail: `${flaky.test ?? flaky.gate} failed and passed on a rerun in ${plural(flaky.runs, "run")}.`,
    };
  }
  return null;
}

export function InsightsScreen() {
  const { client } = useFactory();
  const viewer = useViewer();
  const groups = useGroupNames();
  // Wave 4: Insights by group (team mode), the ledger's `group` parameter; "" is everyone
  const [group, setGroup] = useState("");
  const ledger = useLedgerOf(group ? [group] : []);
  const picker =
    viewer.mode === "team" && groups.size > 0 ? (
      <GroupPicker groups={groups} value={group} onChange={setGroup} />
    ) : null;
  if (ledger.error && !ledger.data) {
    return (
      <div className="sf-page">
        {picker}
        <EmptyState title="Couldn't load the ledger" text={ledger.error} />
      </div>
    );
  }
  if (!ledger.data) {
    return (
      <div className="sf-page">
        {picker}
        <Skeleton height={120} />
      </div>
    );
  }
  const entries = ledger.data;
  if (entries.length === 0) {
    return (
      <div className="sf-page">
        <header className="sf-page__head">
          <h1>Insights</h1>
        </header>
        {picker}
        <EmptyState
          title={
            group
              ? `No ledger entries for ${groups.get(group) ?? group} yet`
              : "No ledger entries yet"
          }
          text={
            group
              ? "A run counts for a group when the group owned its repository as the run finished. Pick another group, or Everyone."
              : "A run gets a ledger entry once its first gate pass completes or it ends. Verify a pull request and come back."
          }
          action={
            <Link to="/runs" className="sf-linkbutton">
              See the runs
            </Link>
          }
          tall
        />
      </div>
    );
  }
  const view = insightsView(entries, ledgerNow(entries, Date.now()));
  return (
    <InsightsBody
      view={view}
      entries={entries}
      source={`${client.source === "api" ? "run ledger" : "fixture ledger"}${group ? ` · ${groups.get(group) ?? group}` : ""}`}
      picker={picker}
    />
  );
}

export function InsightsBody({
  view,
  entries,
  source,
  picker,
}: {
  view: InsightsView;
  entries: LedgerEntry[];
  source: string;
  picker: React.ReactNode;
}) {
  const { windows, weekly, span, current } = view;
  const focus = topInsightAction(view);
  const labels = windows.map((w) => w.label);
  const cpa = series(weekly, (k) => k.costPerAcceptedUsd);
  const auto = series(weekly, (k) => k.autonomyPercent);
  const p50 = series(weekly, (k) => toMinutes(k.time.approvalLatencyMs.p50));
  const untouched = series(weekly, (k) => k.acceptance?.untouched ?? null);
  const lat = current.time.approvalLatencyMs;
  const acc = current.acceptance;
  const thisWeekCpa = current.costPerAcceptedUsd;
  const lastWeekCpa = weekly.at(-2)?.costPerAcceptedUsd ?? null;
  const review = current.time.humanReviewMs;

  const spark = (label: string, values: (number | null)[]) => (
    <TrendChart
      variant="sparkline"
      labels={labels}
      series={[{ label, values }]}
      label={`${label} per week`}
    />
  );

  const byKind = span.byKind;
  const effects: EffectEntry[] = entries
    .filter((e) => e.outcome.basis === "change_merged" || e.outcome.basis === "effect_applied")
    .sort(
      (a, b) => Date.parse(b.finishedAt ?? b.updatedAt) - Date.parse(a.finishedAt ?? a.updatedAt),
    )
    .slice(0, 6)
    .map((e) => ({
      id: e.id,
      action: e.outcome.basis === "change_merged" ? "Merged PR" : "Applied change",
      target: `${e.workItem.externalId ? `${e.workItem.externalId} ` : ""}${e.workItem.title ?? e.runId}`,
      system: e.workItem.repo ? `GitHub · ${e.workItem.repo}` : "GitHub",
      at: Date.parse(e.finishedAt ?? e.updatedAt),
      detail: `${e.workflow.name} v${e.workflow.version} · ${OUTCOME_LABEL[e.outcome.value]} · ${money(e.cost.usd)}`,
      reversible: false,
    }));

  return (
    <div className="sf-page">
      <header className="sf-page__head">
        <h1>Insights</h1>
        <span className="sf-muted">
          Last {plural(windows.length, "week")} · {plural(span.totals.runs, "run")} · {source}
        </span>
      </header>
      {picker}
      {focus && (
        <section
          className="sf-ops-strip sf-ops-strip--attention"
          aria-label="What to investigate next"
        >
          <div className="sf-ops-copy">
            <h2 className="sf-ops-title">{focus.title}</h2>
            <p className="sf-ops-detail sf-muted">{focus.detail}</p>
          </div>
          <a href="/runs" className="sf-linkbutton">
            View runs
          </a>
        </section>
      )}
      <div className="sf-stats">
        <StatCard
          label="Cost per accepted outcome"
          value={thisWeekCpa === null ? "—" : thisWeekCpa}
          format={(n) => money(n)}
          change={pctChange(cpa)}
          changeLabel="vs last week"
          lowerIsBetter
          chart={spark("Cost per accepted", cpa)}
          footer="All decided spend, including work that didn't land, over accepted runs"
        />
        <StatCard
          label="Autonomy"
          value={round(current.autonomyPercent)}
          change={pctChange(auto)}
          changeLabel="vs last week"
          chart={spark("Autonomy %", auto)}
          footer={
            current.autonomyPercent === 0 || current.autonomyPercent === null
              ? "Every decision was a person's (verify-only runs are merged by people)"
              : "Decisions made by auto mode (low tier, earned)"
          }
        />
        <StatCard
          label="Approval latency, p50"
          value={lat.p50 !== null ? minutes(lat.p50 / 60_000) : "—"}
          change={pctChange(p50)}
          changeLabel="vs last week"
          lowerIsBetter
          chart={spark("Approval latency p50 (min)", p50)}
          footer={
            lat.p90 !== null
              ? `p90 ${minutes(lat.p90 / 60_000)} · first passing gates to the merge or decision`
              : "First passing gates to the merge or decision"
          }
        />
        <StatCard
          label="Accepted untouched"
          value={round(acc?.untouched ?? null)}
          change={pctChange(untouched)}
          changeLabel="vs last week"
          chart={spark("Untouched %", untouched)}
          footer={
            acc
              ? `after edits ${Math.round(acc.afterEdits)}% · reverted ${Math.round(acc.reverted)}%`
              : "Nothing landed this week"
          }
        />
      </div>
      <div className="sf-insights__grid">
        <section className="sf-card-pad" aria-labelledby="by-kind">
          <h2 id="by-kind" className="sf-h">
            Cost per accepted outcome, by kind of task
          </h2>
          <TrendChart
            variant="bar"
            label="Cost per accepted outcome by task kind"
            labels={byKind.map((k) => k.taskKind)}
            tooltipLabels={byKind.map(
              (k) =>
                `${k.taskKind} · ${plural(k.runs, "run")} · acceptance ${round(k.acceptanceRate)}`,
            )}
            series={[
              {
                label: "Cost per accepted",
                values: byKind.map((k) =>
                  k.costPerAcceptedUsd === null ? null : +k.costPerAcceptedUsd.toFixed(2),
                ),
              },
            ]}
            format={(n) => money(n)}
            height={180}
          />
          <table className="sf-table" data-insights="by-kind">
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">Runs</th>
                <th scope="col">Accepted</th>
                <th scope="col">Rejected</th>
                <th scope="col">Reverted</th>
                <th scope="col">Pending</th>
              </tr>
            </thead>
            <tbody>
              {byKind.map((k) => (
                <tr key={k.taskKind}>
                  <td>
                    <code>{k.taskKind}</code>
                  </td>
                  <td>{k.runs}</td>
                  <td>{k.outcomes.accepted_untouched + k.outcomes.accepted_after_edits}</td>
                  <td>{k.outcomes.rejected + k.outcomes.abandoned}</td>
                  <td>{k.outcomes.reverted}</td>
                  <td>{k.pending}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <ChangeSummary
          title="What changed"
          period="This week"
          changes={[
            {
              label: "Cost per accepted",
              change:
                thisWeekCpa === null
                  ? "Nothing accepted yet this week"
                  : `${money(thisWeekCpa)}${lastWeekCpa === null ? "" : `, was ${money(lastWeekCpa)}`}`,
              tone:
                thisWeekCpa === null || lastWeekCpa === null
                  ? "neutral"
                  : thisWeekCpa <= lastWeekCpa
                    ? "good"
                    : "bad",
              ...(thisWeekCpa !== null && lastWeekCpa !== null
                ? { direction: thisWeekCpa <= lastWeekCpa ? ("down" as const) : ("up" as const) }
                : {}),
            },
            {
              label: "Outcomes",
              change: `${current.landed} landed · ${current.outcomes.rejected} rejected · ${current.pending} pending`,
              tone: "neutral",
            },
            {
              label: "Reverts",
              change:
                current.outcomes.reverted === 0
                  ? "None this week"
                  : `${plural(current.outcomes.reverted, "change")} reverted`,
              tone: current.outcomes.reverted === 0 ? "good" : "bad",
            },
            {
              label: "Human review",
              change:
                review === null
                  ? "Not measured yet"
                  : `${minutes(review / 60_000)} of human review`,
              tone: "neutral",
            },
          ]}
        />
      </div>
      <div className="sf-insights__grid">
        <section className="sf-card-pad" aria-labelledby="fingerprints">
          <h2 id="fingerprints" className="sf-h">
            Failures that keep coming back
          </h2>
          {span.topFingerprints.length === 0 ? (
            <p className="sf-muted">No failure fingerprints in this window.</p>
          ) : (
            <table className="sf-table" data-insights="fingerprints">
              <thead>
                <tr>
                  <th scope="col">Gate</th>
                  <th scope="col">Fingerprint</th>
                  <th scope="col">Seen</th>
                  <th scope="col">Runs</th>
                  <th scope="col">Kinds</th>
                </tr>
              </thead>
              <tbody>
                {span.topFingerprints.map((f) => (
                  <tr key={`${f.gate}:${f.fingerprint}`}>
                    <td>
                      <code>{f.gate}</code>
                    </td>
                    <td>
                      <code>{f.fingerprint}</code>
                    </td>
                    <td>{f.count}×</td>
                    <td>{f.runs}</td>
                    <td className="sf-muted">{f.taskKinds.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section className="sf-card-pad" aria-labelledby="flaky">
          <h2 id="flaky" className="sf-h">
            Flaky tests
          </h2>
          {span.flakyTests.length === 0 ? (
            <p className="sf-muted">No test failed and then passed on a rerun in this window.</p>
          ) : (
            <table className="sf-table" data-insights="flaky">
              <thead>
                <tr>
                  <th scope="col">Test</th>
                  <th scope="col">Gate</th>
                  <th scope="col">Runs</th>
                </tr>
              </thead>
              <tbody>
                {span.flakyTests.map((f) => (
                  <tr key={`${f.gate}:${f.test ?? ""}`}>
                    <td>
                      {f.test ? (
                        <code>{f.test}</code>
                      ) : (
                        <span className="sf-muted">(no test named)</span>
                      )}
                    </td>
                    <td>
                      <code>{f.gate}</code>
                    </td>
                    <td>{f.runs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
      {effects.length > 0 && <AgentLedger title="Recent merges" agent="GitHub" entries={effects} />}
    </div>
  );
}
