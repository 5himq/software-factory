"use client";

/*
 * ParallelAttempts: several agents trying the same task side by side, each with its approach,
 * its progress or its score, and a way to pick the one to keep. Written for Agentrail;
 * Apache-2.0 like the rest of the repo.
 *
 * The best attempt is the finished one with the highest score; it is marked, and it is the pick
 * unless `picked` says otherwise. The cards form a radio group (one pick), so arrow keys move
 * between the finished attempts and Space or Enter picks.
 */

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

export type AttemptStatus = "running" | "done" | "failed";

export type Attempt = {
  id: string;
  /** Short name, e.g. "Attempt A" */
  name: string;
  /** The approach in a few words, e.g. "Mock the payment API" */
  approach: string;
  /** Model behind it, shown after the name */
  model?: string;
  /** Small mark, e.g. the model maker's logo */
  icon?: ReactNode;
  status: AttemptStatus;
  /** 0 to 1, the bar while it runs */
  progress?: number;
  /** What it is doing now, e.g. "Running tests 12/20" */
  step?: string;
  /** 0–100 once finished; the highest finished score is the best */
  score?: number;
  /** One line about the result, or the error */
  note?: string;
  /** Duration in ms */
  took?: number;
  cost?: number;
};

export type ParallelAttemptsProps = {
  attempts: Attempt[];
  /** The shared goal, e.g. "Fix the flaky checkout test" */
  task?: string;
  /** Controlled pick; defaults to the best finished attempt */
  picked?: string | null;
  onPick?: (attempt: Attempt) => void;
  /** Formats costs; defaults to dollars */
  formatCost?: (amount: number) => string;
  title?: string;
  className?: string;
};

const dollars = (n: number) => `$${n < 1 ? n.toFixed(n < 0.1 ? 3 : 2) : n.toFixed(2)}`;

