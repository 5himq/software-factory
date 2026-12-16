"use client";

/*
 * AgentLedger: the list of changes an agent made in other systems, newest first, each with what
 * changed and, when it can be taken back, an Undo. Written for Agentrail; Apache-2.0 like the
 * rest of the repo.
 *
 * Undo is dependency-aware: undoing a change also undoes every reversible change that builds on
 * it (through `dependsOn`, transitively). Pointing at an Undo (hover or focus) or passing
 * `pointAt` highlights that whole set before anything happens.
 */

import { useEffect, useId, useMemo, useState, type ReactNode } from "react";

export type LedgerEntry = {
  id: string;
  /** The action in a few words, e.g. "Changed price" */
  action: string;
  /** What it acted on, e.g. "Pro plan" */
  target?: string;
  /** The system it happened in, e.g. "Stripe" */
  system: string;
  /** The system's logo */
  icon?: ReactNode;
  /** When (epoch ms) */
  at: number;
  /** Before and after values, e.g. ["$29", "$34"] */
  change?: [before: string, after: string];
  /** One line of detail, when there is no before/after */
  detail?: string;
  /** false for changes that cannot be taken back (default true) */
  reversible?: boolean;
  /** Ids of earlier changes this one builds on */
  dependsOn?: string[];
};

export type AgentLedgerProps = {
  entries: LedgerEntry[];
  /** Who made the changes, e.g. "Launch agent" */
  agent?: string;
  /** Clock for relative times; defaults to the real one */
  now?: number;
  /** Controlled list of undone ids */
  undone?: string[];
  defaultUndone?: string[];
  /** Called with the change and its reversible dependents */
  onUndo?: (ids: string[]) => void;
  /** Called with the same set when it is put back */
  onRedo?: (ids: string[]) => void;
  /** Highlights a change and what builds on it, as if its Undo were pointed at */
  pointAt?: string | null;
  title?: string;
  className?: string;
};

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(Date.now() - ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** The entry itself plus every reversible entry that depends on it, directly or not. */
function cascade(id: string, entries: LedgerEntry[]): string[] {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of entries) {
      if (out.has(e.id) || e.reversible === false) continue;
      if (e.dependsOn?.some((d) => out.has(d))) {
        out.add(e.id);
        grew = true;
      }
    }
  }
  return entries.filter((e) => out.has(e.id)).map((e) => e.id);
}

