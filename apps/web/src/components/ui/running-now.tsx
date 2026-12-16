"use client";

/*
 * RunningNow: a pill that sums up the tasks in flight and opens a panel listing each one with
 * its step, its progress and quick actions. Written for Agentrail; Apache-2.0 like the rest of
 * the repo.
 *
 * The pill names what matters most: tasks that need you, then running ones, then paused ones.
 * The panel is a non-modal disclosure: Esc or a click outside closes it and returns focus to the
 * pill, and arrow keys move between the rows. Labels with "{n}" get the count put in; labels
 * without it get the count in front ("running" → "3 running").
 */

import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

export type RunningTaskState = "running" | "paused" | "needs-you" | "done";

export type RunningTask = {
  id: string;
  title: string;
  /** The current step, or what it waits for */
  step: string;
  /** Steps finished */
  done: number;
  /** Steps in all */
  total: number;
  state: RunningTaskState;
};

export type RunningNowLabels = {
  title: string;
  running: string;
  needsYou: string;
  /** Singular of needsYou */
  needsYouOne: string;
  needsYouBadge: string;
  paused: string;
  /** Pill text when only paused tasks remain */
  pausedCount: string;
  done: string;
  pause: string;
  resume: string;
  open: string;
  openAll: string;
  empty: string;
  idle: string;
};

export type RunningNowProps = {
  tasks: RunningTask[];
  onPause?: (id: string) => void;
  onResume?: (id: string) => void;
  /** Opens a task (its row, or the Open button of a task that needs you) */
  onOpen?: (id: string) => void;
  /** Opens the full list; the footer link shows only when set */
  onOpenAll?: () => void;
  defaultOpen?: boolean;
  /** Controlled open state */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Which edge of the pill the panel lines up with */
  align?: "start" | "end";
  labels?: Partial<RunningNowLabels>;
  className?: string;
};

const DEFAULTS: RunningNowLabels = {
  title: "Running now",
  running: "running",
  needsYou: "need you",
  needsYouOne: "needs you",
  needsYouBadge: "Needs you",
  paused: "Paused",
  pausedCount: "paused",
  done: "Done",
  pause: "Pause",
  resume: "Resume",
  open: "Open",
  openAll: "View all",
  empty: "Nothing is running",
  idle: "Idle",
};

const fill = (label: string, n: number) => (label.includes("{n}") ? label.replaceAll("{n}", String(n)) : `${n} ${label}`);

const RANK: Record<RunningTaskState, number> = { "needs-you": 0, running: 1, paused: 2, done: 3 };

