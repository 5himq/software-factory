"use client";

/*
 * TrendChart: a small SVG chart for a few series over shared x labels, as lines, filled areas,
 * grouped bars or a bare sparkline. Written for Agentrail; Apache-2.0 like the rest of the repo.
 *
 * The plot is drawn at its measured width (falling back to a stretched viewBox before the first
 * measurement, e.g. in server-rendered HTML). Pointer and arrow keys pick a point; the picked
 * point can be controlled. A visually hidden table carries every value for screen readers.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export type TrendSeries = {
  label: string;
  /** One value per x label; null or NaN leaves a gap */
  values: (number | null)[];
  /** Any CSS color; defaults to the palette, or gray for a `previous` series */
  color?: string;
  /** The earlier period: dashed line, faint bar, no area fill */
  previous?: boolean;
};

export type TrendChartProps = {
  /** Short x-axis labels, e.g. "Mar 4" */
  labels: string[];
  /** Longer labels for the tooltip header; falls back to `labels` */
  tooltipLabels?: string[];
  series: TrendSeries[];
  variant?: "line" | "area" | "bar" | "sparkline";
  /** Formats tooltip values, and the axis unless `axisFormat` is given */
  format?: (n: number) => string;
  /** Compact numbers for the value axis */
  axisFormat?: (n: number) => string;
  /** Plot height in px: 152 by default, 40 for a sparkline */
  height?: number;
  /** true: value and label axes · "x": labels only · false: none. Sparklines default to none */
  axis?: boolean | "x";
  /** Show the value popover (the point is still marked when off) */
  tooltip?: boolean;
  /** Value axis starts at zero (default); false fits the axis to the data. Bars always start at zero */
  zero?: boolean;
  /** Controlled highlighted index; null for none, undefined to leave it to the chart */
  index?: number | null;
  /** The highlighted index moved (pointer or keys) or was cleared (null) */
  onIndexChange?: (index: number | null) => void;
  /** Index highlighted while nobody points at the chart */
  defaultIndex?: number;
  /** Accessible name, e.g. "Spend per day" */
  label?: string;
  /** Muted text inside the plot when there is nothing to draw */
  emptyText?: string;
  className?: string;
};

const PALETTE = [
  "var(--aui-blue, #3d5a99)",
  "var(--aui-purple, #6d4ab8)",
  "#2a9d8f",
  "var(--aui-amber, #feb800)",
  "#d6589f",
  "var(--aui-green, #3f9d6e)",
];
const PREVIOUS = "var(--aui-placeholder, #7b8794)";

const plain = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const finite = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

/** Round, readable axis steps covering [lo, hi]. */
function ticks(lo: number, hi: number, count: number): number[] {
  if (lo === hi) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.1;
    lo -= pad;
    hi += pad;
  }
  const raw = (hi - lo) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const first = Math.floor(lo / step) * step;
  const out: number[] = [];
  for (let v = first; v <= hi + step * 0.5 && out.length < 12; v += step) out.push(Number(v.toPrecision(12)));
  if (out[out.length - 1] < hi) out.push(Number((out[out.length - 1] + step).toPrecision(12)));
  return out;
}

