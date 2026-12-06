/**
 * Runs: a board grouped by state, or a table (affectUI DataTable, read only) with guarded bulk
 * actions on the checked rows.
 */
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { RunPhaseNote } from "@/components/agent/RunPhase";
import { GateSummary, RiskBadge, RunStateBadge, StageRail } from "@/components/bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { type DataRow, DataTable, type TagTone } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { NOT_AVAILABLE } from "@/data/client";
import { useCaps, useFactory, useMe, useNow, useRuns } from "@/data/react";
import { minutes, money, plural, relative } from "@/lib/format";
import { checkBulkApprove } from "@/model/bulk";
import { isAttentionRun } from "@/model/failure";
import { phaseOf, retryable, runStateLabel } from "@/model/phase";
import { BOARD_COLUMNS, boardColumnOf, isFinal, semanticOfRun } from "@/model/states";
import type { RunSummary, SemanticState } from "@/model/types";
import { usePrefs } from "@/theme/prefs";
import { RUNS_COLUMNS } from "./runs-columns.ts";

type RunFilter = "all" | "attention" | "active" | "finished";

const STATE_TAG: Record<SemanticState, TagTone> = {
  pass: "green",
  fail: "pink",
  waiting: "amber",
  blocked: "pink",
  stale: "violet",
  running: "blue",
  neutral: "gray",
};

function involves(r: RunSummary, me: string) {
  return (
    r.requesterId === me || r.startedById === me || (r.eligibleApproverIds?.includes(me) ?? false)
  );
}

export function RunsScreen() {
  const { view = "board" } = useSearch({ from: "/runs" });
  const navigate = useNavigate();
  const runs = useRuns();
  const me = useMe();
  const { scope } = usePrefs();
  const now = useNow(30_000);
  const [filter, setFilter] = useState<RunFilter>("all");
  const allScoped = useMemo(
    () =>
      (runs.data ?? [])
        .filter((r) => scope === "team" || involves(r, me.id))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [runs.data, scope, me.id],
  );
  const attention = useMemo(() => allScoped.filter(isAttentionRun), [allScoped]);
  const activeCount = useMemo(
    () => allScoped.filter((r) => !isFinal(r.state) && r.state !== "blocked").length,
    [allScoped],
  );
  const finishedCount = useMemo(
    () => allScoped.filter((r) => isFinal(r.state)).length,
    [allScoped],
  );
  const list = useMemo(() => {
    switch (filter) {
      case "attention":
        return attention;
      case "active":
        return allScoped.filter((r) => !isFinal(r.state) && r.state !== "blocked");
      case "finished":
        return allScoped.filter((r) => isFinal(r.state));
      default:
        return allScoped;
    }
  }, [allScoped, attention, filter]);
  const latestAttention = attention[0];

  return (
    <div className="sf-page">
      <header className="sf-page__head">
        <h1>Runs</h1>
        <span className="sf-muted">
          {plural(list.length, "run")} ·{" "}
          {scope === "team" ? "team" : "ones you requested or approve"}
        </span>
        <div className="sf-runs__controls">
          <fieldset className="sf-filter-pills">
            <legend className="sf-sr">Filter runs</legend>
            {(
              [
                { id: "all", label: "All", count: allScoped.length },
                { id: "attention", label: "Needs attention", count: attention.length },
                { id: "active", label: "Active", count: activeCount },
                { id: "finished", label: "Finished", count: finishedCount },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="sf-filter-pill"
                aria-pressed={filter === opt.id}
                data-tone={opt.id === "attention" && opt.count > 0 ? "danger" : undefined}
                onClick={() => setFilter(opt.id)}
              >
                {opt.label}
                <span className="sf-filter-pill__count">{opt.count}</span>
              </button>
            ))}
          </fieldset>
          <SegmentedControl<"board" | "table">
            size="sm"
            aria-label="Layout"
            value={view}
            onChange={(v) =>
              navigate({ to: "/runs", search: v === "table" ? { view: "table" } : {} })
            }
            options={[
              { value: "board", label: "Board" },
              { value: "table", label: "Table" },
            ]}
          />
        </div>
      </header>
      {latestAttention && filter !== "finished" && (
        <section className="sf-attention-strip" aria-label="Runs needing attention">
          <span className="sf-attention-strip__dot" aria-hidden="true" />
          <div className="sf-attention-strip__body">
            <strong>
              {plural(attention.length, "run")} {attention.length === 1 ? "needs" : "need"}{" "}
              attention
            </strong>
            <span className="sf-muted">
              Latest: {latestAttention.title}
              {latestAttention.blocked
                ? ` — ${latestAttention.blocked.detail}`
                : latestAttention.statusDetail
                  ? ` — ${latestAttention.statusDetail}`
                  : ""}
            </span>
          </div>
          <div className="sf-attention-strip__actions">
            {attention.length > 1 && filter !== "attention" && (
              <button type="button" className="sf-link" onClick={() => setFilter("attention")}>
                Show all {attention.length}
              </button>
            )}
            <Link
              to="/runs/$runId"
              params={{ runId: latestAttention.id }}
              className="sf-linkbutton sf-linkbutton--sm"
            >
              Inspect run →
            </Link>
          </div>
        </section>
      )}
      {runs.error && !runs.data ? (
        <EmptyState title="Couldn't load the runs" text={runs.error} />
      ) : runs.loading ? (
        <Skeleton height={300} />
      ) : view === "board" ? (
        <Board runs={list} now={now} />
      ) : (
        <Table runs={list} now={now} />
      )}
    </div>
  );
}