export function RunningNow({
  tasks,
  onPause,
  onResume,
  onOpen,
  onOpenAll,
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  align = "end",
  labels: labelsProp,
  className,
}: RunningNowProps) {
  const L = { ...DEFAULTS, ...labelsProp };
  const uid = useId();
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = openProp ?? ownOpen;
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const setOpen = (next: boolean, refocus = false) => {
    if (openProp === undefined) setOwnOpen(next);
    onOpenChange?.(next);
    if (!next && refocus) pillRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  });

  const needs = tasks.filter((t) => t.state === "needs-you").length;
  const running = tasks.filter((t) => t.state === "running").length;
  const paused = tasks.filter((t) => t.state === "paused").length;
  const summary =
    needs > 0
      ? needs === 1
        ? fill(L.needsYouOne, 1)
        : fill(L.needsYou, needs)
      : running > 0
        ? fill(L.running, running)
        : paused > 0
          ? fill(L.pausedCount, paused)
          : L.idle;
  const tone = needs > 0 ? "attention" : running > 0 ? "running" : paused > 0 ? "paused" : "idle";
  const sorted = [...tasks].sort((a, b) => RANK[a.state] - RANK[b.state]);

  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false, true);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...(panelRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    if (rows.length === 0) return;
    e.preventDefault();
    const at = rows.findIndex((r) => r.contains(document.activeElement));
    const next = e.key === "ArrowDown" ? (at + 1) % rows.length : (at - 1 + rows.length) % rows.length;
    rows[next]?.focus();
  };

  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (open && !rootRef.current?.contains(e.relatedTarget as Node | null) && e.relatedTarget !== null) setOpen(false);
  };

  return (
    <>
      <style href="ar-running-now" precedence="default">
        {css}
      </style>
      <div ref={rootRef} className={["ar-rn", className].filter(Boolean).join(" ")} data-align={align} onBlur={onBlur}>
        <button
          ref={pillRef}
          type="button"
          className="ar-rn__pill"
          data-tone={tone}
          aria-expanded={open}
          aria-controls={`${uid}-panel`}
          aria-label={`${L.title}: ${summary}`}
          onClick={() => setOpen(!open)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && open) {
              e.preventDefault();
              setOpen(false);
            }
            if (e.key === "ArrowDown" && !open) {
              e.preventDefault();
              setOpen(true);
            }
          }}
        >
          <span className="ar-rn__dot" aria-hidden="true" />
          <span className="ar-rn__summary">{summary}</span>
          {needs > 0 && running > 0 && <span className="ar-rn__more">· {fill(L.running, running)}</span>}
        </button>
        <div
          ref={panelRef}
          id={`${uid}-panel`}
          className="ar-rn__panel"
          role="region"
          aria-label={L.title}
          hidden={!open}
          onKeyDown={onPanelKey}
        >
          <div className="ar-rn__head">
            <span className="ar-rn__title">{L.title}</span>
            <span className="ar-rn__count">{tasks.length}</span>
          </div>
          {sorted.length === 0 ? (
            <p className="ar-rn__empty">{L.empty}</p>
          ) : (
            <ul className="ar-rn__list">
              {sorted.map((t) => {
                const pct = t.total > 0 ? Math.max(0, Math.min(1, t.done / t.total)) : 0;
                return (
                  <li key={t.id} className="ar-rn__item" data-state={t.state}>
                    <button
                      type="button"
                      className="ar-rn__row"
                      data-row=""
                      onClick={() => {
                        onOpen?.(t.id);
                        setOpen(false);
                      }}
                    >
                      <span className="ar-rn__row-top">
                        <span className="ar-rn__name">{t.title}</span>
                        {t.state === "needs-you" && <span className="ar-rn__badge">{L.needsYouBadge}</span>}
                        {t.state === "paused" && <span className="ar-rn__badge" data-quiet="">{L.paused}</span>}
                        {t.state === "done" && <span className="ar-rn__badge" data-done="">{L.done}</span>}
                      </span>
                      <span className="ar-rn__step">{t.step}</span>
                      <span className="ar-rn__progress">
                        <span
                          className="ar-rn__bar"
                          role="progressbar"
                          aria-label={`${t.title} progress`}
                          aria-valuemin={0}
                          aria-valuemax={t.total}
                          aria-valuenow={t.done}
                        >
                          <span style={{ width: `${pct * 100}%` }} />
                        </span>
                        <span className="ar-rn__frac">
                          {t.done}/{t.total}
                        </span>
                      </span>
                    </button>
                    <span className="ar-rn__actions">
                      {t.state === "running" && onPause && (
                        <button type="button" className="ar-rn__act" aria-label={`${L.pause} ${t.title}`} onClick={() => onPause(t.id)}>
                          {L.pause}
                        </button>
                      )}
                      {t.state === "paused" && onResume && (
                        <button type="button" className="ar-rn__act" aria-label={`${L.resume} ${t.title}`} onClick={() => onResume(t.id)}>
                          {L.resume}
                        </button>
                      )}
                      {t.state === "needs-you" && onOpen && (
                        <button
                          type="button"
                          className="ar-rn__act"
                          data-primary=""
                          aria-label={`${L.open} ${t.title}`}
                          onClick={() => {
                            onOpen(t.id);
                            setOpen(false);
                          }}
                        >
                          {L.open}
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {onOpenAll && (
            <div className="ar-rn__foot">
              <button
                type="button"
                className="ar-rn__all"
                onClick={() => {
                  onOpenAll();
                  setOpen(false);
                }}
              >
                {L.openAll} →
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

const css = `
.ar-rn { position: relative; display: inline-block; font-family: var(--aui-font, system-ui, sans-serif); font-size: 13px; color: var(--aui-ink, #0f1419); }
.ar-rn__pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--aui-border, #e2e6eb);
  border-radius: 999px;
  background: var(--aui-surface, #fff);
  color: inherit;
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.ar-rn__pill:hover { border-color: var(--aui-border-strong, #c5ccd6); }
.ar-rn__pill:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-rn__dot { width: 8px; height: 8px; border-radius: 50%; background: var(--aui-placeholder, #7b8794); }
.ar-rn__pill[data-tone="running"] .ar-rn__dot { background: var(--aui-info, #3d5a99); animation: ar-rn-pulse 1.6s ease-in-out infinite; }
.ar-rn__pill[data-tone="attention"] .ar-rn__dot { background: var(--aui-amber, #feb800); }
.ar-rn__more { color: var(--aui-muted, #52606d); }
.ar-rn__panel {
  position: absolute;
  top: calc(100% + 6px);
  z-index: 50;
  width: min(380px, calc(100vw - 24px));
  border-radius: var(--aui-radius-lg, 6px);
  background: var(--aui-overlay, #fff);
  box-shadow: var(--aui-shadow-popover, 0 8px 24px rgba(0,0,0,.14));
  overflow: hidden;
}
.ar-rn[data-align="end"] .ar-rn__panel { right: 0; }
.ar-rn[data-align="start"] .ar-rn__panel { left: 0; }
.ar-rn__panel[hidden] { display: none; }
.ar-rn__head { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--aui-border, #e2e6eb); }
.ar-rn__title { font-weight: 600; }
.ar-rn__count { color: var(--aui-muted, #52606d); font-variant-numeric: tabular-nums; }
.ar-rn__empty { margin: 0; padding: 18px 14px; color: var(--aui-muted, #52606d); }
.ar-rn__list { list-style: none; margin: 0; padding: 4px; max-height: 360px; overflow-y: auto; }
.ar-rn__item { display: flex; align-items: center; gap: 6px; border-radius: var(--aui-radius, 4px); }
.ar-rn__item:hover { background: var(--aui-subtle, #f4f6f8); }
.ar-rn__row { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; border-radius: var(--aui-radius, 4px); }
.ar-rn__row:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: -2px; }
.ar-rn__row-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ar-rn__name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.ar-rn__badge { flex: none; padding: 0 6px; border-radius: 999px; font-size: 11px; line-height: 18px; background: var(--aui-warning-soft, #fff5d6); color: var(--aui-warning, #875e00); }
.ar-rn__badge[data-quiet] { background: var(--aui-subtle, #f4f6f8); color: var(--aui-muted, #52606d); }
.ar-rn__badge[data-done] { background: var(--aui-success-soft, #e8f4ee); color: var(--aui-success, #277350); }
.ar-rn__step { color: var(--aui-muted, #52606d); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-rn__progress { display: flex; align-items: center; gap: 8px; }
.ar-rn__bar { flex: 1; height: 4px; border-radius: 2px; background: var(--aui-subtle, #f4f6f8); overflow: hidden; }
.ar-rn__bar > span { display: block; height: 100%; background: var(--aui-info, #3d5a99); border-radius: inherit; transition: width 300ms ease; }
.ar-rn__item[data-state="needs-you"] .ar-rn__bar > span { background: var(--aui-amber, #feb800); }
.ar-rn__item[data-state="paused"] .ar-rn__bar > span { background: var(--aui-placeholder, #7b8794); }
.ar-rn__item[data-state="done"] .ar-rn__bar > span { background: var(--aui-green, #3f9d6e); }
.ar-rn__frac { flex: none; font-size: 11px; color: var(--aui-muted, #52606d); font-variant-numeric: tabular-nums; }
.ar-rn__actions { flex: none; display: inline-flex; padding-right: 8px; }
.ar-rn__act {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--aui-border, #e2e6eb);
  border-radius: var(--aui-radius, 4px);
  background: var(--aui-surface, #fff);
  color: inherit;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ar-rn__act[data-primary] { border-color: transparent; background: var(--aui-primary, #101a38); color: var(--aui-on-primary, #fff); }
.ar-rn__act:focus-visible, .ar-rn__all:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-rn__foot { padding: 6px 8px; border-top: 1px solid var(--aui-border, #e2e6eb); }
.ar-rn__all { width: 100%; height: 30px; border: 0; border-radius: var(--aui-radius, 4px); background: transparent; color: var(--aui-ink, #0f1419); font: inherit; text-align: left; padding: 0 8px; cursor: pointer; }
.ar-rn__all:hover { background: var(--aui-subtle, #f4f6f8); }
@keyframes ar-rn-pulse { 50% { opacity: 0.4; } }
@media (prefers-reduced-motion: reduce) { .ar-rn__pill .ar-rn__dot { animation: none; } .ar-rn__bar > span { transition: none; } }
`;
