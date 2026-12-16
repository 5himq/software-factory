"use client";

/*
 * DiffTimeline: every edit an agent made during a run, laid out per file along a time axis, with
 * lines added rising above each file's baseline and lines removed hanging below it. Written for
 * Agentrail; Apache-2.0 like the rest of the repo.
 *
 * The bar scale comes from all edits (not only the ones shown yet), so replaying a run with a
 * growing `elapsed` never rescales what is already drawn. Each edit mark is a button: hover or
 * focus shows its file, time, counts and any diff lines. The agent gets a small symmetric pixel
 * mark derived from its id.
 */

import { useId, useMemo, useState, type CSSProperties } from "react";

export type DiffLine = { kind: "add" | "del" | "ctx"; text: string };

export type DiffEdit = {
  /** Seconds after the run started */
  at: number;
  /** File path, e.g. "components/hero.tsx" */
  file: string;
  added: number;
  removed: number;
  /** A few changed lines for the tooltip */
  diff?: DiffLine[];
};

export type DiffTimelineProps = {
  /** The agent that made the edits; its id seeds its pixel mark */
  agent: { id: string; name: string };
  /** Muted text after the name, e.g. "PR #214" */
  context?: string;
  /** All edits of the run */
  edits: DiffEdit[];
  /** Seconds since the start; later edits stay hidden (default: show all) */
  elapsed?: number;
  /** The agent is still writing: the mark twinkles and the status names the current file */
  live?: boolean;
  /** Axis length in seconds (default: the last edit rounded up to a whole minute) */
  duration?: number;
  /** Visible file rows before the list scrolls (default 7) */
  maxRows?: number;
  className?: string;
};

const ROW = 30;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A 5×5 mirrored pixel mark, colored from the id. */
function PixelMark({ id, live }: { id: string; live: boolean }) {
  const h = hash(id);
  const hue = h % 360;
  const cells: [number, number][] = [];
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 3; x++) {
      if ((h >> (y * 3 + x)) & 1) {
        cells.push([x, y]);
        if (x < 2) cells.push([4 - x, y]);
      }
    }
  if (cells.length === 0) cells.push([2, 2]);
  return (
    <svg className="ar-dtl__mark" data-live={live ? "" : undefined} viewBox="0 0 5 5" width="20" height="20" aria-hidden="true" focusable="false" shapeRendering="crispEdges">
      <rect width="5" height="5" fill={`hsl(${hue} 60% 92%)`} />
      {cells.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill={`hsl(${hue} 55% 42%)`} />
      ))}
    </svg>
  );
}

