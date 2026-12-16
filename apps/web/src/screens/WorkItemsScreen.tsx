/**
 * Work items: each request with the runs it started (GET work-items), newest first, and the way
 * in for a new one.
 */
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { RiskBadge, RunStateBadge } from "../components/bits.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import { Skeleton } from "../components/ui/skeleton.tsx";
import type { WorkItemRow } from "../data/client.ts";
import { useNode, useNow, useRuns, useViewer, useWorkItems } from "../data/react.tsx";
import { relative } from "../lib/format.ts";
import { mayCreateWork } from "../model/access.ts";
import { isAttentionRun } from "../model/failure.ts";
import { safeHref } from "../model/links.ts";
import { isFinal } from "../model/states.ts";
import type { RunSummary } from "../model/types.ts";

type WorkItemFilter = "all" | "attention" | "active" | "finished";
type RunsById = ReadonlyMap<string, Pick<RunSummary, "state">>;

const FILTERS = [
  { id: "all", label: "All" },
  { id: "attention", label: "Needs attention" },
  { id: "active", label: "Active" },
  { id: "finished", label: "Finished" },
] as const;

export function filterWorkItems(
  items: readonly WorkItemRow[],
  runs: RunsById,
  filter: WorkItemFilter,
): readonly WorkItemRow[] {
  switch (filter) {
    case "all":
      return items;
    case "attention":
      return items.filter(({ runIds }) =>
        runIds.some((id) => {
          const run = runs.get(id);
          return run !== undefined && isAttentionRun(run);
        }),
      );
    case "active":
      return items.filter(({ runIds }) =>
        runIds.some((id) => {
          const run = runs.get(id);
          return run !== undefined && !isFinal(run.state) && run.state !== "blocked";
        }),
      );
    case "finished":
      return items.filter(
        ({ runIds }) =>
          runIds.length > 0 &&
          runIds.every((id) => {
            const run = runs.get(id);
            return run !== undefined && isFinal(run.state);
          }),
      );
  }
}

export function WorkItemsScreen() {
  const items = useWorkItems();
  const runs = useRuns();
  const now = useNow(30_000);
  // Team mode: starting work needs the requester role, and a replica starts nothing
  const canCreate = mayCreateWork(useViewer(), useNode());
  const runById = new Map((runs.data ?? []).map((r) => [r.id, r]));
  const list = items.data ?? [];
  return (
    <div className="sf-page">
      <header className="sf-page__head">
        <h1>Work items</h1>
        <span className="sf-muted">Requests from issues, schedules and this form</span>
        {canCreate && (
          <Link to="/work-items/new" className="sf-linkbutton" data-new-work-item>
            New work item
          </Link>
        )}
      </header>
      {items.error && !items.data ? (
        <EmptyState title="Couldn't load the work items" text={items.error} tall />
      ) : items.loading ? (
        <div className="sf-stack">
          <Skeleton height={56} />
          <Skeleton height={56} />
        </div>
      ) : list.length === 0 ? (
        <EmptyState
          title="No work items yet"
          text="Label an issue for the factory, or describe what you want here."
          action={
            canCreate ? (
              <Link to="/work-items/new" className="sf-linkbutton">
                New work item
              </Link>
            ) : undefined
          }
          tall
        />
      ) : (
        <WorkItemsList items={list} runs={runById} now={now} />
      )}
    </div>
  );
}

export function WorkItemsList({
  items,
  runs,
  now,
}: {
  items: readonly WorkItemRow[];
  runs: RunsById;
  now: number;
}) {
  const [filter, setFilter] = useState<WorkItemFilter>("all");
  const groups = {
    all: items,
    attention: filterWorkItems(items, runs, "attention"),
    active: filterWorkItems(items, runs, "active"),
    finished: filterWorkItems(items, runs, "finished"),
  };
  const visible = groups[filter];

  return (
    <>
      <fieldset className="sf-filter-pills">
        <legend className="sf-sr">Filter work items</legend>
        {FILTERS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className="sf-filter-pill"
            aria-pressed={filter === opt.id}
            data-tone={opt.id === "attention" && groups.attention.length > 0 ? "danger" : undefined}
            onClick={() => setFilter(opt.id)}
          >
            {opt.label}
            <span className="sf-filter-pill__count">{groups[opt.id].length}</span>
          </button>
        ))}
      </fieldset>
      {visible.length === 0 ? (
        <EmptyState
          title="No matching work items"
          icon={null}
          action={
            <button type="button" className="sf-linkish" onClick={() => setFilter("all")}>
              Show all work items
            </button>
          }
        />
      ) : (
        <ul className="sf-witems">
          {visible.map(({ workItem: w, runIds }) => (
            <li key={w.id} className="sf-witem" data-work-item={w.id}>
              <div className="sf-witem__main">
                <h2>{w.title}</h2>
                <p className="sf-muted">
                  {safeHref(w.source.url) ? (
                    <a href={safeHref(w.source.url)} target="_blank" rel="noreferrer">
                      {w.source.externalId ?? w.source.type}
                    </a>
                  ) : (
                    (w.source.externalId ?? w.source.type)
                  )}{" "}
                  · {w.repo ?? w.domain} · requested by {w.requester.displayName ?? w.requester.id}{" "}
                  <time dateTime={w.createdAt}>{relative(Date.parse(w.createdAt), now)}</time>
                  {w.class && ` · ${w.class}`}
                </p>
              </div>
              <RiskBadge risk={w.riskTier} />
              <ul className="sf-plain sf-witem__runs">
                {runIds.length === 0 && <li className="sf-muted">No run yet</li>}
                {runIds.map((id) => {
                  const run = runs.get(id);
                  return (
                    <li key={id}>
                      <Link to="/runs/$runId" params={{ runId: id }}>
                        <code>{id}</code>
                      </Link>{" "}
                      {run && <RunStateBadge state={run.state} size="sm" />}{" "}
                      {run && isAttentionRun(run) && (
                        <Link to="/runs/$runId" params={{ runId: id }}>
                          Inspect failure →
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