export function AgentLedger({
  entries,
  agent,
  now: nowProp,
  undone: undoneProp,
  defaultUndone = [],
  onUndo,
  onRedo,
  pointAt = null,
  title = "Ledger",
  className,
}: AgentLedgerProps) {
  const uid = useId();
  const [ownUndone, setOwnUndone] = useState<string[]>(defaultUndone);
  const undone = undoneProp ?? ownUndone;
  const [pointer, setPointer] = useState<string | null>(null);

  const [clock, setClock] = useState(() => nowProp ?? Date.now());
  useEffect(() => {
    if (nowProp !== undefined) return;
    setClock(Date.now());
    const t = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [nowProp]);
  const now = nowProp ?? clock;

  const sorted = useMemo(() => [...entries].sort((a, b) => b.at - a.at), [entries]);
  const focus = pointer ?? pointAt;
  const lit = useMemo(() => new Set(focus ? cascade(focus, entries) : []), [focus, entries]);
  const undoneSet = new Set(undone);

  const toggle = (entry: LedgerEntry) => {
    const ids = cascade(entry.id, entries);
    if (undoneSet.has(entry.id)) {
      const back = ids.filter((id) => undoneSet.has(id));
      if (undoneProp === undefined) setOwnUndone(undone.filter((id) => !back.includes(id)));
      onRedo?.(back);
    } else {
      const away = ids.filter((id) => !undoneSet.has(id));
      if (undoneProp === undefined) setOwnUndone([...undone, ...away]);
      onUndo?.(away);
    }
  };

  const undoneCount = sorted.filter((e) => undoneSet.has(e.id)).length;

  return (
    <>
      <style href="ar-agent-ledger" precedence="default">
        {css}
      </style>
      <section className={["ar-ledger", className].filter(Boolean).join(" ")} aria-labelledby={`${uid}-t`}>
        <header className="ar-ledger__head">
          <h3 id={`${uid}-t`} className="ar-ledger__title">
            {title}
          </h3>
          <span className="ar-ledger__meta">
            {agent && <span>{agent}</span>}
            <span>
              {sorted.length} {sorted.length === 1 ? "change" : "changes"}
              {undoneCount > 0 ? ` · ${undoneCount} undone` : ""}
            </span>
          </span>
        </header>
        {sorted.length === 0 ? (
          <p className="ar-ledger__empty">No changes yet</p>
        ) : (
          <ol className="ar-ledger__list">
            {sorted.map((e) => {
              const isUndone = undoneSet.has(e.id);
              const reversible = e.reversible !== false;
              const name = [e.action, e.target].filter(Boolean).join(" ");
              const deps = e.dependsOn?.filter((d) => entries.some((x) => x.id === d)) ?? [];
              return (
                <li key={e.id} className="ar-ledger__row" data-undone={isUndone ? "" : undefined} data-lit={lit.has(e.id) ? "" : undefined}>
                  <span className="ar-ledger__icon" aria-hidden="true">
                    {e.icon ?? <span className="ar-ledger__initial">{e.system.slice(0, 1).toUpperCase()}</span>}
                  </span>
                  <div className="ar-ledger__body">
                    <p className="ar-ledger__what">
                      <span className="ar-ledger__action">{e.action}</span>
                      {e.target && <span className="ar-ledger__target"> {e.target}</span>}
                      {isUndone && <span className="ar-ledger__tag">Undone</span>}
                    </p>
                    {e.change ? (
                      <p className="ar-ledger__change">
                        <del>{e.change[0]}</del>
                        <span aria-hidden="true"> → </span>
                        <span className="ar-ledger__sr"> changed to </span>
                        <ins>{e.change[1]}</ins>
                      </p>
                    ) : e.detail ? (
                      <p className="ar-ledger__detail">{e.detail}</p>
                    ) : null}
                    <p className="ar-ledger__when">
                      <time dateTime={new Date(e.at).toISOString()}>{ago(now - e.at)}</time>
                      <span> · {e.system}</span>
                      {deps.length > 0 && <span> · builds on {deps.length === 1 ? "1 change" : `${deps.length} changes`}</span>}
                      {!reversible && <span> · can't be undone</span>}
                    </p>
                  </div>
                  {reversible && (
                    <button
                      type="button"
                      className="ar-ledger__undo"
                      aria-label={`${isUndone ? "Redo" : "Undo"}: ${name}`}
                      onClick={() => toggle(e)}
                      onPointerEnter={() => setPointer(e.id)}
                      onPointerLeave={() => setPointer(null)}
                      onFocus={() => setPointer(e.id)}
                      onBlur={() => setPointer(null)}
                    >
                      {isUndone ? "Redo" : "Undo"}
                    </button>
                  )}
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
.ar-ledger {
  border-radius: var(--aui-radius-lg, 6px);
  background: var(--aui-surface, #fff);
  box-shadow: var(--aui-shadow-card, 0 0 0 1px #e2e6eb);
  color: var(--aui-ink, #0f1419);
  font-family: var(--aui-font, system-ui, sans-serif);
  font-size: 13px;
  min-width: 0;
}
.ar-ledger__head { display: flex; align-items: baseline; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--aui-border, #e2e6eb); }
.ar-ledger__title { margin: 0; font-size: 14px; font-weight: 600; }
.ar-ledger__meta { margin-left: auto; display: flex; gap: 10px; color: var(--aui-muted, #52606d); font-size: 12px; }
.ar-ledger__empty { margin: 0; padding: 20px 16px; color: var(--aui-muted, #52606d); }
.ar-ledger__list { list-style: none; margin: 0; padding: 4px 0; }
.ar-ledger__row { display: flex; align-items: flex-start; gap: 10px; padding: 8px 16px; transition: background-color 120ms ease; }
.ar-ledger__row + .ar-ledger__row { border-top: 1px solid var(--aui-border, #e2e6eb); }
.ar-ledger__row[data-lit] { background: var(--aui-warning-soft, #fff5d6); }
.ar-ledger__row[data-undone] .ar-ledger__what, .ar-ledger__row[data-undone] .ar-ledger__change, .ar-ledger__row[data-undone] .ar-ledger__detail { color: var(--aui-muted, #52606d); text-decoration: line-through; }
.ar-ledger__icon { flex: none; display: inline-grid; place-items: center; width: 24px; height: 24px; border-radius: var(--aui-radius, 4px); background: var(--aui-subtle, #f4f6f8); overflow: hidden; }
.ar-ledger__icon > svg, .ar-ledger__icon > img { width: 16px; height: 16px; }
.ar-ledger__initial { font-size: 11px; font-weight: 600; color: var(--aui-muted, #52606d); }
.ar-ledger__body { flex: 1; min-width: 0; }
.ar-ledger__body p { margin: 0; }
.ar-ledger__action { font-weight: 600; }
.ar-ledger__target { overflow-wrap: anywhere; }
.ar-ledger__tag { margin-left: 6px; padding: 0 6px; border-radius: 999px; background: var(--aui-subtle, #f4f6f8); color: var(--aui-muted, #52606d); font-size: 11px; text-decoration: none; display: inline-block; }
.ar-ledger__change { font-family: var(--aui-font-mono, ui-monospace, monospace); font-size: 12px; margin-top: 2px; }
.ar-ledger__change del { color: var(--aui-danger, #c23838); }
.ar-ledger__change ins { color: var(--aui-success, #277350); text-decoration: none; }
.ar-ledger__detail { color: var(--aui-muted, #52606d); margin-top: 2px; overflow-wrap: anywhere; }
.ar-ledger__when { color: var(--aui-muted, #52606d); font-size: 12px; margin-top: 2px; }
.ar-ledger__undo {
  flex: none;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--aui-border, #e2e6eb);
  border-radius: var(--aui-radius, 4px);
  background: var(--aui-surface, #fff);
  color: var(--aui-ink, #0f1419);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ar-ledger__undo:hover { border-color: var(--aui-border-strong, #c5ccd6); }
.ar-ledger__undo:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-ledger__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`;
