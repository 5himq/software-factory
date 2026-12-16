"use client";

/*
 * StatCard: one headline number with its label, its change against the period before, an
 * optional chart and a footer line. Written for Agentrail; Apache-2.0 like the rest of the repo.
 *
 * A numeric value counts up from the number it showed before when it changes (skipped under
 * reduced motion). The whole card can be a link or a button through a stretched hit area, which
 * keeps the `action` slot in the corner clickable on its own.
 */

import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";

export type StatCardProps = {
  label: string;
  /** Numbers go through `format` and roll to a new value; strings are shown verbatim */
  value: number | string;
  /** Turns a numeric value into text; defaults to grouped digits */
  format?: (n: number) => string;
  /** Percent change against the previous period, e.g. 12.4 or -3 */
  change?: number;
  /** Turns the absolute change into text (the arrow carries the sign); defaults to "12.4%" */
  changeFormat?: (n: number) => string;
  /** Muted words after the change, e.g. "vs last week" */
  changeLabel?: string;
  /** For latency, errors or cost: a rise is shown as bad (red) and a fall as good (green) */
  lowerIsBetter?: boolean;
  /** Small icon before the label */
  icon?: ReactNode;
  /** A chart, e.g. a sparkline TrendChart */
  chart?: ReactNode;
  /** stacked: chart under the number · inline: chart beside it */
  layout?: "stacked" | "inline";
  /** Bottom line of the card */
  footer?: ReactNode;
  /** Shows placeholders for the number, change and chart at the same size */
  loading?: boolean;
  /** Turns the whole card into a link */
  href?: string;
  /** Turns the whole card into a button */
  onClick?: () => void;
  /** Extra attributes for the link or button that covers the card (role, aria-selected, tabIndex …) */
  hitProps?: HTMLAttributes<HTMLElement>;
  /** A small control in the top-right corner; stays clickable on a link or button card */
  action?: ReactNode;
  /** In a set of cards: false dims this one, true or undefined shows it fully */
  selected?: boolean;
  className?: string;
  style?: CSSProperties;
};

const REDUCED = "(prefers-reduced-motion: reduce)";