function took(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function ParallelAttempts({ attempts, task, picked: pickedProp, onPick, formatCost = dollars, title = "Attempts", className }: ParallelAttemptsProps) {
  const uid = useId();
  const finished = attempts.filter((a) => a.status === "done" && typeof a.score === "number");
  const best = finished.reduce<Attempt | null>((top, a) => (top === null || (a.score ?? 0) > (top.score ?? 0) ? a : top), null);
  const [ownPick, setOwnPick] = useState<string | null>(null);
  const picked = pickedProp !== undefined ? pickedProp : (ownPick ?? best?.id ?? null);
  const pickable = attempts.filter((a) => a.status === "done");

  const pick = (a: Attempt) => {
    if (a.status !== "done") return;
    if (pickedProp === undefined) setOwnPick(a.id);
    onPick?.(a);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>, a: Attempt) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      pick(a);
      return;
    }
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!dir || pickable.length === 0) return;
    e.preventDefault();
    const at = pickable.findIndex((p) => p.id === a.id);
    const next = pickable[(at + dir + pickable.length) % pickable.length];
    document.getElementById(`${uid}-${next.id}`)?.focus();
  };

  const doneCount = attempts.filter((a) => a.status !== "running").length;
  const totalCost = attempts.reduce((sum, a) => sum + (a.cost ?? 0), 0);
  const tabbable = picked && pickable.some((a) => a.id === picked) ? picked : pickable[0]?.id;

  return (
    <>
      <style href="ar-parallel-attempts" precedence="default">
        {css}
      </style>
      <section className={["ar-pa", className].filter(Boolean).join(" ")} aria-labelledby={`${uid}-t`}>
        <header className="ar-pa__head">
          <div className="ar-pa__heading">
            <h3 id={`${uid}-t`} className="ar-pa__title">
              {title}
            </h3>
            {task && <p className="ar-pa__task">{task}</p>}
          </div>
          <p className="ar-pa__meta">
            {doneCount}/{attempts.length} finished
            {totalCost > 0 ? ` · ${formatCost(totalCost)}` : ""}
          </p>
        </header>
        {attempts.length === 0 ? (
          <p className="ar-pa__empty">No attempts yet</p>
        ) : (
          <div className="ar-pa__grid" role="radiogroup" aria-labelledby={`${uid}-t`}>
            {attempts.map((a) => {
              const isPicked = picked === a.id;
              const isBest = best?.id === a.id;
              const canPick = a.status === "done";
              const progress = Math.max(0, Math.min(1, a.progress ?? 0));
              return (
                <div
                  key={a.id}
                  id={`${uid}-${a.id}`}
                  className="ar-pa__card"
                  data-status={a.status}
                  data-picked={isPicked ? "" : undefined}
                  role="radio"
                  aria-checked={isPicked}
                  aria-disabled={!canPick || undefined}
                  tabIndex={canPick && a.id === tabbable ? 0 : -1}
                  onClick={() => pick(a)}
                  onKeyDown={(e) => onKey(e, a)}
                >
                  <div className="ar-pa__top">
                    <span className="ar-pa__mark" aria-hidden="true">
                      {a.icon ?? a.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="ar-pa__name">{a.name}</span>
                    {a.model && <span className="ar-pa__model">{a.model}</span>}
                    {isBest && <span className="ar-pa__badge">Best</span>}
                    {isPicked && <span className="ar-pa__badge" data-picked="">Picked</span>}
                  </div>
                  <p className="ar-pa__approach">{a.approach}</p>
                  {a.status === "running" && (
                    <div className="ar-pa__state">
                      <span
                        className="ar-pa__bar"
                        role="progressbar"
                        aria-label={`${a.name} progress`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(progress * 100)}
                      >
                        <span style={{ width: `${progress * 100}%` }} />
                      </span>
                      <span className="ar-pa__step">{a.step ?? "Running…"}</span>
                    </div>
                  )}
                  {a.status === "done" && (
                    <div className="ar-pa__state">
                      {typeof a.score === "number" && (
                        <span className="ar-pa__score">
                          <span className="ar-pa__score-num">{Math.round(a.score)}</span>
                          <span className="ar-pa__bar" data-score="" aria-hidden="true">
                            <span style={{ width: `${Math.max(0, Math.min(100, a.score))}%` }} />
                          </span>
                        </span>
                      )}
                      {a.note && <span className="ar-pa__note">{a.note}</span>}
                    </div>
                  )}
                  {a.status === "failed" && (
                    <div className="ar-pa__state">
                      <span className="ar-pa__failed">Failed</span>
                      {a.note && <span className="ar-pa__note" data-error="">{a.note}</span>}
                    </div>
                  )}
                  {(a.took !== undefined || a.cost !== undefined) && (
                    <p className="ar-pa__facts">
                      {a.took !== undefined && <span>{took(a.took)}</span>}
                      {a.cost !== undefined && <span>{formatCost(a.cost)}</span>}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}

const css = `
.ar-pa { min-width: 0; color: var(--aui-ink, #0f1419); font-family: var(--aui-font, system-ui, sans-serif); font-size: 13px; }
.ar-pa__head { display: flex; align-items: flex-end; gap: 12px; margin-bottom: 10px; }
.ar-pa__heading { flex: 1; min-width: 0; }
.ar-pa__title { margin: 0; font-size: 14px; font-weight: 600; }
.ar-pa__task, .ar-pa__meta { margin: 2px 0 0; color: var(--aui-muted, #52606d); font-size: 12px; }
.ar-pa__meta { font-variant-numeric: tabular-nums; white-space: nowrap; }
.ar-pa__empty { margin: 0; color: var(--aui-muted, #52606d); }
.ar-pa__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr)); gap: 10px; }
.ar-pa__card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: var(--aui-radius-lg, 6px);
  background: var(--aui-surface, #fff);
  box-shadow: var(--aui-shadow-card, 0 0 0 1px #e2e6eb);
  outline: none;
  transition: box-shadow 120ms ease;
}
.ar-pa__card[data-status="done"] { cursor: pointer; }
.ar-pa__card[data-status="done"]:hover { box-shadow: 0 0 0 1px var(--aui-border-strong, #c5ccd6); }
.ar-pa__card[data-picked] { box-shadow: 0 0 0 2px var(--aui-primary, #101a38); }
.ar-pa__card:focus-visible { box-shadow: 0 0 0 2px var(--aui-focus, #3d5a99); }
.ar-pa__top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ar-pa__mark { flex: none; display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: var(--aui-radius-sm, 3px); background: var(--aui-subtle, #f4f6f8); font-size: 11px; font-weight: 600; color: var(--aui-muted, #52606d); overflow: hidden; }
.ar-pa__mark > svg, .ar-pa__mark > img { width: 14px; height: 14px; }
.ar-pa__name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ar-pa__model { color: var(--aui-muted, #52606d); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ar-pa__badge { flex: none; margin-left: auto; padding: 0 6px; border-radius: 999px; font-size: 11px; line-height: 18px; background: var(--aui-success-soft, #e8f4ee); color: var(--aui-success, #277350); }
.ar-pa__badge + .ar-pa__badge { margin-left: 0; }
.ar-pa__badge[data-picked] { background: var(--aui-primary, #101a38); color: var(--aui-on-primary, #fff); }
.ar-pa__approach { margin: 0; overflow-wrap: anywhere; }
.ar-pa__state { display: flex; flex-direction: column; gap: 4px; }
.ar-pa__bar { display: block; height: 4px; border-radius: 2px; background: var(--aui-subtle, #f4f6f8); overflow: hidden; flex: 1; }
.ar-pa__bar > span { display: block; height: 100%; border-radius: inherit; background: var(--aui-info, #3d5a99); transition: width 300ms ease; }
.ar-pa__bar[data-score] > span { background: var(--aui-green, #3f9d6e); }
.ar-pa__step, .ar-pa__note { color: var(--aui-muted, #52606d); font-size: 12px; overflow-wrap: anywhere; }
.ar-pa__note[data-error] { color: var(--aui-danger, #c23838); }
.ar-pa__score { display: flex; align-items: center; gap: 8px; }
.ar-pa__score-num { font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; min-width: 2ch; }
.ar-pa__failed { color: var(--aui-danger, #c23838); font-weight: 600; font-size: 12px; }
.ar-pa__facts { margin: 0; margin-top: auto; display: flex; gap: 10px; color: var(--aui-muted, #52606d); font-size: 12px; font-variant-numeric: tabular-nums; }
@media (prefers-reduced-motion: reduce) { .ar-pa__bar > span { transition: none; } }
`;