export function TrendChart({
  labels,
  tooltipLabels,
  series,
  variant = "line",
  format = plain,
  axisFormat,
  height,
  axis,
  tooltip = true,
  zero = true,
  index,
  onIndexChange,
  defaultIndex,
  label,
  emptyText = "No data yet",
  className,
}: TrendChartProps) {
  const uid = useId();
  const spark = variant === "sparkline";
  const plotH = height ?? (spark ? 40 : 152);
  const showAxis = axis ?? !spark;
  const showY = showAxis === true;
  const showX = showAxis === true || showAxis === "x";

  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth || null);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [hover, setHover] = useState<number | null>(null);
  const [keyIndex, setKeyIndex] = useState<number | null>(null);
  const live = hover ?? keyIndex;
  const active = index !== undefined ? index : (live ?? defaultIndex ?? null);
  const pick = (i: number | null) => {
    if (index === undefined) setHover(i);
    onIndexChange?.(i);
  };

  const n = labels.length;
  const colors = series.map((s, i) => s.color ?? (s.previous ? PREVIOUS : PALETTE[i % PALETTE.length]));
  const values = series.flatMap((s) => s.values.filter(finite));
  const empty = n === 0 || values.length === 0;

  const scale = useMemo(() => {
    if (values.length === 0) return { lo: 0, hi: 1, ticks: [0, 1] };
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (zero || variant === "bar") {
      lo = Math.min(0, lo);
      hi = Math.max(0, hi);
    }
    if (spark) {
      if (lo === hi) return { lo: lo - 1, hi: hi + 1, ticks: [] };
      return { lo, hi, ticks: [] };
    }
    const t = ticks(lo, hi, plotH < 120 ? 2 : 4);
    return { lo: Math.min(t[0], lo), hi: Math.max(t[t.length - 1], hi), ticks: t };
  }, [values.join(","), zero, variant, spark, plotH]);

  const yLabel = axisFormat ?? format;
  const gutterL = showY ? Math.max(28, Math.max(...scale.ticks.map((t) => yLabel(t).length), 1) * 6.5 + 8) : 0;
  const gutterB = showX ? 20 : 0;
  const padTop = spark ? 3 : 8;
  const W = width ?? 600;
  const plotW = Math.max(1, W - gutterL - (spark ? 0 : 4));
  const H = plotH + gutterB;

  const bar = variant === "bar";
  const slot = plotW / Math.max(1, n);
  const xAt = (i: number) => gutterL + (bar ? slot * (i + 0.5) : n <= 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const yAt = (v: number) => padTop + (plotH - padTop - (spark ? 3 : 1)) * (1 - (v - scale.lo) / (scale.hi - scale.lo || 1));

  const segments = (vals: (number | null)[]) => {
    const runs: [number, number][][] = [];
    let cur: [number, number][] = [];
    vals.forEach((v, i) => {
      if (finite(v)) cur.push([xAt(i), yAt(v)]);
      else if (cur.length) {
        runs.push(cur);
        cur = [];
      }
    });
    if (cur.length) runs.push(cur);
    return runs;
  };

  // Show at most one x label per ~64px
  const xEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / 64))));

  const indexAtX = (clientX: number) => {
    const el = wrapRef.current;
    if (!el || n === 0) return null;
    const rect = el.getBoundingClientRect();
    const ratio = rect.width ? W / rect.width : 1;
    const x = (clientX - rect.left) * ratio - gutterL;
    const i = bar ? Math.floor(x / slot) : Math.round((x / plotW) * (n - 1));
    return Math.max(0, Math.min(n - 1, i));
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (empty) return;
    const i = indexAtX(e.clientX);
    if (i !== hover) pick(i);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (empty) return;
    const from = active ?? (e.key === "ArrowLeft" || e.key === "End" ? n : -1);
    let next: number | null = null;
    if (e.key === "ArrowRight") next = Math.min(n - 1, from + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, from - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    else if (e.key === "Escape") {
      setKeyIndex(null);
      pick(null);
      return;
    } else return;
    e.preventDefault();
    setKeyIndex(next);
    pick(next);
  };

  const head = active !== null ? (tooltipLabels?.[active] ?? labels[active]) : null;
  const tipLeft = active !== null ? (xAt(active) / W) * 100 : 0;
  const announce =
    active !== null
      ? `${head}: ${series.map((s) => `${s.label} ${finite(s.values[active]) ? format(s.values[active] as number) : "no value"}`).join(", ")}`
      : "";

  // Areas fill down to zero, or to the bottom of the axis when zero is out of view
  const baseY = yAt(Math.min(Math.max(0, scale.lo), scale.hi));
  const barGroupW = slot * 0.7;
  const barW = barGroupW / Math.max(1, series.length);

  return (
    <>
      <style href="ar-trend-chart" precedence="default">
        {css}
      </style>
      <div
        ref={wrapRef}
        className={["ar-trend", className].filter(Boolean).join(" ")}
        data-variant={variant}
        role="group"
        aria-label={label}
        aria-describedby={`${uid}-table`}
        tabIndex={empty ? undefined : 0}
        onPointerMove={onMove}
        onPointerLeave={() => {
          if (hover !== null) pick(null);
        }}
        onKeyDown={onKey}
        onBlur={() => setKeyIndex(null)}
      >
        <svg
          className="ar-trend__svg"
          viewBox={`0 0 ${W} ${H}`}
          width="100%"
          height={H}
          preserveAspectRatio={width === null ? "none" : undefined}
          aria-hidden="true"
          focusable="false"
        >
          {showY &&
            scale.ticks.map((t) => (
              <g key={t}>
                <line className="ar-trend__grid" x1={gutterL} x2={gutterL + plotW} y1={yAt(t)} y2={yAt(t)} />
                <text className="ar-trend__ylabel" x={gutterL - 6} y={yAt(t)} dy="0.32em" textAnchor="end">
                  {yLabel(t)}
                </text>
              </g>
            ))}
          {!showY && !spark && <line className="ar-trend__grid" x1={gutterL} x2={gutterL + plotW} y1={yAt(scale.lo)} y2={yAt(scale.lo)} />}
          {showX &&
            labels.map((l, i) =>
              i % xEvery === 0 ? (
                <text key={`${l}-${i}`} className="ar-trend__xlabel" x={xAt(i)} y={plotH + 14} textAnchor={!bar && i === 0 ? "start" : !bar && i === n - 1 ? "end" : "middle"}>
                  {l}
                </text>
              ) : null,
            )}
          {!empty && active !== null && !bar && <line className="ar-trend__guide" x1={xAt(active)} x2={xAt(active)} y1={padTop} y2={plotH} />}
          {!empty && active !== null && bar && <rect className="ar-trend__band" x={xAt(active) - slot / 2} y={padTop} width={slot} height={plotH - padTop} />}
          {!empty &&
            bar &&
            series.map((s, si) =>
              s.values.map((v, i) => {
                if (!finite(v)) return null;
                const y0 = yAt(0);
                const y1 = yAt(v);
                return (
                  <rect
                    key={`${si}-${i}`}
                    className="ar-trend__bar"
                    data-previous={s.previous ? "" : undefined}
                    x={xAt(i) - barGroupW / 2 + si * barW + 1}
                    y={Math.min(y0, y1)}
                    width={Math.max(1, barW - 2)}
                    height={Math.max(1, Math.abs(y0 - y1))}
                    rx={2}
                    fill={colors[si]}
                  />
                );
              }),
            )}
          {!empty &&
            !bar &&
            series.map((s, si) =>
              segments(s.values).map((pts, k) => {
                const d = pts.map(([x, y], j) => `${j ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join("");
                const fill =
                  (variant === "area" || spark) && !s.previous && pts.length > 1
                    ? `${d}L${pts[pts.length - 1][0].toFixed(2)},${baseY.toFixed(2)}L${pts[0][0].toFixed(2)},${baseY.toFixed(2)}Z`
                    : null;
                return (
                  <g key={`${si}-${k}`}>
                    {fill && <path className="ar-trend__area" d={fill} fill={colors[si]} />}
                    <path
                      className="ar-trend__line"
                      d={pts.length === 1 ? `M${pts[0][0] - 1},${pts[0][1]}h2` : d}
                      stroke={colors[si]}
                      strokeDasharray={s.previous ? "4 3" : undefined}
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              }),
            )}
          {!empty &&
            !bar &&
            active !== null &&
            series.map((s, si) =>
              finite(s.values[active]) ? (
                <circle key={si} className="ar-trend__dot" cx={xAt(active)} cy={yAt(s.values[active] as number)} r={spark ? 2.5 : 3.5} fill={colors[si]} />
              ) : null,
            )}
        </svg>
        {empty && (
          <p className="ar-trend__empty" style={{ height: plotH }}>
            {emptyText}
          </p>
        )}
        {tooltip && !empty && active !== null && (
          <div className="ar-trend__tip" style={{ left: `${tipLeft}%` }} data-edge={tipLeft < 20 ? "start" : tipLeft > 80 ? "end" : undefined} aria-hidden="true">
            {!spark && <div className="ar-trend__tip-head">{head}</div>}
            {series.map((s, si) => (
              <div key={si} className="ar-trend__tip-row">
                {!spark && <span className="ar-trend__swatch" style={{ background: colors[si] }} />}
                {!spark && <span className="ar-trend__tip-label">{s.label}</span>}
                <span className="ar-trend__tip-value">{finite(s.values[active]) ? format(s.values[active] as number) : "–"}</span>
              </div>
            ))}
          </div>
        )}
        <span className="ar-trend__sr" aria-live="polite">
          {keyIndex !== null ? announce : ""}
        </span>
        <table id={`${uid}-table`} className="ar-trend__sr">
          {label && <caption>{label}</caption>}
          <thead>
            <tr>
              <th scope="col">Label</th>
              {series.map((s, si) => (
                <th key={si} scope="col">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((l, i) => (
              <tr key={`${l}-${i}`}>
                <th scope="row">{tooltipLabels?.[i] ?? l}</th>
                {series.map((s, si) => (
                  <td key={si}>{finite(s.values[i]) ? format(s.values[i] as number) : "–"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const css = `
.ar-trend {
  position: relative;
  min-width: 0;
  color: var(--aui-muted, #52606d);
  font-family: var(--aui-font, system-ui, sans-serif);
  touch-action: pan-y;
  outline: none;
}
.ar-trend:focus-visible { box-shadow: 0 0 0 2px var(--aui-focus, #3d5a99); border-radius: var(--aui-radius-sm, 3px); }
.ar-trend__svg { display: block; overflow: visible; }
.ar-trend__grid { stroke: var(--aui-border, #e2e6eb); stroke-width: 1; }
.ar-trend__ylabel, .ar-trend__xlabel { fill: var(--aui-muted, #52606d); font-size: 11px; font-variant-numeric: tabular-nums; }
.ar-trend__guide { stroke: var(--aui-border-strong, #c5ccd6); stroke-width: 1; }
.ar-trend__band { fill: var(--aui-subtle, #f4f6f8); }
.ar-trend__line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.ar-trend[data-variant="sparkline"] .ar-trend__line { stroke-width: 1.5; }
.ar-trend__area { opacity: 0.12; stroke: none; }
.ar-trend__bar[data-previous] { opacity: 0.35; }
.ar-trend__dot { stroke: var(--aui-surface, #fff); stroke-width: 2; }
.ar-trend__empty { position: absolute; inset: 0 0 auto 0; margin: 0; display: grid; place-items: center; font-size: 12px; }
.ar-trend__tip {
  position: absolute;
  top: 0;
  transform: translate(-50%, calc(-100% - 6px));
  pointer-events: none;
  z-index: 5;
  min-width: max-content;
  padding: 6px 8px;
  border-radius: var(--aui-radius, 4px);
  background: var(--aui-overlay, #fff);
  box-shadow: var(--aui-shadow-popover, 0 4px 16px rgba(0,0,0,.12));
  color: var(--aui-ink, #0f1419);
  font-size: 12px;
}
.ar-trend__tip[data-edge="start"] { transform: translate(-12px, calc(-100% - 6px)); }
.ar-trend__tip[data-edge="end"] { transform: translate(calc(-100% + 12px), calc(-100% - 6px)); }
.ar-trend[data-variant="sparkline"] .ar-trend__tip { padding: 2px 6px; }
.ar-trend__tip-head { color: var(--aui-muted, #52606d); margin-bottom: 4px; }
.ar-trend__tip-row { display: flex; align-items: center; gap: 6px; }
.ar-trend__tip-label { flex: 1; }
.ar-trend__tip-value { font-variant-numeric: tabular-nums; font-weight: 600; }
.ar-trend__swatch { width: 8px; height: 8px; border-radius: 2px; flex: none; }
.ar-trend__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`;
