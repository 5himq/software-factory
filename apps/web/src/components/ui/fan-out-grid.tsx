"use client";

/*
 * FanoutGrid: one job split into many tasks, drawn as a grid of cells (one per task) with the
 * totals above it and a details window for the picked task. Written for Agentrail; Apache-2.0
 * like the rest of the repo.
 *
 * The cells use a roving tab stop: arrow keys move through the grid (up and down by a measured
 * row), Enter or a click picks a cell and opens its window, Esc lets go. The time left is the
 * average duration of the finished tasks times the tasks still to go, spread over the workers.
 */

import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type FanoutStatus = "queued" | "running" | "retrying" | "done" | "failed";

export type FanoutTask = {
  id: string;
  /** The task in a few words, e.g. "northwind.io" */
  label: string;
  status: FanoutStatus;
  /** Who runs it, e.g. "Researcher 3" */
  worker?: string;
  /** Start and end, in ms from the start of the job */
  start?: number;
  end?: number;
  cost?: number;
  /** Tries so far; 2 or more count as retries */
  attempts?: number;
  /** One-line outcome, shown for a finished task */
  result?: string;
  /** What went wrong, shown for a failed or retrying task */
  error?: string;
};

export type FanoutGridProps = {
  tasks: FanoutTask[];
  /** What the whole job does, e.g. "Enrich 240 leads" */
  job?: string;
  /** Workers running at once, for the time left; defaults to the tasks running now */
  workers?: number;
  /** The clock, in ms from the start of the job */
  now?: number;
  /** Retries the failed tasks; the button only shows when this is set */
  onRetry?: (ids: string[]) => void;
  /** A task was picked, or let go (null) */
  onSelect?: (task: FanoutTask | null) => void;
  /** Formats costs; defaults to dollars */
  formatCost?: (amount: number) => string;
  title?: string;
  /** Small mark before the title */
  icon?: ReactNode;
  className?: string;
};

const dollars = (n: number) => `$${n < 1 ? n.toFixed(n < 0.1 ? 3 : 2) : n.toFixed(2)}`;

function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

const STATUS_LABEL: Record<FanoutStatus, string> = {
  queued: "Queued",
  running: "Running",
  retrying: "Retrying",
  done: "Done",
  failed: "Failed",
};
const ORDER: FanoutStatus[] = ["done", "running", "retrying", "queued", "failed"];