function Board({ runs, now }: { runs: RunSummary[]; now: number }) {
  return (
    <div className="sf-board-frame">
      <div className="sf-board">
        {BOARD_COLUMNS.map((col) => {
          const items = runs.filter((r) => boardColumnOf(r.state) === col.id);
          return (
            <section key={col.id} className="sf-board__col" aria-labelledby={`col-${col.id}`}>
              <h2 id={`col-${col.id}`} className="sf-h">
                {col.label} · {items.length}
              </h2>
              <ul className="sf-board__list">
                {items.map((r) => {
                  const phase = phaseOf(r);
                  return (
                    <li key={r.id}>
                      <Card interactive>
                        <CardHeader
                          titleAs="h3"
                          title={
                            <Link to="/runs/$runId" params={{ runId: r.id }}>
                              {r.title}
                            </Link>
                          }
                          description={
                            <code>
                              {r.template.name} v{r.template.version}
                            </code>
                          }
                        />
                        <CardContent>
                          <div className="sf-board__meta">
                            <RunStateBadge state={r.state} phase={phase} />
                            <RiskBadge risk={r.risk} />
                            {r.verifyOnly && <Badge tone="info">verify-only</Badge>}
                            {r.forgeStatus && (
                              <span className="sf-muted" data-forge-status>
                                {r.forgeStatus}
                              </span>
                            )}
                            {r.blocked && (
                              <code className="sf-s" data-s="blocked">
                                {r.blocked.reason}
                              </code>
                            )}
                          </div>
                          {phase && <RunPhaseNote phase={phase} now={now} compact />}
                          <StageRail stages={r.stages} />
                          <div className="sf-board__meta sf-muted">
                            <GateSummary gates={r.gates} />
                            <span className="sf-mono">{money(r.costUsd)}</span>
                            <span>{relative(r.updatedAt, now)}</span>
                          </div>
                        </CardContent>
                      </Card>
                    </li>
                  );
                })}
                {items.length === 0 && <li className="sf-muted sf-board__empty">None</li>}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Table({ runs, now }: { runs: RunSummary[]; now: number }) {
  const [selected, setSelected] = useState<string[]>([]);
  const navigate = useNavigate();
  const { client } = useFactory();
  const me = useMe();
  const rows: DataRow[] = runs.map((r) => ({
    id: r.id,
    title: r.title,
    template: `${r.template.name} v${r.template.version}`,
    state: runStateLabel(r),
    risk: r.risk ?? (r.verifyOnly ? "verify-only" : "—"),
    gates: r.gates.total
      ? `${r.gates.passed}/${r.gates.total}${r.gates.advisoryFindings ? " !" : ""}`
      : "—",
    cost: r.costUsd,
    agent: minutes(r.agentMinutes),
    updated: relative(r.updatedAt, now),
  }));
  const tagTones: Record<string, TagTone> = {
    low: "gray",
    medium: "amber",
    high: "pink",
    "verify-only": "blue",
  };
  for (const r of runs)
    tagTones[runStateLabel(r)] = STATE_TAG[phaseOf(r)?.s ?? semanticOfRun(r.state)];

  // DataTable keeps its own copy of the rows: remount it when what a row says changes
  const version = runs
    .map((r) => `${r.id}:${r.state}:${r.gates.passed}/${r.gates.total}`)
    .join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the remount clears the table's checks, so clear ours
  useEffect(() => setSelected([]), [version]);

  const chosen = runs.filter((r) => selected.includes(r.id));
  // Bulk actions: what this viewer may do on runs in general; the server re-checks each run
  const caps = useCaps();
  const bulk = caps.bulkApprove
    ? checkBulkApprove(chosen, me)
    : { ok: false as const, reasons: [NOT_AVAILABLE], rowProblems: {} };

  const approveAll = async () => {
    const r = await client.bulkApprove(
      chosen.map((x) => ({ runId: x.id, artifactHash: x.artifactHash ?? "" })),
    );
    if (r.ok) toast.success(`Approved ${plural(r.value.approved.length, "run")}`);
    else toast.error("Bulk approve refused", { description: r.error });
  };
  // A retry the engine would refuse (a gate failure) is never sent
  const canRetry = retryable(chosen);
  const each = async (kind: "cancel" | "retry") => {
    let n = 0;
    const targets = kind === "retry" ? canRetry : chosen;
    for (const x of targets) if ((await client.act(x.id, { kind })).ok) n++;
    const skipped = chosen.length - targets.length;
    toast(
      `${kind === "cancel" ? "Canceled" : "Retried"} ${plural(n, "run")}${skipped > 0 ? ` · skipped ${plural(skipped, "run")} a retry can't help` : ""}`,
    );
  };

  return (
    <div className="sf-stack">
      <section className="sf-bulkbar" aria-label="Selection">
        <span>
          {selected.length
            ? `${plural(selected.length, "run")} checked`
            : "Check rows for bulk actions"}
        </span>
        {selected.length === 1 && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              navigate({ to: "/runs/$runId", params: { runId: selected[0] as string } })
            }
          >
            Open
          </Button>
        )}
        {caps.bulkApprove && (
          <Button size="sm" variant="primary" disabled={!bulk.ok} onClick={approveAll}>
            Approve {selected.length || ""}
          </Button>
        )}
        {caps.actions.has("retry") && (
          <Button
            size="sm"
            variant="secondary"
            disabled={canRetry.length === 0}
            title={
              selected.length > 0 && canRetry.length === 0
                ? "Only a blocked run whose block a retry can clear; a gate failure needs guidance, a waiver or cancel"
                : undefined
            }
            onClick={() => each("retry")}
          >
            Retry
            {canRetry.length > 0 && canRetry.length < chosen.length ? ` ${canRetry.length}` : ""}
          </Button>
        )}
        {caps.actions.has("cancel") && (
          <Button
            size="sm"
            variant="ghost"
            disabled={selected.length === 0}
            onClick={() => each("cancel")}
          >
            Cancel
          </Button>
        )}
        <span className="sf-muted sf-bulkbar__why">
          {!caps.bulkApprove
            ? "Bulk approve, retry and cancel arrive with API v1"
            : selected.length === 0
              ? "Bulk approve: one template, low risk, every gate passing"
              : bulk.ok
                ? "Bulk approve allowed"
                : bulk.reasons.join(" · ")}
        </span>
      </section>
      <DataTable
        key={version}
        title="Runs"
        columns={RUNS_COLUMNS}
        rows={rows}
        tagTones={tagTones}
        editable={false}
        onSelectionChange={setSelected}
      />
    </div>
  );
}