function grouped(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function percent(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return `${rounded}%`;
}

/** Counts from the last shown number to `target` over a short ease-out. */
function useRolling(target: number | null): number | null {
  const [shown, setShown] = useState(target);
  const last = useRef(target);
  useEffect(() => {
    const from = last.current;
    last.current = target;
    if (target === null || from === null || from === target) {
      setShown(target);
      return;
    }
    const reduced = typeof window !== "undefined" && window.matchMedia?.(REDUCED).matches;
    if (reduced || typeof requestAnimationFrame === "undefined") {
      setShown(target);
      return;
    }
    const begin = performance.now();
    const span = 600;
    let frame = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - begin) / span);
      const eased = 1 - (1 - p) ** 3;
      setShown(from + (target - from) * eased);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

export function StatCard({
  label,
  value,
  format = grouped,
  change,
  changeFormat = percent,
  changeLabel,
  lowerIsBetter = false,
  icon,
  chart,
  layout = "stacked",
  footer,
  loading = false,
  href,
  onClick,
  hitProps,
  action,
  selected,
  className,
  style,
}: StatCardProps) {
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : null;
  const rolled = useRolling(numeric);
  const text = numeric === null ? String(value) : format(rolled ?? numeric);

  const hasChange = typeof change === "number" && Number.isFinite(change);
  const direction = !hasChange || change === 0 ? "flat" : change > 0 ? "up" : "down";
  const mood =
    direction === "flat" ? "neutral" : (direction === "up") !== lowerIsBetter ? "good" : "bad";

  const hit =
    href !== undefined ? (
      <a {...(hitProps as HTMLAttributes<HTMLAnchorElement>)} className="ar-stat__hit" href={href} aria-label={label} />
    ) : onClick !== undefined ? (
      <button
        type="button"
        {...(hitProps as HTMLAttributes<HTMLButtonElement>)}
        className="ar-stat__hit"
        aria-label={label}
        onClick={onClick}
      />
    ) : null;

  return (
    <>
      <style href="ar-stat-card" precedence="default">
        {css}
      </style>
      <div
        className={["ar-stat", className].filter(Boolean).join(" ")}
        data-layout={layout}
        data-interactive={hit ? "" : undefined}
        data-dimmed={selected === false ? "" : undefined}
        data-loading={loading ? "" : undefined}
        style={style}
      >
        {hit}
        <div className="ar-stat__head">
          {icon != null && (
            <span className="ar-stat__icon" aria-hidden="true">
              {icon}
            </span>
          )}
          <span className="ar-stat__label">{label}</span>
          {action != null && <span className="ar-stat__action">{action}</span>}
        </div>
        <div className="ar-stat__main">
          <div className="ar-stat__figures">
            {loading ? (
              <span className="ar-stat__ph ar-stat__ph--value" aria-hidden="true" />
            ) : (
              <span className="ar-stat__value">{text}</span>
            )}
            {loading ? (
              <span className="ar-stat__ph ar-stat__ph--change" aria-hidden="true" />
            ) : hasChange ? (
              <span className="ar-stat__change" data-mood={mood}>
                <span aria-hidden="true">{direction === "up" ? "↑" : direction === "down" ? "↓" : "→"}</span>
                <span className="ar-stat__sr">{direction === "up" ? "up " : direction === "down" ? "down " : "unchanged "}</span>
                {changeFormat(Math.abs(change))}
                {changeLabel && <span className="ar-stat__change-label"> {changeLabel}</span>}
              </span>
            ) : null}
          </div>
          {chart != null && (
            <div className="ar-stat__chart">{loading ? <span className="ar-stat__ph ar-stat__ph--chart" aria-hidden="true" /> : chart}</div>
          )}
        </div>
        {footer != null && <div className="ar-stat__foot">{footer}</div>}
      </div>
    </>
  );
}

const css = `
.ar-stat {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 14px 16px;
  border-radius: var(--aui-radius-lg, 6px);
  background: var(--aui-surface, #fff);
  box-shadow: var(--aui-shadow-card, 0 0 0 1px #e2e6eb);
  color: var(--aui-ink, #0f1419);
  font-family: var(--aui-font, system-ui, sans-serif);
  transition: opacity 160ms ease, box-shadow 160ms ease;
}
.ar-stat[data-dimmed] > :not(.ar-stat__hit) { opacity: 0.55; }
.ar-stat[data-interactive]:hover { box-shadow: 0 0 0 1px var(--aui-border-strong, #c5ccd6); }
.ar-stat__hit {
  position: absolute;
  inset: 0;
  z-index: 1;
  border: 0;
  padding: 0;
  margin: 0;
  background: transparent;
  border-radius: inherit;
  cursor: pointer;
}
.ar-stat__hit:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 2px; }
.ar-stat__head { display: flex; align-items: center; gap: 6px; min-height: 20px; }
.ar-stat__icon { display: inline-flex; width: 16px; height: 16px; color: var(--aui-muted, #52606d); }
.ar-stat__icon > svg { width: 16px; height: 16px; }
.ar-stat__label { flex: 1; min-width: 0; font-size: 13px; color: var(--aui-muted, #52606d); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-stat__action { position: relative; z-index: 2; margin-left: auto; }
.ar-stat__main { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.ar-stat[data-layout="inline"] .ar-stat__main { flex-direction: row; align-items: flex-end; justify-content: space-between; }
.ar-stat[data-layout="inline"] .ar-stat__chart { flex: 0 1 50%; }
.ar-stat__figures { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; min-width: 0; }
.ar-stat__value { font-size: 26px; line-height: 1.15; font-weight: 600; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; }
.ar-stat__change { font-size: 12px; font-variant-numeric: tabular-nums; display: inline-flex; gap: 3px; align-items: baseline; }
.ar-stat__change[data-mood="good"] { color: var(--aui-success, #277350); }
.ar-stat__change[data-mood="bad"] { color: var(--aui-danger, #c23838); }
.ar-stat__change[data-mood="neutral"] { color: var(--aui-muted, #52606d); }
.ar-stat__change-label { color: var(--aui-muted, #52606d); }
.ar-stat__chart { min-width: 0; }
.ar-stat__foot { font-size: 12px; color: var(--aui-muted, #52606d); }
.ar-stat__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.ar-stat__ph { display: inline-block; border-radius: var(--aui-radius-sm, 3px); background: var(--aui-subtle, #f4f6f8); animation: ar-stat-pulse 1.4s ease-in-out infinite; }
.ar-stat__ph--value { width: 96px; height: 30px; }
.ar-stat__ph--change { width: 56px; height: 14px; }
.ar-stat__ph--chart { display: block; width: 100%; height: 40px; }
@keyframes ar-stat-pulse { 50% { opacity: 0.5; } }
@media (prefers-reduced-motion: reduce) {
  .ar-stat__ph { animation: none; }
}
`;