function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function DiffTimeline({ agent, context, edits, elapsed, live = false, duration, maxRows = 7, className }: DiffTimelineProps) {
  const uid = useId();
  const [tip, setTip] = useState<number | null>(null);

  const end = duration ?? Math.max(60, Math.ceil(Math.max(0, ...edits.map((e) => e.at)) / 60) * 60);
  const peak = Math.max(1, ...edits.map((e) => Math.max(e.added, e.removed)));
  const shown = useMemo(
    () => edits.map((e, i) => ({ ...e, i })).filter((e) => elapsed === undefined || e.at <= elapsed),
    [edits, elapsed],
  );

  // Files in the order they were first touched (over all edits, so rows never reorder)
  const files = useMemo(() => {
    const order: string[] = [];
    for (const e of [...edits].sort((a, b) => a.at - b.at)) if (!order.includes(e.file)) order.push(e.file);
    return order;
  }, [edits]);
  const visibleFiles = files.filter((f) => shown.some((e) => e.file === f));

  const added = shown.reduce((s, e) => s + e.added, 0);
  const removed = shown.reduce((s, e) => s + e.removed, 0);
  const latest = shown.length ? shown.reduce((a, b) => (b.at >= a.at ? b : a)) : null;
  const status = live && latest ? `Editing ${base(latest.file)}` : `${visibleFiles.length} ${visibleFiles.length === 1 ? "file" : "files"}`;
  const playhead = elapsed !== undefined ? Math.min(1, Math.max(0, elapsed / end)) : null;
  const ticks = Array.from({ length: 5 }, (_, i) => (end * i) / 4);
  const active = tip !== null ? edits[tip] : null;

  return (
    <>
      <style href="ar-diff-timeline" precedence="default">
        {css}
      </style>
      <section className={["ar-dtl", className].filter(Boolean).join(" ")} aria-labelledby={`${uid}-t`} data-live={live ? "" : undefined}>
        <header className="ar-dtl__head">
          <PixelMark id={agent.id} live={live} />
          <h3 id={`${uid}-t`} className="ar-dtl__name">
            {agent.name}
          </h3>
          {context && <span className="ar-dtl__context">{context}</span>}
          <span className="ar-dtl__status" aria-live={live ? "polite" : undefined}>
            {status}
          </span>
          <span className="ar-dtl__totals">
            <span className="ar-dtl__add">+{added}</span> <span className="ar-dtl__del">−{removed}</span>
          </span>
        </header>
        {edits.length === 0 ? (
          <p className="ar-dtl__empty">No edits yet</p>
        ) : (
          <>
            <div className="ar-dtl__rows" style={{ height: Math.max(1, Math.min(files.length, maxRows)) * ROW } as CSSProperties}>
              {files.map((file) => {
                const own = shown.filter((e) => e.file === file);
                const fAdded = own.reduce((s, e) => s + e.added, 0);
                const fRemoved = own.reduce((s, e) => s + e.removed, 0);
                return (
                  <div key={file} className="ar-dtl__row" data-empty={own.length === 0 ? "" : undefined}>
                    <span className="ar-dtl__file" title={file}>
                      {file}
                    </span>
                    <span className="ar-dtl__track">
                      {playhead !== null && <span className="ar-dtl__playhead" style={{ left: `${playhead * 100}%` }} aria-hidden="true" />}
                      {own.map((e) => {
                        const x = Math.min(1, Math.max(0, e.at / end)) * 100;
                        return (
                          <button
                            key={e.i}
                            type="button"
                            className="ar-dtl__edit"
                            data-latest={live && latest === e ? "" : undefined}
                            style={{ left: `${x}%` }}
                            aria-label={`${file} at ${clock(e.at)}: ${e.added} added, ${e.removed} removed`}
                            aria-describedby={tip === e.i ? `${uid}-tip` : undefined}
                            onPointerEnter={() => setTip(e.i)}
                            onPointerLeave={() => setTip((t) => (t === e.i ? null : t))}
                            onFocus={() => setTip(e.i)}
                            onBlur={() => setTip((t) => (t === e.i ? null : t))}
                          >
                            <span className="ar-dtl__up" style={{ height: `${(e.added / peak) * 50}%` }} />
                            <span className="ar-dtl__down" style={{ height: `${(e.removed / peak) * 50}%` }} />
                          </button>
                        );
                      })}
                    </span>
                    <span className="ar-dtl__count">
                      <span className="ar-dtl__add">+{fAdded}</span> <span className="ar-dtl__del">−{fRemoved}</span>
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="ar-dtl__axis" aria-hidden="true">
              <span className="ar-dtl__file" />
              <span className="ar-dtl__ticks">
                {ticks.map((t, i) => (
                  <span key={t} style={{ left: `${(i / 4) * 100}%` }}>
                    {clock(t)}
                  </span>
                ))}
              </span>
              <span className="ar-dtl__count" />
            </div>
          </>
        )}
        {active && (
          <div id={`${uid}-tip`} className="ar-dtl__tip" role="tooltip">
            <div className="ar-dtl__tip-head">
              <span className="ar-dtl__tip-file">{active.file}</span>
              <span className="ar-dtl__tip-time">{clock(active.at)}</span>
              <span className="ar-dtl__add">+{active.added}</span>
              <span className="ar-dtl__del">−{active.removed}</span>
            </div>
            {active.diff && active.diff.length > 0 && (
              <pre className="ar-dtl__diff">
                {active.diff.map((l, i) => (
                  <span key={i} data-kind={l.kind}>
                    {l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}
                    {l.text}
                    {"\n"}
                  </span>
                ))}
              </pre>
            )}
          </div>
        )}
      </section>
    </>
  );
}

const css = `
.ar-dtl { position: relative; min-width: 0; padding: 12px 16px; border-radius: var(--aui-radius-lg, 6px); background: var(--aui-surface, #fff); box-shadow: var(--aui-shadow-card, 0 0 0 1px #e2e6eb); color: var(--aui-ink, #0f1419); font-family: var(--aui-font, system-ui, sans-serif); font-size: 13px; }
.ar-dtl__head { display: flex; align-items: center; gap: 8px; min-width: 0; margin-bottom: 10px; }
.ar-dtl__mark { flex: none; border-radius: 3px; }
.ar-dtl__mark[data-live] { animation: ar-dtl-twinkle 1.2s ease-in-out infinite; }
.ar-dtl__name { margin: 0; font-size: 14px; font-weight: 600; white-space: nowrap; }
.ar-dtl__context { color: var(--aui-muted, #52606d); white-space: nowrap; }
.ar-dtl__status { margin-left: auto; color: var(--aui-muted, #52606d); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.ar-dtl__totals, .ar-dtl__count { font-family: var(--aui-font-mono, ui-monospace, monospace); font-size: 12px; white-space: nowrap; }
.ar-dtl__add { color: var(--aui-success, #277350); }
.ar-dtl__del { color: var(--aui-danger, #c23838); }
.ar-dtl__empty { margin: 0; color: var(--aui-muted, #52606d); }
.ar-dtl__rows { overflow-y: auto; }
.ar-dtl__row, .ar-dtl__axis { display: grid; grid-template-columns: minmax(80px, 30%) 1fr 76px; align-items: center; gap: 10px; height: ${ROW}px; }
.ar-dtl__row + .ar-dtl__row { border-top: 1px solid var(--aui-border, #e2e6eb); }
.ar-dtl__row[data-empty] { opacity: 0.4; }
.ar-dtl__file { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; font-family: var(--aui-font-mono, ui-monospace, monospace); font-size: 12px; }
.ar-dtl__count { text-align: right; }
.ar-dtl__track { position: relative; height: 100%; }
.ar-dtl__track::before { content: ""; position: absolute; left: 0; right: 0; top: 50%; height: 1px; background: var(--aui-border, #e2e6eb); }
.ar-dtl__playhead { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--aui-border-strong, #c5ccd6); }
.ar-dtl__edit { position: absolute; top: 2px; bottom: 2px; width: 6px; margin-left: -3px; padding: 0; border: 0; background: transparent; cursor: default; border-radius: 2px; }
.ar-dtl__edit:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-dtl__up, .ar-dtl__down { position: absolute; left: 1px; right: 1px; min-height: 2px; border-radius: 1px; }
.ar-dtl__up { bottom: 50%; background: var(--aui-green, #3f9d6e); }
.ar-dtl__down { top: 50%; background: var(--aui-red, #eb5757); }
.ar-dtl__edit[data-latest] .ar-dtl__up, .ar-dtl__edit[data-latest] .ar-dtl__down { box-shadow: 0 0 6px currentColor; animation: ar-dtl-twinkle 1.2s ease-in-out infinite; }
.ar-dtl__axis { height: 18px; color: var(--aui-muted, #52606d); font-size: 11px; font-variant-numeric: tabular-nums; }
.ar-dtl__ticks { position: relative; height: 100%; }
.ar-dtl__ticks > span { position: absolute; top: 2px; transform: translateX(-50%); }
.ar-dtl__ticks > span:first-child { transform: none; }
.ar-dtl__ticks > span:last-child { transform: translateX(-100%); }
.ar-dtl__tip { position: absolute; left: 16px; right: 16px; bottom: calc(100% + 6px); z-index: 5; padding: 8px 10px; border-radius: var(--aui-radius, 4px); background: var(--aui-overlay, #fff); box-shadow: var(--aui-shadow-popover, 0 8px 24px rgba(0,0,0,.14)); pointer-events: none; }
.ar-dtl__tip-head { display: flex; gap: 8px; align-items: baseline; font-size: 12px; font-family: var(--aui-font-mono, ui-monospace, monospace); }
.ar-dtl__tip-file { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-dtl__tip-time { color: var(--aui-muted, #52606d); }
.ar-dtl__diff { margin: 6px 0 0; padding: 6px 8px; border-radius: var(--aui-radius-sm, 3px); background: var(--aui-subtle, #f4f6f8); font-family: var(--aui-font-mono, ui-monospace, monospace); font-size: 11px; line-height: 16px; white-space: pre-wrap; overflow: hidden; max-height: 160px; }
.ar-dtl__diff [data-kind="add"] { color: var(--aui-success, #277350); }
.ar-dtl__diff [data-kind="del"] { color: var(--aui-danger, #c23838); }
.ar-dtl__diff [data-kind="ctx"] { color: var(--aui-muted, #52606d); }
@keyframes ar-dtl-twinkle { 50% { opacity: 0.55; } }
@media (prefers-reduced-motion: reduce) { .ar-dtl__mark[data-live], .ar-dtl__edit[data-latest] .ar-dtl__up, .ar-dtl__edit[data-latest] .ar-dtl__down { animation: none; } }
`;
