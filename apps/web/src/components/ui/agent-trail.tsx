"use client";

/*
 * AgentTrail: the steps of an agent's run as a vertical trail, each with its state, its timing
 * and the sub-steps it took, plus the approval a waiting step asks for. Written for Agentrail;
 * Apache-2.0 like the rest of the repo.
 *
 * Only the running step shows its sub-steps by default; any step with sub-steps can be opened.
 * Long sub-step lists are clipped: a running step keeps its latest entries (with "+N earlier"
 * above), others keep their first entries (with "+N more" below). A waiting step offers
 * "Needs you", which reveals what it asks and, when handlers are given, Approve and Decline.
 */

import { useEffect, useId, useState, type ReactNode } from "react";

export type TrailStepState = "done" | "running" | "pending" | "waiting" | "failed" | "declined";

export type TrailSubstepState = "done" | "running" | "pending";

export type TrailSubstep = {
  id?: string;
  title: string;
  /** Defaults to done */
  state?: TrailSubstepState;
  /** A short fact on the right, e.g. a file, "+18 −3" or a time */
  detail?: string;
};

export type TrailStep = {
  id: string;
  title: string;
  state: TrailStepState;
  /** Time taken: ms as a number, or ready-made text */
  duration?: number | string;
  /** What a running step does right now, e.g. "Testing" */
  status?: string;
  /** When a running step started (epoch ms); shows a live timer */
  startedAt?: number;
  /** The step needs a person's approval before it runs */
  gate?: boolean;
  /** Work inside the step */
  substeps?: TrailSubstep[];
  /** The tool or system the step works in, with its logo */
  tool?: { logo: ReactNode; name: string };
  /** What a waiting step asks a person to approve */
  ask?: string;
};

export type AgentTrailLabels = {
  title: string;
  running: string;
  approval: string;
  waiting: string;
  failed: string;
  /** A step a person declined */
  declined: string;
  done: string;
  pending: string;
  /** Shown when there are no steps */
  empty: string;
  /** Stand-in for a missing title */
  untitled: string;
  /** "+N earlier" above and "+N more" below a clipped sub-step list */
  earlier: string;
  more: string;
  fewer: string;
  approve: string;
  decline: string;
};

export type AgentTrailProps = {
  steps: TrailStep[];
  /** The task, shown in the header; no header without it */
  title?: string;
  /** Who works on it, on the right of the header */
  agent?: { name: string; logo?: ReactNode };
  /** Steps whose sub-steps are shown (controlled); by default only the running one */
  expanded?: string[];
  onExpandedChange?: (ids: string[]) => void;
  /** Approve and Decline show under "Needs you" when either handler is set */
  onApprove?: (step: TrailStep) => void;
  onDecline?: (step: TrailStep) => void;
  labels?: Partial<AgentTrailLabels>;
  className?: string;
};

const DEFAULTS: AgentTrailLabels = {
  title: "Steps",
  running: "Running",
  approval: "Approval",
  waiting: "Needs you",
  failed: "Failed",
  declined: "Declined",
  done: "Done",
  pending: "Pending",
  empty: "No steps yet",
  untitled: "Untitled step",
  earlier: "earlier",
  more: "more",
  fewer: "Show fewer",
  approve: "Approve",
  decline: "Decline",
};

const CLIP = 6;

