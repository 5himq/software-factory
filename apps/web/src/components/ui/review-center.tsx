"use client";

/*
 * ReviewCenter: a queue of agent proposals waiting for a person, with one open at a time to
 * read, approve, reject with a reason, edit-then-approve or skip. Written for Agentrail;
 * Apache-2.0 like the rest of the repo.
 *
 * The queue is sorted (high risk first, then oldest, by default) and can be narrowed to high-risk
 * or unsure items. Decided items leave the queue at once and the last decision can be taken back.
 * Spans the agent is unsure about are marked inside the proposal; their notes show on hover or
 * focus, or through the handle's peek(). Everything is reachable from the keyboard while focus is
 * inside the component and not in a text field:
 *
 *   A approve · R reject (then 1–9 picks a reason) · E edit (⌘/Ctrl+Enter saves, Esc cancels)
 *   S skip · J/↓ next · K/↑ previous · Z or ⌘/Ctrl+Z undo
 */

import { useEffect, useId, useImperativeHandle, useMemo, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";

export type ReviewRisk = "high" | "medium" | "low";

/** A span the agent is unsure about; its note shows on hover or focus */
export type ReviewFlag = { text: string; note: string; source?: string };

/** Plain text, or text with flagged spans in it */
export type ReviewText = string | (string | ReviewFlag)[];

export type ReviewField = { label: string; value: ReviewText };

/** One file of a code change; `diff` is unified ("+", "-", " " lines and "@@ -a,b +c,d @@" hunks) */
export type ReviewFile = {
  path: string;
  added?: number;
  removed?: number;
  diff?: ReviewText;
  /** Line number of the diff's first line (default 1) */
  start?: number;
};

/** One step of a plan */
export type ReviewStep = {
  title: ReviewText;
  tool?: string;
  icon?: ReactNode;
  detail?: ReviewText;
};

export type ReviewSource = { label: string; icon?: ReactNode; href?: string };

export type ReviewItem = {
  id: string;
  /** What it is, e.g. "Refund order #4821" */
  title: string;
  /** Who proposes it, e.g. "Support agent" */
  agent: string;
  /** Model behind the agent */
  model?: string;
  /** Small mark; defaults to the agent's initial */
  icon?: ReactNode;
  /** Kind of task, e.g. "Refund" or "Code change" */
  type: string;
  risk: ReviewRisk;
  /** The agent's confidence, 0–1 */
  confidence: number;
  /** When it started waiting (epoch ms or a Date) */
  createdAt: number | Date;
  /** The agent's short reasoning */
  reasoning?: string;
  /** Key facts, e.g. amount, recipient, branch */
  fields?: ReviewField[];
  /** The proposed text: a reply, a clause, a diff */
  body?: ReviewText;
  /** Label above the body */
  bodyLabel?: string;
  /** "code" shows the body as a diff */
  format?: "text" | "code";
  /** Files of a code change */
  files?: ReviewFile[];
  /** Ordered steps of a plan */
  steps?: ReviewStep[];
  /** What the agent looked at */
  sources?: ReviewSource[];
};

export type ReviewResult = {
  decision: "approved" | "rejected";
  /** One of `reasons`, for a rejection */
  reason?: string;
  /** The edited body, when it changed */
  text?: string;
  /** Edited field values by label, when they changed */
  fields?: Record<string, string>;
};

export type ReviewFilter = "all" | "high" | "unsure";

/** Drive the component from outside, e.g. custom shortcuts or a demo */
export type ReviewCenterHandle = {
  approve: () => void;
  /** Opens the reasons, or rejects at once when given a reason */
  reject: (reason?: string) => void;
  edit: () => void;
  /** Replaces the body draft, or a field's draft by label, while editing */
  setDraft: (text: string, field?: string) => void;
  /** Approves with the edits */
  save: () => void;
  cancel: () => void;
  skip: () => void;
  next: () => void;
  previous: () => void;
  undo: () => void;
  /** Shows the note of the n-th flagged span of the open item; null hides it */
  peek: (index: number | null) => void;
  select: (id: string) => void;
};

export type ReviewCenterProps = {
  /** Everything waiting; decided items hide themselves */
  items: ReviewItem[];
  onDecide?: (item: ReviewItem, result: ReviewResult) => void;
  /** A decision was taken back */
  onUndo?: (item: ReviewItem, result: ReviewResult) => void;
  onSkip?: (item: ReviewItem) => void;
  /** Reviewed earlier (e.g. today); the header counts on from here */
  reviewed?: number;
  /** Header total; defaults to reviewed + waiting */
  total?: number;
  /** How long an item may wait, in ms: amber from 75%, red past it (default 30 min) */
  sla?: number;
  /** The clock (epoch ms); defaults to the real one */
  now?: number;
  /** Below this confidence an item is unsure (default 0.7) */
  lowConfidence?: number;
  /** Quick rejection reasons, picked with 1–9 */
  reasons?: string[];
  /** risk (default): high first, then oldest · oldest · given: as passed */
  order?: "risk" | "oldest" | "given";
  filter?: ReviewFilter;
  defaultFilter?: ReviewFilter;
  onFilterChange?: (filter: ReviewFilter) => void;
  title?: string;
  ref?: Ref<ReviewCenterHandle>;
  className?: string;
};

/* ----------------------------------------------------------------- helpers */

const RISK_RANK: Record<ReviewRisk, number> = { high: 0, medium: 1, low: 2 };
const RISK_LABEL: Record<ReviewRisk, string> = { high: "High risk", medium: "Medium risk", low: "Low risk" };
const FILTER_LABEL: Record<ReviewFilter, string> = { all: "All", high: "High risk", unsure: "Unsure" };

const epoch = (d: number | Date) => (typeof d === "number" ? d : d.getTime());

function waited(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

const plainText = (t: ReviewText | undefined): string => (t === undefined ? "" : typeof t === "string" ? t : t.map((s) => (typeof s === "string" ? s : s.text)).join(""));

/** Splits rich text into lines, keeping flags inside the line they sit on. */
function toLines(t: ReviewText): (string | ReviewFlag)[][] {
  const parts = typeof t === "string" ? [t] : t;
  const lines: (string | ReviewFlag)[][] = [[]];
  for (const part of parts) {
    if (typeof part !== "string") {
      lines[lines.length - 1].push(part);
      continue;
    }
    part.split("\n").forEach((chunk, i) => {
      if (i > 0) lines.push([]);
      if (chunk) lines[lines.length - 1].push(chunk);
    });
  }
  return lines;
}

const isTyping = (el: EventTarget | null) => el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);

/* ----------------------------------------------------------------- render */

type FlagCounter = { n: number };

function Flag({ flag, index, peek, uid }: { flag: ReviewFlag; index: number; peek: number | null; uid: string }) {
  const noteId = `${uid}-note-${index}`;
  return (
    <span className="ar-rvc__flagwrap" data-open={peek === index ? "" : undefined}>
      <mark className="ar-rvc__flag" tabIndex={0} aria-describedby={noteId}>
        {flag.text}
      </mark>
      <span id={noteId} role="tooltip" className="ar-rvc__note">
        {flag.note}
        {flag.source && <span className="ar-rvc__note-src"> · {flag.source}</span>}
      </span>
    </span>
  );
}

function Rich({ text, counter, peek, uid }: { text: ReviewText; counter: FlagCounter; peek: number | null; uid: string }) {
  if (typeof text === "string") return <>{text}</>;
  return (
    <>
      {text.map((part, i) => (typeof part === "string" ? <span key={i}>{part}</span> : <Flag key={i} flag={part} index={counter.n++} peek={peek} uid={uid} />))}
    </>
  );
}

function Diff({ text, start = 1, counter, peek, uid }: { text: ReviewText; start?: number; counter: FlagCounter; peek: number | null; uid: string }) {
  let oldNo = start;
  let newNo = start;
  return (
    <div className="ar-rvc__diff" role="table" aria-label="Diff">
      {toLines(text).map((line, i) => {
        const first = typeof line[0] === "string" ? line[0] : "";
        let kind: "add" | "del" | "ctx" | "hunk" = "ctx";
        let no: number | null = null;
        const content = [...line];
        if (first.startsWith("@@")) {
          kind = "hunk";
          const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(first);
          if (m) {
            oldNo = Number(m[1]);
            newNo = Number(m[2]);
          }
        } else {
          const sign = first[0];
          if (sign === "+" || sign === "-" || sign === " ") content[0] = first.slice(1);
          if (sign === "+") {
            kind = "add";
            no = newNo++;
          } else if (sign === "-") {
            kind = "del";
            no = oldNo++;
          } else {
            no = newNo++;
            oldNo++;
          }
        }
        return (
          <div key={i} className="ar-rvc__dline" data-kind={kind} role="row">
            <span className="ar-rvc__dno" role="cell" aria-hidden="true">
              {no ?? ""}
            </span>
            <span className="ar-rvc__dsign" role="cell" aria-label={kind === "add" ? "added" : kind === "del" ? "removed" : undefined}>
              {kind === "add" ? "+" : kind === "del" ? "−" : ""}
            </span>
            <span className="ar-rvc__dtext" role="cell">
              <Rich text={content.filter((c) => c !== "")} counter={counter} peek={peek} uid={uid} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* --------------------------------------------------------------- component */

type Mode = "view" | "edit" | "reject";
type Decision = { item: ReviewItem; result: ReviewResult };

export function ReviewCenter({
  items,
  onDecide,
  onUndo,
  onSkip,
  reviewed = 0,
  total,
  sla = 30 * 60_000,
  now: nowProp,
  lowConfidence = 0.7,
  reasons = [],
  order = "risk",
  filter: filterProp,
  defaultFilter = "all",
  onFilterChange,
  title = "Review",
  ref,
  className,
}: ReviewCenterProps) {
  const uid = useId();
  const [ownFilter, setOwnFilter] = useState<ReviewFilter>(defaultFilter);
  const filter = filterProp ?? ownFilter;
  const [history, setHistory] = useState<Decision[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("view");
  const [bodyDraft, setBodyDraft] = useState("");
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, string>>({});
  const [peek, setPeek] = useState<number | null>(null);
  const [notice, setNotice] = useState<Decision | null>(null);

  const [clock, setClock] = useState(() => nowProp ?? Date.now());
  useEffect(() => {
    if (nowProp !== undefined) return;
    setClock(Date.now());
    const t = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [nowProp]);
  const now = nowProp ?? clock;

  const decidedIds = new Set(history.map((d) => d.item.id));
  const waiting = useMemo(() => {
    const open = items.filter((i) => !decidedIds.has(i.id));
    const sorted =
      order === "given"
        ? open
        : [...open].sort((a, b) => (order === "risk" ? RISK_RANK[a.risk] - RISK_RANK[b.risk] : 0) || epoch(a.createdAt) - epoch(b.createdAt));
    // Skipped items wait at the end, in the order they were skipped
    return [...sorted.filter((i) => !skipped.includes(i.id)), ...skipped.map((id) => sorted.find((i) => i.id === id)).filter((i): i is ReviewItem => !!i)];
  }, [items, history, skipped, order]);

  const matches = (i: ReviewItem, f: ReviewFilter) => f === "all" || (f === "high" ? i.risk === "high" : i.confidence < lowConfidence);
  const queue = waiting.filter((i) => matches(i, filter));
  const current = queue.find((i) => i.id === selectedId) ?? queue[0] ?? null;
  const at = current ? queue.indexOf(current) : -1;
  const doneHere = history.length;
  const reviewedCount = reviewed + doneHere;
  const totalCount = total ?? reviewed + doneHere + waiting.length;

  // A new item resets the modes and drafts
  const currentId = current?.id ?? null;
  useEffect(() => {
    setMode("view");
    setPeek(null);
  }, [currentId]);

  const setFilter = (f: ReviewFilter) => {
    if (filterProp === undefined) setOwnFilter(f);
    onFilterChange?.(f);
  };

  const move = (delta: number) => {
    if (queue.length === 0) return;
    const next = queue[(Math.max(0, at) + delta + queue.length) % queue.length];
    setSelectedId(next.id);
  };

  const decide = (result: ReviewResult) => {
    if (!current) return;
    const next = queue[at + 1] ?? queue[at - 1] ?? null;
    const d = { item: current, result };
    setHistory((h) => [...h, d]);
    setSkipped((s) => s.filter((id) => id !== current.id));
    setNotice(d);
    setSelectedId(next?.id ?? null);
    setMode("view");
    onDecide?.(current, result);
  };

  const api: ReviewCenterHandle = {
    approve: () => decide({ decision: "approved" }),
    reject: (reason) => {
      if (!current) return;
      if (reason !== undefined || reasons.length === 0) decide({ decision: "rejected", ...(reason !== undefined ? { reason } : {}) });
      else setMode("reject");
    },
    edit: () => {
      if (!current) return;
      setBodyDraft(plainText(current.body));
      setFieldDrafts(Object.fromEntries((current.fields ?? []).map((f) => [f.label, plainText(f.value)])));
      setMode("edit");
    },
    setDraft: (text, field) => {
      if (mode !== "edit") return;
      if (field === undefined) setBodyDraft(text);
      else setFieldDrafts((d) => ({ ...d, [field]: text }));
    },
    save: () => {
      if (!current || mode !== "edit") return;
      const result: ReviewResult = { decision: "approved" };
      if (current.body !== undefined && bodyDraft !== plainText(current.body)) result.text = bodyDraft;
      const changed = Object.fromEntries((current.fields ?? []).filter((f) => fieldDrafts[f.label] !== undefined && fieldDrafts[f.label] !== plainText(f.value)).map((f) => [f.label, fieldDrafts[f.label]]));
      if (Object.keys(changed).length) result.fields = changed;
      decide(result);
    },
    cancel: () => {
      setMode("view");
      setPeek(null);
    },
    skip: () => {
      if (!current) return;
      const next = queue[at + 1] ?? null;
      setSkipped((s) => [...s.filter((id) => id !== current.id), current.id]);
      setSelectedId(next && next.id !== current.id ? next.id : null);
      onSkip?.(current);
    },
    next: () => move(1),
    previous: () => move(-1),
    undo: () => {
      const last = history[history.length - 1];
      if (!last) return;
      setHistory((h) => h.slice(0, -1));
      setSelectedId(last.item.id);
      setNotice(null);
      onUndo?.(last.item, last.result);
    },
    peek: (index) => setPeek(index),
    select: (id) => setSelectedId(id),
  };
  useImperativeHandle(ref, () => api);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mode === "edit") {
      if (e.key === "Escape") {
        e.preventDefault();
        api.cancel();
      } else if (mod && e.key === "Enter") {
        e.preventDefault();
        api.save();
      }
      return;
    }
    if (isTyping(e.target)) return;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      api.undo();
      return;
    }
    if (mod || e.altKey) return;
    if (mode === "reject") {
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= reasons.length) {
        e.preventDefault();
        api.reject(reasons[n - 1]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        api.cancel();
        return;
      }
    }
    switch (e.key.toLowerCase()) {
      case "a":
        api.approve();
        break;
      case "r":
        api.reject();
        break;
      case "e":
        api.edit();
        break;
      case "s":
        api.skip();
        break;
      case "j":
      case "arrowdown":
        api.next();
        break;
      case "k":
      case "arrowup":
        api.previous();
        break;
      case "z":
        api.undo();
        break;
      case "escape":
        if (peek !== null) setPeek(null);
        else return;
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const counter: FlagCounter = { n: 0 };
  const age = current ? now - epoch(current.createdAt) : 0;
  const slaState = age > sla ? "over" : age >= sla * 0.75 ? "near" : "ok";
  const counts: Record<ReviewFilter, number> = {
    all: waiting.length,
    high: waiting.filter((i) => matches(i, "high")).length,
    unsure: waiting.filter((i) => matches(i, "unsure")).length,
  };

  return (
    <>
      <style href="ar-review-center" precedence="default">
        {css}
      </style>
      <section className={["ar-rvc", className].filter(Boolean).join(" ")} aria-labelledby={`${uid}-t`} onKeyDown={onKeyDown}>
        <header className="ar-rvc__head">
          <h2 id={`${uid}-t`} className="ar-rvc__title">
            {title}
          </h2>
          <span className="ar-rvc__progress">
            <span
              className="ar-rvc__meter"
              role="progressbar"
              aria-label="Reviewed"
              aria-valuemin={0}
              aria-valuemax={Math.max(1, totalCount)}
              aria-valuenow={reviewedCount}
            >
              <span style={{ width: `${totalCount ? (reviewedCount / totalCount) * 100 : 0}%` }} />
            </span>
            <span className="ar-rvc__progress-text">
              {reviewedCount}/{totalCount}
            </span>
          </span>
          <div className="ar-rvc__filters" role="radiogroup" aria-label="Show">
            {(["all", "high", "unsure"] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}>
                {FILTER_LABEL[f]} <span className="ar-rvc__fcount">{counts[f]}</span>
              </button>
            ))}
          </div>
        </header>

        <div className="ar-rvc__live" aria-live="polite">
          {notice && (
            <p className="ar-rvc__notice">
              {notice.result.decision === "approved" ? "Approved" : "Rejected"}: {notice.item.title}
              {notice.result.reason ? ` (${notice.result.reason})` : ""}
              <button type="button" className="ar-rvc__link" onClick={api.undo}>
                Undo
              </button>
            </p>
          )}
        </div>

        {queue.length === 0 ? (
          <div className="ar-rvc__empty">
            <p className="ar-rvc__empty-title">{waiting.length === 0 ? "All caught up" : `Nothing matches “${FILTER_LABEL[filter]}”`}</p>
            <p className="ar-rvc__muted">
              {reviewedCount} reviewed
              {waiting.length > 0 ? ` · ${waiting.length} waiting in other views` : ""}
            </p>
          </div>
        ) : (
          <div className="ar-rvc__body">
            <ul className="ar-rvc__queue" aria-label="Waiting for review">
              {queue.map((i) => {
                const wait = now - epoch(i.createdAt);
                return (
                  <li key={i.id}>
                    <button
                      type="button"
                      className="ar-rvc__qitem"
                      aria-current={i.id === current?.id ? "true" : undefined}
                      onClick={() => setSelectedId(i.id)}
                    >
                      <span className="ar-rvc__risk" data-risk={i.risk} aria-label={RISK_LABEL[i.risk]} />
                      <span className="ar-rvc__qtitle">{i.title}</span>
                      <span className="ar-rvc__qmeta">
                        {i.type} · <span data-sla={wait > sla ? "over" : wait >= sla * 0.75 ? "near" : undefined}>{waited(wait)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {current && (
              <article className="ar-rvc__item" aria-labelledby={`${uid}-it`}>
                <div className="ar-rvc__byline">
                  <span className="ar-rvc__avatar" aria-hidden="true">
                    {current.icon ?? current.agent.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="ar-rvc__agent">{current.agent}</span>
                  {current.model && <span className="ar-rvc__muted">{current.model}</span>}
                  <span className="ar-rvc__pos">
                    {at + 1} of {queue.length}
                  </span>
                </div>
                <h3 id={`${uid}-it`} className="ar-rvc__itemtitle">
                  {current.title}
                </h3>
                <div className="ar-rvc__chips">
                  <span className="ar-rvc__chip">{current.type}</span>
                  <span className="ar-rvc__chip" data-risk={current.risk}>
                    {RISK_LABEL[current.risk]}
                  </span>
                  <span className="ar-rvc__chip" data-unsure={current.confidence < lowConfidence ? "" : undefined}>
                    {Math.round(current.confidence * 100)}% sure
                  </span>
                  <span className="ar-rvc__chip" data-sla={slaState}>
                    Waiting {waited(age)}
                  </span>
                </div>

                {current.reasoning && <p className="ar-rvc__reasoning">{current.reasoning}</p>}

                {current.fields && current.fields.length > 0 && (
                  <dl className="ar-rvc__fields">
                    {current.fields.map((f) => (
                      <div key={f.label}>
                        <dt>{f.label}</dt>
                        <dd>
                          {mode === "edit" ? (
                            <input
                              className="ar-rvc__input"
                              aria-label={f.label}
                              value={fieldDrafts[f.label] ?? ""}
                              onChange={(e) => setFieldDrafts((d) => ({ ...d, [f.label]: e.target.value }))}
                            />
                          ) : (
                            <Rich text={f.value} counter={counter} peek={peek} uid={uid} />
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}

                {current.body !== undefined && (
                  <div className="ar-rvc__block">
                    {current.bodyLabel && <p className="ar-rvc__label">{current.bodyLabel}</p>}
                    {mode === "edit" ? (
                      <textarea
                        className="ar-rvc__textarea"
                        aria-label={current.bodyLabel ?? "Proposal"}
                        data-code={current.format === "code" ? "" : undefined}
                        value={bodyDraft}
                        rows={Math.min(16, Math.max(4, bodyDraft.split("\n").length + 1))}
                        onChange={(e) => setBodyDraft(e.target.value)}
                      />
                    ) : current.format === "code" ? (
                      <Diff text={current.body} counter={counter} peek={peek} uid={uid} />
                    ) : (
                      <div className="ar-rvc__text">
                        <Rich text={current.body} counter={counter} peek={peek} uid={uid} />
                      </div>
                    )}
                  </div>
                )}

                {current.files && current.files.length > 0 && (
                  <div className="ar-rvc__block">
                    <p className="ar-rvc__label">
                      {current.files.length} {current.files.length === 1 ? "file" : "files"}
                    </p>
                    {current.files.map((file) => (
                      <div key={file.path} className="ar-rvc__file">
                        <p className="ar-rvc__filehead">
                          <span className="ar-rvc__path">{file.path}</span>
                          {file.added !== undefined && <span className="ar-rvc__add">+{file.added}</span>}
                          {file.removed !== undefined && <span className="ar-rvc__del">−{file.removed}</span>}
                        </p>
                        {file.diff !== undefined && <Diff text={file.diff} start={file.start} counter={counter} peek={peek} uid={uid} />}
                      </div>
                    ))}
                  </div>
                )}

                {current.steps && current.steps.length > 0 && (
                  <ol className="ar-rvc__steps">
                    {current.steps.map((s, i) => (
                      <li key={i}>
                        <span className="ar-rvc__stepno" aria-hidden="true">
                          {i + 1}
                        </span>
                        <div>
                          <p className="ar-rvc__steptitle">
                            <Rich text={s.title} counter={counter} peek={peek} uid={uid} />
                          </p>
                          {(s.tool || s.icon) && (
                            <p className="ar-rvc__muted">
                              {s.icon != null && (
                                <span className="ar-rvc__stepicon" aria-hidden="true">
                                  {s.icon}
                                </span>
                              )}
                              {s.tool}
                            </p>
                          )}
                          {s.detail !== undefined && (
                            <p className="ar-rvc__stepdetail">
                              <Rich text={s.detail} counter={counter} peek={peek} uid={uid} />
                            </p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}

                {current.sources && current.sources.length > 0 && (
                  <div className="ar-rvc__block">
                    <p className="ar-rvc__label">Looked at</p>
                    <ul className="ar-rvc__sources">
                      {current.sources.map((s) => (
                        <li key={s.label}>
                          {s.icon != null && (
                            <span className="ar-rvc__stepicon" aria-hidden="true">
                              {s.icon}
                            </span>
                          )}
                          {s.href ? (
                            <a href={s.href} target="_blank" rel="noreferrer">
                              {s.label}
                            </a>
                          ) : (
                            s.label
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="ar-rvc__actions">
                  {mode === "edit" ? (
                    <>
                      <button type="button" className="ar-rvc__btn" data-primary="" onClick={api.save}>
                        Save and approve <kbd>⌘↵</kbd>
                      </button>
                      <button type="button" className="ar-rvc__btn" onClick={api.cancel}>
                        Cancel <kbd>Esc</kbd>
                      </button>
                    </>
                  ) : mode === "reject" ? (
                    <div className="ar-rvc__reasons" role="group" aria-label="Why reject?">
                      <span className="ar-rvc__muted">Why?</span>
                      {reasons.map((r, i) => (
                        <button key={r} type="button" className="ar-rvc__btn" onClick={() => api.reject(r)}>
                          {i < 9 && <kbd>{i + 1}</kbd>} {r}
                        </button>
                      ))}
                      <button type="button" className="ar-rvc__btn" data-quiet="" onClick={api.cancel}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      <button type="button" className="ar-rvc__btn" data-primary="" onClick={api.approve}>
                        Approve <kbd>A</kbd>
                      </button>
                      <button type="button" className="ar-rvc__btn" data-danger="" onClick={() => api.reject()}>
                        Reject <kbd>R</kbd>
                      </button>
                      {(current.body !== undefined || (current.fields?.length ?? 0) > 0) && (
                        <button type="button" className="ar-rvc__btn" onClick={api.edit}>
                          Edit <kbd>E</kbd>
                        </button>
                      )}
                      <button type="button" className="ar-rvc__btn" data-quiet="" onClick={api.skip}>
                        Skip <kbd>S</kbd>
                      </button>
                    </>
                  )}
                </div>
              </article>
            )}
          </div>
        )}
      </section>
    </>
  );
}

const css = `
.ar-rvc { min-width: 0; border-radius: var(--aui-radius-lg, 6px); background: var(--aui-surface, #fff); box-shadow: var(--aui-shadow-card, 0 0 0 1px #e2e6eb); color: var(--aui-ink, #0f1419); font-family: var(--aui-font, system-ui, sans-serif); font-size: 13px; }
.ar-rvc kbd { display: inline-grid; place-items: center; min-width: 16px; height: 16px; padding: 0 3px; margin-left: 2px; border-radius: 3px; background: rgba(127, 127, 127, 0.16); font-family: inherit; font-size: 10px; line-height: 1; }
.ar-rvc__head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; padding: 12px 16px; border-bottom: 1px solid var(--aui-border, #e2e6eb); }
.ar-rvc__title { margin: 0; font-size: 15px; font-weight: 600; }
.ar-rvc__progress { display: inline-flex; align-items: center; gap: 8px; color: var(--aui-muted, #52606d); font-variant-numeric: tabular-nums; font-size: 12px; }
.ar-rvc__meter { width: 80px; height: 4px; border-radius: 2px; background: var(--aui-subtle, #f4f6f8); overflow: hidden; }
.ar-rvc__meter > span { display: block; height: 100%; background: var(--aui-green, #3f9d6e); transition: width 250ms ease; }
.ar-rvc__filters { margin-left: auto; display: inline-flex; padding: 2px; border-radius: var(--aui-radius, 4px); background: var(--aui-subtle, #f4f6f8); }
.ar-rvc__filters button { height: 24px; padding: 0 10px; border: 0; border-radius: var(--aui-radius-sm, 3px); background: transparent; color: var(--aui-muted, #52606d); font: inherit; font-size: 12px; cursor: pointer; }
.ar-rvc__filters button[aria-checked="true"] { background: var(--aui-surface, #fff); color: var(--aui-ink, #0f1419); box-shadow: 0 0 0 1px var(--aui-border, #e2e6eb); }
.ar-rvc__fcount { color: var(--aui-muted, #52606d); font-variant-numeric: tabular-nums; }
.ar-rvc button:focus-visible, .ar-rvc__flag:focus-visible, .ar-rvc a:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-rvc__live:empty { display: none; }
.ar-rvc__notice { display: flex; align-items: center; gap: 8px; margin: 0; padding: 8px 16px; background: var(--aui-subtle, #f4f6f8); border-bottom: 1px solid var(--aui-border, #e2e6eb); }
.ar-rvc__link { margin-left: auto; padding: 0; border: 0; background: none; color: var(--aui-blue, #3d5a99); font: inherit; text-decoration: underline; cursor: pointer; }
.ar-rvc__empty { padding: 32px 16px; text-align: center; }
.ar-rvc__empty-title { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
.ar-rvc__muted { margin: 0; color: var(--aui-muted, #52606d); }
.ar-rvc__body { display: grid; grid-template-columns: minmax(200px, 280px) minmax(0, 1fr); min-height: 320px; }
@media (max-width: 720px) { .ar-rvc__body { grid-template-columns: 1fr; } .ar-rvc__queue { border-right: 0 !important; border-bottom: 1px solid var(--aui-border, #e2e6eb); max-height: 200px; } }
.ar-rvc__queue { list-style: none; margin: 0; padding: 6px; border-right: 1px solid var(--aui-border, #e2e6eb); overflow-y: auto; max-height: 640px; }
.ar-rvc__queue li { animation: ar-rvc-in 220ms var(--aui-ease, ease); }
.ar-rvc__qitem { display: grid; grid-template-columns: 8px 1fr; gap: 2px 8px; width: 100%; padding: 8px; border: 0; border-radius: var(--aui-radius, 4px); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.ar-rvc__qitem:hover { background: var(--aui-subtle, #f4f6f8); }
.ar-rvc__qitem[aria-current="true"] { background: var(--aui-info-soft, #edf1f8); }
.ar-rvc__risk { width: 8px; height: 8px; margin-top: 5px; border-radius: 50%; background: var(--aui-green, #3f9d6e); }
.ar-rvc__risk[data-risk="medium"] { background: var(--aui-amber, #feb800); }
.ar-rvc__risk[data-risk="high"] { background: var(--aui-red, #eb5757); }
.ar-rvc__qtitle { font-weight: 500; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.ar-rvc__qmeta { grid-column: 2; color: var(--aui-muted, #52606d); font-size: 12px; }
.ar-rvc__qmeta [data-sla="near"] { color: var(--aui-warning, #875e00); }
.ar-rvc__qmeta [data-sla="over"] { color: var(--aui-danger, #c23838); }
.ar-rvc__item { padding: 16px; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.ar-rvc__byline { display: flex; align-items: center; gap: 8px; }
.ar-rvc__avatar { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--aui-subtle, #f4f6f8); color: var(--aui-muted, #52606d); font-size: 11px; font-weight: 600; overflow: hidden; }
.ar-rvc__avatar > svg, .ar-rvc__avatar > img { width: 14px; height: 14px; }
.ar-rvc__agent { font-weight: 600; }
.ar-rvc__pos { margin-left: auto; color: var(--aui-muted, #52606d); font-size: 12px; font-variant-numeric: tabular-nums; }
.ar-rvc__itemtitle { margin: 0; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
.ar-rvc__chips { display: flex; flex-wrap: wrap; gap: 6px; }
.ar-rvc__chip { padding: 0 8px; border-radius: 999px; line-height: 20px; font-size: 12px; background: var(--aui-subtle, #f4f6f8); color: var(--aui-muted, #52606d); }
.ar-rvc__chip[data-risk="high"] { background: var(--aui-danger-soft, #fdecec); color: var(--aui-danger, #c23838); }
.ar-rvc__chip[data-risk="medium"] { background: var(--aui-warning-soft, #fff5d6); color: var(--aui-warning, #875e00); }
.ar-rvc__chip[data-unsure] { background: var(--aui-warning-soft, #fff5d6); color: var(--aui-warning, #875e00); }
.ar-rvc__chip[data-sla="near"] { background: var(--aui-warning-soft, #fff5d6); }
.ar-rvc__chip[data-sla="over"] { background: var(--aui-danger-soft, #fdecec); }
.ar-rvc__reasoning { margin: 0; padding: 8px 10px; border-left: 2px solid var(--aui-border-strong, #c5ccd6); color: var(--aui-muted, #52606d); }
.ar-rvc__fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 180px), 1fr)); gap: 8px 16px; margin: 0; }
.ar-rvc__fields dt { color: var(--aui-muted, #52606d); font-size: 12px; }
.ar-rvc__fields dd { margin: 2px 0 0; overflow-wrap: anywhere; }
.ar-rvc__block { display: flex; flex-direction: column; gap: 6px; }
.ar-rvc__label { margin: 0; color: var(--aui-muted, #52606d); font-size: 12px; font-weight: 500; }
.ar-rvc__text { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; padding: 10px 12px; border-radius: var(--aui-radius, 4px); background: var(--aui-subtle, #f4f6f8); }
.ar-rvc__input, .ar-rvc__textarea { width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid var(--aui-border-strong, #c5ccd6); border-radius: var(--aui-radius, 4px); background: var(--aui-surface, #fff); color: inherit; font: inherit; }
.ar-rvc__textarea { resize: vertical; line-height: 1.5; }
.ar-rvc__textarea[data-code] { font-family: var(--aui-font-mono, ui-monospace, monospace); font-size: 12px; }
.ar-rvc__input:focus, .ar-rvc__textarea:focus { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: -1px; }
.ar-rvc__file { border: 1px solid var(--aui-border, #e2e6eb); border-radius: var(--aui-radius, 4px); overflow: hidden; }
.ar-rvc__filehead { display: flex; align-items: center; gap: 8px; margin: 0; padding: 6px 10px; background: var(--aui-subtle, #f4f6f8); font-family: var(--aui-font-mono, ui-monospace, monospace); font-size: 12px; }
.ar-rvc__path { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.ar-rvc__add { color: var(--aui-success, #277350); }
.ar-rvc__del { color: var(--aui-danger, #c23838); }
.ar-rvc__diff { font-family: var(--aui-font-mono, ui-monospace, monospace); font-size: 12px; line-height: 20px; overflow-x: auto; }
.ar-rvc__dline { display: grid; grid-template-columns: 40px 16px 1fr; min-width: max-content; }
.ar-rvc__dline[data-kind="add"] { background: var(--aui-success-soft, #e8f4ee); }
.ar-rvc__dline[data-kind="del"] { background: var(--aui-danger-soft, #fdecec); }
.ar-rvc__dline[data-kind="hunk"] { color: var(--aui-muted, #52606d); background: var(--aui-info-soft, #edf1f8); }
.ar-rvc__dno { padding-right: 8px; text-align: right; color: var(--aui-muted, #52606d); user-select: none; }
.ar-rvc__dsign { text-align: center; user-select: none; }
.ar-rvc__dline[data-kind="add"] .ar-rvc__dsign { color: var(--aui-success, #277350); }
.ar-rvc__dline[data-kind="del"] .ar-rvc__dsign { color: var(--aui-danger, #c23838); }
.ar-rvc__dtext { white-space: pre; padding-right: 12px; }
.ar-rvc__flagwrap { position: relative; }
.ar-rvc__flag { background: var(--aui-warning-soft, #fff5d6); color: inherit; border-bottom: 1px dashed var(--aui-amber, #feb800); border-radius: 2px; cursor: help; outline: none; }
.ar-rvc__note { position: absolute; left: 0; bottom: calc(100% + 6px); z-index: 10; width: max-content; max-width: 280px; padding: 6px 8px; border-radius: var(--aui-radius, 4px); background: var(--aui-overlay, #fff); box-shadow: var(--aui-shadow-popover, 0 8px 24px rgba(0,0,0,.14)); color: var(--aui-ink, #0f1419); font-family: var(--aui-font, system-ui, sans-serif); font-size: 12px; line-height: 1.4; white-space: normal; visibility: hidden; opacity: 0; transition: opacity 120ms ease; pointer-events: none; }
.ar-rvc__flagwrap:hover .ar-rvc__note, .ar-rvc__flagwrap:focus-within .ar-rvc__note, .ar-rvc__flagwrap[data-open] .ar-rvc__note { visibility: visible; opacity: 1; }
.ar-rvc__note-src { color: var(--aui-muted, #52606d); }
.ar-rvc__steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.ar-rvc__steps > li { display: flex; gap: 10px; }
.ar-rvc__stepno { flex: none; display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--aui-subtle, #f4f6f8); font-size: 11px; font-weight: 600; }
.ar-rvc__steptitle { margin: 0; font-weight: 500; }
.ar-rvc__stepdetail { margin: 2px 0 0; color: var(--aui-muted, #52606d); }
.ar-rvc__stepicon { display: inline-flex; width: 14px; height: 14px; margin-right: 4px; vertical-align: -2px; }
.ar-rvc__sources { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px 14px; }
.ar-rvc__sources a { color: var(--aui-blue, #3d5a99); }
.ar-rvc__actions { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 12px; margin-top: auto; border-top: 1px solid var(--aui-border, #e2e6eb); }
.ar-rvc__reasons { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ar-rvc__btn { display: inline-flex; align-items: center; gap: 4px; height: 30px; padding: 0 12px; border: 1px solid var(--aui-border, #e2e6eb); border-radius: var(--aui-radius, 4px); background: var(--aui-surface, #fff); color: inherit; font: inherit; cursor: pointer; }
.ar-rvc__btn:hover { border-color: var(--aui-border-strong, #c5ccd6); }
.ar-rvc__btn[data-primary] { border-color: transparent; background: var(--aui-primary, #101a38); color: var(--aui-on-primary, #fff); }
.ar-rvc__btn[data-danger] { color: var(--aui-danger, #c23838); }
.ar-rvc__btn[data-quiet] { border-color: transparent; background: transparent; color: var(--aui-muted, #52606d); }
@keyframes ar-rvc-in { from { opacity: 0; transform: translateY(-4px); } }
@media (prefers-reduced-motion: reduce) { .ar-rvc__queue li { animation: none; } .ar-rvc__meter > span, .ar-rvc__note { transition: none; } }
`;