export function FanoutGrid({ tasks, job, workers, now = 0, onRetry, onSelect, formatCost = dollars, title = "Fan-out", icon, className }: FanoutGridProps) {
  const uid = useId();
  const gridRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);

  const counts = Object.fromEntries(ORDER.map((s) => [s, tasks.filter((t) => t.status === s).length])) as Record<FanoutStatus, number>;
  const total = tasks.length;
  const finished = counts.done + counts.failed;
  const cost = tasks.reduce((sum, t) => sum + (t.cost ?? 0), 0);
  const durations = tasks
    .filter((t) => t.status === "done" && t.start !== undefined && t.end !== undefined)
    .map((t) => (t.end as number) - (t.start as number));
  const avg = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null;
  const lanes = workers ?? Math.max(1, counts.running + counts.retrying);
  const remaining = total - finished;
  const eta = avg !== null && remaining > 0 ? (avg * remaining) / Math.max(1, lanes) : null;
  const failedIds = tasks.filter((t) => t.status === "failed").map((t) => t.id);
  const current = tasks.find((t) => t.id === selected) ?? null;
  const tabStop = focusId && tasks.some((t) => t.id === focusId) ? focusId : tasks[0]?.id;

  const choose = useCallback(
    (task: FanoutTask | null) => {
      setSelected(task?.id ?? null);
      onSelect?.(task);
    },
    [onSelect],
  );

  const focusCell = (id: string) => {
    setFocusId(id);
    gridRef.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`)?.focus();
  };

  /** Cells per row, read from the layout (falls back to 1) */
  const perRow = () => {
    const cells = gridRef.current?.querySelectorAll<HTMLElement>("[data-task]");
    if (!cells || cells.length < 2) return 1;
    const top = cells[0].offsetTop;
    let n = 0;
    for (const c of cells) {
      if (c.offsetTop !== top) break;
      n++;
    }
    return Math.max(1, n);
  };

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    let next = -1;
    if (e.key === "ArrowRight") next = i + 1;
    else if (e.key === "ArrowLeft") next = i - 1;
    else if (e.key === "ArrowDown") next = i + perRow();
    else if (e.key === "ArrowUp") next = i - perRow();
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tasks.length - 1;
    else if (e.key === "Escape" && selected) {
      e.preventDefault();
      choose(null);
      return;
    } else return;
    e.preventDefault();
    if (next >= 0 && next < tasks.length) focusCell(tasks[next].id);
  };

  return (
    <>
      <style href="ar-fan-out-grid" precedence="default">
        {css}
      </style>
      <section className={["ar-fog", className].filter(Boolean).join(" ")} aria-labelledby={`${uid}-t`}>
        <header className="ar-fog__head">
          {icon != null && (
            <span className="ar-fog__icon" aria-hidden="true">
              {icon}
            </span>
          )}
          <div className="ar-fog__heading">
            <h3 id={`${uid}-t`} className="ar-fog__title">
              {title}
            </h3>
            {job && <p className="ar-fog__job">{job}</p>}
          </div>
          {onRetry && failedIds.length > 0 && (
            <button type="button" className="ar-fog__retry" onClick={() => onRetry(failedIds)}>
              Retry failed ({failedIds.length})
            </button>
          )}
        </header>
        <dl className="ar-fog__stats">
          <div>
            <dt>Finished</dt>
            <dd>
              {finished}/{total}
            </dd>
          </div>
          <div>
            <dt>Running</dt>
            <dd>{counts.running + counts.retrying}</dd>
          </div>
          {counts.failed > 0 && (
            <div data-bad="">
              <dt>Failed</dt>
              <dd>{counts.failed}</dd>
            </div>
          )}
          {cost > 0 && (
            <div>
              <dt>Cost</dt>
              <dd>{formatCost(cost)}</dd>
            </div>
          )}
          {now > 0 && (
            <div>
              <dt>Elapsed</dt>
              <dd>{span(now)}</dd>
            </div>
          )}
          {eta !== null && (
            <div>
              <dt>Time left</dt>
              <dd>~{span(eta)}</dd>
            </div>
          )}
        </dl>
        <div className="ar-fog__meter" aria-hidden="true">
          {ORDER.map((s) =>
            counts[s] > 0 ? <span key={s} data-status={s} style={{ flexGrow: counts[s] }} /> : null,
          )}
        </div>
        {total === 0 ? (
          <p className="ar-fog__empty">No tasks yet</p>
        ) : (
          <div ref={gridRef} className="ar-fog__grid" role="group" aria-label={`${title} tasks`}>
            {tasks.map((t, i) => {
              const tries = t.attempts ?? 1;
              return (
                <button
                  key={t.id}
                  type="button"
                  className="ar-fog__cell"
                  data-task={t.id}
                  data-status={t.status}
                  data-retried={tries > 1 ? "" : undefined}
                  aria-pressed={selected === t.id}
                  aria-label={`${t.label}: ${STATUS_LABEL[t.status]}${tries > 1 ? `, ${tries} attempts` : ""}`}
                  title={`${t.label} · ${STATUS_LABEL[t.status]}`}
                  tabIndex={t.id === tabStop ? 0 : -1}
                  onFocus={() => setFocusId(t.id)}
                  onClick={() => choose(selected === t.id ? null : t)}
                  onKeyDown={(e) => onKey(e, i)}
                />
              );
            })}
          </div>
        )}
        <ul className="ar-fog__legend" aria-hidden="true">
          {ORDER.map((s) =>
            counts[s] > 0 ? (
              <li key={s} data-status={s}>
                <span className="ar-fog__swatch" />
                {STATUS_LABEL[s]} {counts[s]}
              </li>
            ) : null,
          )}
        </ul>
        {current && (
          <div className="ar-fog__window" role="region" aria-label={`Task ${current.label}`} data-status={current.status}>
            <div className="ar-fog__window-head">
              <span className="ar-fog__window-title">{current.label}</span>
              <span className="ar-fog__pill" data-status={current.status}>
                {STATUS_LABEL[current.status]}
              </span>
              <button type="button" className="ar-fog__close" aria-label="Close task details" onClick={() => choose(null)}>
                ×
              </button>
            </div>
            <dl className="ar-fog__facts">
              {current.worker && (
                <div>
                  <dt>Worker</dt>
                  <dd>{current.worker}</dd>
                </div>
              )}
              {current.start !== undefined && (
                <div>
                  <dt>{current.end !== undefined ? "Took" : "Running for"}</dt>
                  <dd>{span((current.end ?? now) - current.start)}</dd>
                </div>
              )}
              {current.cost !== undefined && (
                <div>
                  <dt>Cost</dt>
                  <dd>{formatCost(current.cost)}</dd>
                </div>
              )}
              {(current.attempts ?? 1) > 1 && (
                <div>
                  <dt>Attempts</dt>
                  <dd>{current.attempts}</dd>
                </div>
              )}
            </dl>
            {current.result && current.status === "done" && <p className="ar-fog__result">{current.result}</p>}
            {current.error && (current.status === "failed" || current.status === "retrying") && <p className="ar-fog__error">{current.error}</p>}
          </div>
        )}
      </section>
    </>
  );
}

const css = `
.ar-fog { min-width: 0; padding: 14px 16px; border-radius: var(--aui-radius-lg, 6px); background: var(--aui-surface, #fff); box-shadow: var(--aui-shadow-card, 0 0 0 1px #e2e6eb); color: var(--aui-ink, #0f1419); font-family: var(--aui-font, system-ui, sans-serif); font-size: 13px; }
.ar-fog__head { display: flex; align-items: center; gap: 10px; }
.ar-fog__icon { flex: none; display: inline-flex; width: 20px; height: 20px; }
.ar-fog__icon > svg, .ar-fog__icon > img { width: 20px; height: 20px; }
.ar-fog__heading { flex: 1; min-width: 0; }
.ar-fog__title { margin: 0; font-size: 14px; font-weight: 600; }
.ar-fog__job { margin: 2px 0 0; color: var(--aui-muted, #52606d); font-size: 12px; }
.ar-fog__retry { flex: none; height: 28px; padding: 0 10px; border: 1px solid var(--aui-border, #e2e6eb); border-radius: var(--aui-radius, 4px); background: var(--aui-surface, #fff); color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
.ar-fog__retry:focus-visible, .ar-fog__close:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-fog__stats { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 12px 0 8px; }
.ar-fog__stats > div { display: flex; flex-direction: column; }
.ar-fog__stats dt { color: var(--aui-muted, #52606d); font-size: 11px; }
.ar-fog__stats dd { margin: 0; font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
.ar-fog__stats [data-bad] dd { color: var(--aui-danger, #c23838); }
.ar-fog__meter { display: flex; height: 4px; border-radius: 2px; overflow: hidden; background: var(--aui-subtle, #f4f6f8); margin-bottom: 12px; }
.ar-fog__meter > span { flex-basis: 0; }
.ar-fog__empty { margin: 0; color: var(--aui-muted, #52606d); }
.ar-fog__grid { display: grid; grid-template-columns: repeat(auto-fill, 18px); gap: 4px; }
.ar-fog__cell { width: 18px; height: 18px; padding: 0; border: 0; border-radius: 3px; cursor: pointer; background: var(--aui-subtle, #f4f6f8); box-shadow: inset 0 0 0 1px var(--aui-border, #e2e6eb); }
.ar-fog__cell:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-fog__cell[aria-pressed="true"] { outline: 2px solid var(--aui-ink, #0f1419); outline-offset: 1px; }
[data-status="done"].ar-fog__cell, .ar-fog__meter [data-status="done"], .ar-fog__legend [data-status="done"] .ar-fog__swatch { background: var(--aui-green, #3f9d6e); box-shadow: none; }
[data-status="running"].ar-fog__cell, .ar-fog__meter [data-status="running"], .ar-fog__legend [data-status="running"] .ar-fog__swatch { background: var(--aui-info, #3d5a99); box-shadow: none; }
[data-status="retrying"].ar-fog__cell, .ar-fog__meter [data-status="retrying"], .ar-fog__legend [data-status="retrying"] .ar-fog__swatch { background: var(--aui-amber, #feb800); box-shadow: none; }
[data-status="failed"].ar-fog__cell, .ar-fog__meter [data-status="failed"], .ar-fog__legend [data-status="failed"] .ar-fog__swatch { background: var(--aui-red, #eb5757); box-shadow: none; }
.ar-fog__cell[data-status="running"], .ar-fog__cell[data-status="retrying"] { animation: ar-fog-pulse 1.6s ease-in-out infinite; }
.ar-fog__cell[data-retried][data-status="done"] { box-shadow: inset 0 0 0 2px var(--aui-amber, #feb800); }
.ar-fog__legend { list-style: none; display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 10px 0 0; padding: 0; color: var(--aui-muted, #52606d); font-size: 12px; }
.ar-fog__legend li { display: inline-flex; align-items: center; gap: 5px; }
.ar-fog__swatch { width: 8px; height: 8px; border-radius: 2px; background: var(--aui-subtle, #f4f6f8); box-shadow: inset 0 0 0 1px var(--aui-border, #e2e6eb); }
.ar-fog__window { margin-top: 12px; padding: 10px 12px; border-radius: var(--aui-radius, 4px); background: var(--aui-subtle, #f4f6f8); }
.ar-fog__window-head { display: flex; align-items: center; gap: 8px; }
.ar-fog__window-title { flex: 1; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
.ar-fog__pill { flex: none; padding: 0 6px; border-radius: 999px; font-size: 11px; line-height: 18px; background: var(--aui-surface, #fff); color: var(--aui-muted, #52606d); }
.ar-fog__pill[data-status="done"] { background: var(--aui-success-soft, #e8f4ee); color: var(--aui-success, #277350); }
.ar-fog__pill[data-status="failed"] { background: var(--aui-danger-soft, #fdecec); color: var(--aui-danger, #c23838); }
.ar-fog__pill[data-status="running"] { background: var(--aui-info-soft, #edf1f8); color: var(--aui-info, #3d5a99); }
.ar-fog__pill[data-status="retrying"] { background: var(--aui-warning-soft, #fff5d6); color: var(--aui-warning, #875e00); }
.ar-fog__close { flex: none; width: 22px; height: 22px; padding: 0; border: 0; border-radius: var(--aui-radius-sm, 3px); background: transparent; color: var(--aui-muted, #52606d); font-size: 16px; line-height: 1; cursor: pointer; }
.ar-fog__facts { display: flex; flex-wrap: wrap; gap: 4px 18px; margin: 8px 0 0; }
.ar-fog__facts dt { color: var(--aui-muted, #52606d); font-size: 11px; }
.ar-fog__facts dd { margin: 0; font-variant-numeric: tabular-nums; }
.ar-fog__result { margin: 8px 0 0; }
.ar-fog__error { margin: 8px 0 0; color: var(--aui-danger, #c23838); overflow-wrap: anywhere; }
@keyframes ar-fog-pulse { 50% { opacity: 0.55; } }
@media (prefers-reduced-motion: reduce) { .ar-fog__cell { animation: none !important; } }
`;