/** "850ms", "12s", "1m 4s", "2h 5m"; text passes through; undefined gives "". */
export function formatDuration(d: number | string | undefined) {
  if (d === undefined) return "";
  if (typeof d === "string") return d;
  if (!Number.isFinite(d) || d < 0) return "";
  if (d < 1000) return `${Math.round(d)}ms`;
  const s = Math.floor(d / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

function StateMark({ state, gate }: { state: TrailStepState; gate?: boolean }) {
  return (
    <span className="ar-trail__mark" data-state={state} data-gate={gate ? "" : undefined} aria-hidden="true">
      {state === "done" && (
        <svg viewBox="0 0 16 16" width="10" height="10" focusable="false">
          <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {state === "failed" && (
        <svg viewBox="0 0 16 16" width="10" height="10" focusable="false">
          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}
      {state === "declined" && (
        <svg viewBox="0 0 16 16" width="10" height="10" focusable="false">
          <path d="M4 8h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}
      {state === "waiting" && <span className="ar-trail__bang">!</span>}
    </span>
  );
}

function LiveTimer({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  return <span className="ar-trail__timer">{formatDuration(Math.max(0, now - since))}</span>;
}

export function AgentTrail({ steps, title, agent, expanded: expandedProp, onExpandedChange, onApprove, onDecline, labels: labelsProp, className }: AgentTrailProps) {
  const L = { ...DEFAULTS, ...labelsProp };
  const uid = useId();
  const [ownExpanded, setOwnExpanded] = useState<string[] | null>(null);
  const expanded = expandedProp ?? ownExpanded ?? steps.filter((s) => s.state === "running").map((s) => s.id);
  const [full, setFull] = useState<string[]>([]);
  const [asking, setAsking] = useState<string | null>(null);

  const toggle = (id: string) => {
    const next = expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id];
    if (expandedProp === undefined) setOwnExpanded(next);
    onExpandedChange?.(next);
  };

  const doneCount = steps.filter((s) => s.state === "done").length;
  const stateLabel = (s: TrailStep) =>
    s.state === "running"
      ? L.running
      : s.state === "waiting"
        ? L.waiting
        : s.state === "failed"
          ? L.failed
          : s.state === "declined"
            ? L.declined
            : s.state === "done"
              ? L.done
              : s.gate
                ? L.approval
                : L.pending;

  return (
    <>
      <style href="ar-agent-trail" precedence="default">
        {css}
      </style>
      <section className={["ar-trail", className].filter(Boolean).join(" ")} aria-label={title ?? L.title}>
        {title !== undefined && (
          <header className="ar-trail__head">
            <h3 className="ar-trail__title">{title}</h3>
            <span className="ar-trail__progress">
              {doneCount}/{steps.length}
            </span>
            {agent && (
              <span className="ar-trail__agent">
                {agent.logo != null && (
                  <span className="ar-trail__logo" aria-hidden="true">
                    {agent.logo}
                  </span>
                )}
                {agent.name}
              </span>
            )}
          </header>
        )}
        {steps.length === 0 ? (
          <p className="ar-trail__empty">{L.empty}</p>
        ) : (
          <ol className="ar-trail__steps">
            {steps.map((s) => {
              const subs = s.substeps ?? [];
              const open = subs.length > 0 && expanded.includes(s.id);
              const showAll = full.includes(s.id);
              const hidden = showAll ? 0 : Math.max(0, subs.length - CLIP);
              const fromEnd = s.state === "running";
              const visible = hidden === 0 ? subs : fromEnd ? subs.slice(subs.length - CLIP) : subs.slice(0, CLIP);
              const subsId = `${uid}-${s.id}-subs`;
              const askId = `${uid}-${s.id}-ask`;
              const name = s.title || L.untitled;
              const waitingGate = s.gate && s.state === "pending";
              return (
                <li key={s.id} className="ar-trail__step" data-state={s.state} aria-current={s.state === "running" ? "step" : undefined}>
                  <StateMark state={s.state} gate={s.gate} />
                  <div className="ar-trail__body">
                    <div className="ar-trail__line">
                      {subs.length > 0 ? (
                        <button type="button" className="ar-trail__toggle" aria-expanded={open} aria-controls={subsId} onClick={() => toggle(s.id)}>
                          <svg className="ar-trail__chev" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
                            <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                          {s.tool && (
                            <span className="ar-trail__logo" title={s.tool.name} aria-hidden="true">
                              {s.tool.logo}
                            </span>
                          )}
                          <span className="ar-trail__name">{name}</span>
                        </button>
                      ) : (
                        <span className="ar-trail__plain">
                          {s.tool && (
                            <span className="ar-trail__logo" title={s.tool.name} aria-hidden="true">
                              {s.tool.logo}
                            </span>
                          )}
                          <span className="ar-trail__name">{name}</span>
                        </span>
                      )}
                      <span className="ar-trail__sr">, {stateLabel(s)}</span>
                      <span className="ar-trail__aside">
                        {waitingGate && <span className="ar-trail__chip">{L.approval}</span>}
                        {s.state === "running" && (
                          <>
                            {s.status && <span className="ar-trail__status">{s.status}</span>}
                            {s.startedAt !== undefined && <LiveTimer since={s.startedAt} />}
                          </>
                        )}
                        {s.state === "failed" && <span className="ar-trail__chip" data-tone="bad">{L.failed}</span>}
                        {s.state === "declined" && <span className="ar-trail__chip">{L.declined}</span>}
                        {s.state === "waiting" && (
                          <button
                            type="button"
                            className="ar-trail__needs"
                            aria-expanded={asking === s.id}
                            aria-controls={askId}
                            onClick={() => setAsking(asking === s.id ? null : s.id)}
                          >
                            {L.waiting}
                          </button>
                        )}
                        {s.duration !== undefined && s.state !== "running" && <span className="ar-trail__dur">{formatDuration(s.duration)}</span>}
                      </span>
                    </div>
                    {s.state === "waiting" && asking === s.id && (
                      <div id={askId} className="ar-trail__ask" role="group" aria-label={L.waiting}>
                        {s.ask && <p>{s.ask}</p>}
                        {(onApprove || onDecline) && (
                          <div className="ar-trail__ask-actions">
                            {onApprove && (
                              <button
                                type="button"
                                className="ar-trail__btn"
                                data-primary=""
                                onClick={() => {
                                  setAsking(null);
                                  onApprove(s);
                                }}
                              >
                                {L.approve}
                              </button>
                            )}
                            {onDecline && (
                              <button
                                type="button"
                                className="ar-trail__btn"
                                onClick={() => {
                                  setAsking(null);
                                  onDecline(s);
                                }}
                              >
                                {L.decline}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {subs.length > 0 && (
                      <div id={subsId} hidden={!open}>
                        {open && (
                          <>
                            {hidden > 0 && fromEnd && (
                              <button type="button" className="ar-trail__clip" onClick={() => setFull([...full, s.id])}>
                                +{hidden} {L.earlier}
                              </button>
                            )}
                            <ul className="ar-trail__subs">
                              {visible.map((sub, i) => (
                                <li key={sub.id ?? `${i}-${sub.title}`} className="ar-trail__sub" data-state={sub.state ?? "done"}>
                                  <span className="ar-trail__subdot" aria-hidden="true" />
                                  <span className="ar-trail__subname">{sub.title || L.untitled}</span>
                                  {sub.detail && <span className="ar-trail__subdetail">{sub.detail}</span>}
                                </li>
                              ))}
                            </ul>
                            {hidden > 0 && !fromEnd && (
                              <button type="button" className="ar-trail__clip" onClick={() => setFull([...full, s.id])}>
                                +{hidden} {L.more}
                              </button>
                            )}
                            {showAll && subs.length > CLIP && (
                              <button type="button" className="ar-trail__clip" onClick={() => setFull(full.filter((x) => x !== s.id))}>
                                {L.fewer}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </>
  );
}

const css = `
.ar-trail { min-width: 0; color: var(--aui-ink, #0f1419); font-family: var(--aui-font, system-ui, sans-serif); font-size: 13px; }
.ar-trail__head { display: flex; align-items: center; gap: 10px; padding-bottom: 10px; margin-bottom: 6px; border-bottom: 1px solid var(--aui-border, #e2e6eb); }
.ar-trail__title { margin: 0; font-size: 14px; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-trail__progress { color: var(--aui-muted, #52606d); font-variant-numeric: tabular-nums; }
.ar-trail__agent { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; color: var(--aui-muted, #52606d); white-space: nowrap; }
.ar-trail__logo { display: inline-flex; width: 16px; height: 16px; flex: none; }
.ar-trail__logo > svg, .ar-trail__logo > img { width: 16px; height: 16px; }
.ar-trail__empty { margin: 0; color: var(--aui-muted, #52606d); padding: 8px 0; }
.ar-trail__steps { list-style: none; margin: 0; padding: 0; }
.ar-trail__step { position: relative; display: flex; gap: 10px; padding: 4px 0 8px; }
.ar-trail__step:not(:last-child)::before { content: ""; position: absolute; left: 8px; top: 24px; bottom: -4px; width: 2px; background: var(--aui-border, #e2e6eb); }
.ar-trail__step[data-state="done"]:not(:last-child)::before { background: var(--aui-green, #3f9d6e); opacity: 0.5; }
.ar-trail__mark { position: relative; z-index: 1; flex: none; display: inline-grid; place-items: center; width: 18px; height: 18px; margin-top: 1px; border-radius: 50%; border: 2px solid var(--aui-border-strong, #c5ccd6); background: var(--aui-surface, #fff); color: #fff; box-sizing: border-box; }
.ar-trail__mark[data-gate][data-state="pending"] { border-style: dashed; border-color: var(--aui-amber, #feb800); }
.ar-trail__mark[data-state="done"] { border-color: var(--aui-green, #3f9d6e); background: var(--aui-green, #3f9d6e); }
.ar-trail__mark[data-state="failed"] { border-color: var(--aui-red, #eb5757); background: var(--aui-red, #eb5757); }
.ar-trail__mark[data-state="declined"] { border-color: var(--aui-placeholder, #7b8794); background: var(--aui-placeholder, #7b8794); }
.ar-trail__mark[data-state="waiting"] { border-color: var(--aui-amber, #feb800); background: var(--aui-amber, #feb800); color: #1a1400; }
.ar-trail__mark[data-state="running"] { border-color: var(--aui-info, #3d5a99); border-right-color: transparent; animation: ar-trail-spin 0.9s linear infinite; }
.ar-trail__bang { font-size: 11px; font-weight: 700; line-height: 1; }
.ar-trail__body { flex: 1; min-width: 0; }
.ar-trail__line { display: flex; align-items: center; gap: 8px; min-height: 20px; }
.ar-trail__toggle, .ar-trail__plain { flex: 1; min-width: 0; display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; }
.ar-trail__toggle { cursor: pointer; border-radius: var(--aui-radius-sm, 3px); }
.ar-trail__toggle:focus-visible, .ar-trail__needs:focus-visible, .ar-trail__clip:focus-visible, .ar-trail__btn:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-trail__chev { flex: none; color: var(--aui-muted, #52606d); transition: transform 150ms ease; }
.ar-trail__toggle[aria-expanded="true"] .ar-trail__chev { transform: rotate(90deg); }
.ar-trail__plain { padding-left: 18px; }
.ar-trail__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.ar-trail__step[data-state="pending"] .ar-trail__name { color: var(--aui-muted, #52606d); }
.ar-trail__step[data-state="declined"] .ar-trail__name { color: var(--aui-muted, #52606d); text-decoration: line-through; }
.ar-trail__aside { flex: none; display: inline-flex; align-items: center; gap: 8px; color: var(--aui-muted, #52606d); font-size: 12px; font-variant-numeric: tabular-nums; }
.ar-trail__status { color: var(--aui-info, #3d5a99); }
.ar-trail__chip { padding: 0 6px; border-radius: 999px; line-height: 18px; font-size: 11px; background: var(--aui-subtle, #f4f6f8); }
.ar-trail__chip[data-tone="bad"] { background: var(--aui-danger-soft, #fdecec); color: var(--aui-danger, #c23838); }
.ar-trail__needs { height: 22px; padding: 0 8px; border: 0; border-radius: 999px; background: var(--aui-warning-soft, #fff5d6); color: var(--aui-warning, #875e00); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
.ar-trail__ask { margin: 6px 0 2px 18px; padding: 8px 10px; border-radius: var(--aui-radius, 4px); background: var(--aui-warning-soft, #fff5d6); }
.ar-trail__ask p { margin: 0; }
.ar-trail__ask-actions { display: flex; gap: 6px; margin-top: 8px; }
.ar-trail__btn { height: 26px; padding: 0 10px; border: 1px solid var(--aui-border, #e2e6eb); border-radius: var(--aui-radius, 4px); background: var(--aui-surface, #fff); color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
.ar-trail__btn[data-primary] { border-color: transparent; background: var(--aui-primary, #101a38); color: var(--aui-on-primary, #fff); }
.ar-trail__subs { list-style: none; margin: 4px 0 0 18px; padding: 0 0 0 10px; border-left: 1px dashed var(--aui-border-strong, #c5ccd6); }
.ar-trail__sub { display: flex; align-items: center; gap: 8px; padding: 2px 0; font-size: 12px; }
.ar-trail__subdot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--aui-green, #3f9d6e); }
.ar-trail__sub[data-state="running"] .ar-trail__subdot { background: var(--aui-info, #3d5a99); animation: ar-trail-pulse 1.4s ease-in-out infinite; }
.ar-trail__sub[data-state="pending"] .ar-trail__subdot { background: var(--aui-border-strong, #c5ccd6); }
.ar-trail__subname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-trail__sub[data-state="pending"] .ar-trail__subname { color: var(--aui-muted, #52606d); }
.ar-trail__subdetail { flex: none; color: var(--aui-muted, #52606d); font-family: var(--aui-font-mono, ui-monospace, monospace); font-size: 11px; }
.ar-trail__clip { margin: 2px 0 0 28px; padding: 0 4px; border: 0; background: transparent; color: var(--aui-muted, #52606d); font: inherit; font-size: 12px; cursor: pointer; border-radius: var(--aui-radius-sm, 3px); }
.ar-trail__clip:hover { color: var(--aui-ink, #0f1419); }
.ar-trail__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@keyframes ar-trail-spin { to { transform: rotate(360deg); } }
@keyframes ar-trail-pulse { 50% { opacity: 0.4; } }
@media (prefers-reduced-motion: reduce) {
  .ar-trail__mark[data-state="running"] { animation: none; border-right-color: var(--aui-info, #3d5a99); }
  .ar-trail__sub[data-state="running"] .ar-trail__subdot { animation: none; }
  .ar-trail__chev { transition: none; }
}
`;
