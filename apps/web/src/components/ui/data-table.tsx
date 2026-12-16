"use client";

/*
 * DataTable: a titled, sortable table with row selection and spreadsheet-style editing. Written
 * for Agentrail; Apache-2.0 like the rest of the repo.
 *
 * It follows the ARIA grid pattern: one cell holds the tab stop and arrow keys move it. Rows can
 * be checked one by one, by range (Shift-click) or all at once. When the table is editable,
 * Enter or typing edits the active cell, Delete clears it, ⌘/Ctrl+V pastes tab-separated text
 * from the active cell down and right, ⌘/Ctrl+Z and ⇧⌘/Ctrl+Shift+Z undo and redo, and tag cells
 * open a picker. ⌘/Ctrl+C copies the checked rows, or the active cell, as tab-separated text.
 *
 * The table keeps its own copy of `rows` from the first render; remount it (a new `key`) to load
 * different rows. Only text and numbers can be edited; cells holding other React content stay
 * read-only.
 */

import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";

export type DataColumn = {
  key: string;
  label: string;
  icon?: ReactNode;
  /** title: logo and name · tag: colored pill with a picker · link: URL · number · text */
  type?: "title" | "tag" | "link" | "number" | "text";
  /** Any CSS length */
  width?: string;
  /** false makes this column read-only */
  editable?: boolean;
  /** Choices for a tag column; defaults to the tags already in it */
  options?: string[];
  /** Formats a number column; defaults to grouped digits */
  format?: (value: number) => string;
};

export type DataRow = {
  id: string;
  /** Logo in front of a title cell */
  logo?: ReactNode;
  [key: string]: ReactNode;
};

export type TagTone = "blue" | "violet" | "pink" | "green" | "amber" | "gray";

export type DataTableProps = {
  title: string;
  /** Icon before the title */
  icon?: ReactNode;
  columns: DataColumn[];
  rows: DataRow[];
  /** Tag color by tag text; blue when missing */
  tagTones?: Record<string, TagTone>;
  /** false makes the table read-only (selection and copy still work) */
  editable?: boolean;
  /** Receives all rows after every change */
  onRowsChange?: (rows: DataRow[]) => void;
  onSelectionChange?: (ids: string[]) => void;
  className?: string;
};

/* ------------------------------------------------------------ column icons */

function glyph(d: string) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}
export const TextColumnIcon = () => glyph("M3 3.5h10M8 3.5v9.5M6 13h4");
export const TagColumnIcon = () => glyph("M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7l5.3 5.3-5.7 5.7zM5.5 5.5h.01");
export const LinkColumnIcon = () => glyph("M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-.5.5M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l.5-.5");
export const NumberColumnIcon = () => glyph("M5.5 2.5 4.5 13.5M11.5 2.5l-1 11M2.5 5.5h11M2.5 10.5h11");
export const DateColumnIcon = () => glyph("M2.5 4h11v9.5h-11zM2.5 7h11M5.5 2v3M10.5 2v3");

/* ----------------------------------------------------------------- helpers */

type Pos = { r: number; c: number };
type Sort = { key: string; dir: "asc" | "desc" } | null;

const primitive = (v: ReactNode): v is string | number => typeof v === "string" || typeof v === "number";
const asText = (v: ReactNode): string => (primitive(v) ? String(v) : "");
const grouped = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

function compare(a: ReactNode, b: ReactNode): number {
  const empty = (v: ReactNode) => v === null || v === undefined || v === "";
  if (empty(a) && empty(b)) return 0;
  if (empty(a)) return 1;
  if (empty(b)) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return asText(a).localeCompare(asText(b), undefined, { numeric: true, sensitivity: "base" });
}

function parse(text: string, column: DataColumn): string | number {
  if (column.type !== "number") return text;
  const n = Number(text.replace(/[^0-9.+\-eE]/g, ""));
  return text.trim() === "" || !Number.isFinite(n) ? text : n;
}

function tsv(text: string): string[][] {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => line.split("\t"));
}

/* ---------------------------------------------------------------- component */

export function DataTable({ title, icon, columns, rows: initialRows, tagTones = {}, editable = true, onRowsChange, onSelectionChange, className }: DataTableProps) {
  const uid = useId();
  const gridRef = useRef<HTMLTableElement>(null);
  const [rows, setRows] = useState<DataRow[]>(initialRows);
  const [past, setPast] = useState<DataRow[][]>([]);
  const [future, setFuture] = useState<DataRow[][]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>(null);
  const [active, setActive] = useState<Pos>({ r: 0, c: 0 });
  const [editing, setEditing] = useState<{ pos: Pos; draft: string } | null>(null);
  const [picker, setPicker] = useState<Pos | null>(null);

  const view = useMemo(() => {
    if (!sort) return rows;
    const sorted = [...rows].sort((a, b) => compare(a[sort.key], b[sort.key]));
    return sort.dir === "desc" ? sorted.reverse() : sorted;
  }, [rows, sort]);

  const canEdit = (c: number, row?: DataRow) => {
    const col = columns[c];
    if (!editable || !col || col.editable === false) return false;
    const value = row?.[col.key];
    return value === undefined || value === null || primitive(value);
  };

  const tagOptions = (col: DataColumn) => {
    if (col.options) return col.options;
    const seen = new Set<string>();
    for (const r of rows) {
      const t = asText(r[col.key]);
      if (t) seen.add(t);
    }
    return [...seen];
  };

  // Selection callbacks fire after state settles
  const firstSelection = useRef(true);
  useEffect(() => {
    if (firstSelection.current) {
      firstSelection.current = false;
      return;
    }
    onSelectionChange?.(selected);
  }, [selected]);

  const commit = (next: DataRow[]) => {
    setPast((p) => [...p.slice(-99), rows]);
    setFuture([]);
    setRows(next);
    onRowsChange?.(next);
  };
  const setCells = (changes: { id: string; key: string; value: string | number | null }[]) => {
    if (changes.length === 0) return;
    const byRow = new Map<string, Record<string, string | number | null>>();
    for (const ch of changes) byRow.set(ch.id, { ...byRow.get(ch.id), [ch.key]: ch.value });
    commit(rows.map((r) => (byRow.has(r.id) ? { ...r, ...byRow.get(r.id) } : r)));
  };
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setPast(past.slice(0, -1));
    setFuture([rows, ...future]);
    setRows(prev);
    onRowsChange?.(prev);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture(future.slice(1));
    setPast([...past, rows]);
    setRows(next);
    onRowsChange?.(next);
  };

  const toggleRow = (id: string, shift: boolean) => {
    if (shift && anchor) {
      const ids = view.map((r) => r.id);
      const [a, b] = [ids.indexOf(anchor), ids.indexOf(id)].sort((x, y) => x - y);
      const range = ids.slice(a, b + 1);
      setSelected([...new Set([...selected, ...range])]);
    } else {
      setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
      setAnchor(id);
    }
  };
  const allChecked = view.length > 0 && selected.length === view.length;
  const someChecked = selected.length > 0 && !allChecked;
  const toggleAll = () => setSelected(allChecked ? [] : view.map((r) => r.id));

  const cycleSort = (key: string) =>
    setSort((s) => (!s || s.key !== key ? { key, dir: "asc" } : s.dir === "asc" ? { key, dir: "desc" } : null));

  const focusCell = (pos: Pos) => {
    const r = Math.max(0, Math.min(view.length - 1, pos.r));
    const c = Math.max(0, Math.min(columns.length - 1, pos.c));
    setActive({ r, c });
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-cell="${r}:${c}"]`)?.focus());
  };

  const startEdit = (pos: Pos, seed?: string) => {
    const row = view[pos.r];
    const col = columns[pos.c];
    if (!row || !col || !canEdit(pos.c, row)) return;
    if (col.type === "tag" && seed === undefined) {
      setPicker(pos);
      return;
    }
    setEditing({ pos, draft: seed ?? asText(row[col.key]) });
  };
  const finishEdit = (save: boolean, move?: Pos) => {
    if (!editing) return;
    const row = view[editing.pos.r];
    const col = columns[editing.pos.c];
    if (save && row && col && editing.draft !== asText(row[col.key])) setCells([{ id: row.id, key: col.key, value: parse(editing.draft, col) }]);
    setEditing(null);
    focusCell(move ?? editing.pos);
  };

  const copyText = () => {
    const rowsToCopy = selected.length ? view.filter((r) => selected.includes(r.id)) : [];
    if (rowsToCopy.length) return rowsToCopy.map((r) => columns.map((c) => asText(r[c.key])).join("\t")).join("\n");
    const row = view[active.r];
    const col = columns[active.c];
    return row && col ? asText(row[col.key]) : "";
  };

  const onCopy = (e: ClipboardEvent<HTMLTableElement>) => {
    if (editing) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", copyText());
  };
  const onPaste = (e: ClipboardEvent<HTMLTableElement>) => {
    if (editing || !editable) return;
    e.preventDefault();
    const grid = tsv(e.clipboardData.getData("text/plain"));
    const changes: { id: string; key: string; value: string | number | null }[] = [];
    grid.forEach((line, dr) => {
      const row = view[active.r + dr];
      if (!row) return;
      line.forEach((text, dc) => {
        const c = active.c + dc;
        const col = columns[c];
        if (col && canEdit(c, row)) changes.push({ id: row.id, key: col.key, value: parse(text, col) });
      });
    });
    setCells(changes);
  };

  const onGridKey = (e: KeyboardEvent<HTMLTableElement>) => {
    if (editing || picker) return;
    const mod = e.metaKey || e.ctrlKey;
    const { r, c } = active;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
      return;
    }
    if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected(view.map((x) => x.id));
      return;
    }
    if (mod) return;
    switch (e.key) {
      case "ArrowDown":
        focusCell({ r: r + 1, c });
        break;
      case "ArrowUp":
        focusCell({ r: r - 1, c });
        break;
      case "ArrowRight":
        focusCell({ r, c: c + 1 });
        break;
      case "ArrowLeft":
        focusCell({ r, c: c - 1 });
        break;
      case "Home":
        focusCell({ r, c: 0 });
        break;
      case "End":
        focusCell({ r, c: columns.length - 1 });
        break;
      case "PageDown":
        focusCell({ r: r + 10, c });
        break;
      case "PageUp":
        focusCell({ r: r - 10, c });
        break;
      case "Enter":
      case "F2":
        startEdit(active);
        break;
      case " ":
        if (view[r]) toggleRow(view[r].id, e.shiftKey);
        break;
      case "Escape":
        if (selected.length) setSelected([]);
        else return;
        break;
      case "Delete":
      case "Backspace": {
        if (!editable) return;
        const targets = selected.length ? view.filter((x) => selected.includes(x.id)) : view[r] ? [view[r]] : [];
        const cols = selected.length ? columns.map((_, i) => i) : [c];
        setCells(targets.flatMap((row) => cols.filter((ci) => canEdit(ci, row) && columns[ci].type !== "title").map((ci) => ({ id: row.id, key: columns[ci].key, value: "" }))));
        break;
      }
      default:
        if (e.key.length === 1 && !e.altKey && editable && columns[c]?.type !== "tag") {
          startEdit(active, e.key);
          break;
        }
        return;
    }
    e.preventDefault();
  };

  const renderValue = (row: DataRow, col: DataColumn): ReactNode => {
    const value = row[col.key];
    if (value === undefined || value === null || value === "") return null;
    switch (col.type) {
      case "number":
        return typeof value === "number" ? (col.format ?? grouped)(value) : value;
      case "tag":
        return (
          <span className="ar-dtbl__tag" data-tone={(primitive(value) && tagTones[String(value)]) || "blue"}>
            {value}
          </span>
        );
      case "link": {
        if (typeof value !== "string") return value;
        const href = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
        return (
          <a className="ar-dtbl__link" href={href} target="_blank" rel="noreferrer" tabIndex={-1}>
            {value.replace(/^https?:\/\//, "")}
          </a>
        );
      }
      case "title":
        return (
          <span className="ar-dtbl__titlecell">
            {row.logo != null && (
              <span className="ar-dtbl__avatar" aria-hidden="true">
                {row.logo}
              </span>
            )}
            <span className="ar-dtbl__titletext">{value}</span>
          </span>
        );
      default:
        return value;
    }
  };

  const tabStop = view.length ? { r: Math.min(active.r, view.length - 1), c: Math.min(active.c, columns.length - 1) } : null;

  return (
    <>
      <style href="ar-data-table" precedence="default">
        {css}
      </style>
      <section className={["ar-dtbl", className].filter(Boolean).join(" ")} aria-labelledby={`${uid}-t`}>
        <header className="ar-dtbl__head">
          {icon != null && (
            <span className="ar-dtbl__icon" aria-hidden="true">
              {icon}
            </span>
          )}
          <h3 id={`${uid}-t`} className="ar-dtbl__title">
            {title}
          </h3>
          <span className="ar-dtbl__count">
            {rows.length} {rows.length === 1 ? "row" : "rows"}
            {selected.length > 0 ? ` · ${selected.length} selected` : ""}
          </span>
        </header>
        <div className="ar-dtbl__scroll">
          <table
            ref={gridRef}
            className="ar-dtbl__grid"
            role="grid"
            aria-labelledby={`${uid}-t`}
            aria-rowcount={view.length + 1}
            aria-readonly={!editable || undefined}
            onKeyDown={onGridKey}
            onCopy={onCopy}
            onPaste={onPaste}
          >
            <colgroup>
              <col style={{ width: 36 }} />
              {columns.map((col) => (
                <col key={col.key} style={col.width ? { width: col.width } : undefined} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className="ar-dtbl__check" scope="col">
                  <input
                    type="checkbox"
                    aria-label="Select all rows"
                    checked={allChecked}
                    ref={(el) => {
                      if (el) el.indeterminate = someChecked;
                    }}
                    onChange={toggleAll}
                    disabled={view.length === 0}
                  />
                </th>
                {columns.map((col) => {
                  const dir = sort?.key === col.key ? sort.dir : null;
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : undefined}
                      data-type={col.type ?? "text"}
                    >
                      <button type="button" className="ar-dtbl__sort" onClick={() => cycleSort(col.key)}>
                        {col.icon != null && (
                          <span className="ar-dtbl__colicon" aria-hidden="true">
                            {col.icon}
                          </span>
                        )}
                        <span className="ar-dtbl__label">{col.label}</span>
                        <span className="ar-dtbl__arrow" data-dir={dir ?? undefined} aria-hidden="true">
                          {dir === "desc" ? "↓" : "↑"}
                        </span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {view.length === 0 && (
                <tr>
                  <td className="ar-dtbl__empty" colSpan={columns.length + 1}>
                    No rows
                  </td>
                </tr>
              )}
              {view.map((row, r) => {
                const checked = selected.includes(row.id);
                return (
                  <tr key={row.id} aria-selected={checked} aria-rowindex={r + 2} data-checked={checked ? "" : undefined}>
                    <td className="ar-dtbl__check">
                      <input
                        type="checkbox"
                        aria-label={`Select row ${asText(row[columns[0]?.key ?? "id"]) || row.id}`}
                        checked={checked}
                        onChange={(e) => toggleRow(row.id, (e.nativeEvent as MouseEvent).shiftKey === true)}
                      />
                    </td>
                    {columns.map((col, c) => {
                      const isActive = tabStop?.r === r && tabStop.c === c;
                      const isEditing = editing?.pos.r === r && editing.pos.c === c;
                      const isPicking = picker?.r === r && picker.c === c;
                      return (
                        <td
                          key={col.key}
                          role="gridcell"
                          data-cell={`${r}:${c}`}
                          data-type={col.type ?? "text"}
                          data-active={isActive ? "" : undefined}
                          aria-readonly={!canEdit(c, row) || undefined}
                          tabIndex={isActive && !isEditing ? 0 : -1}
                          onClick={() => setActive({ r, c })}
                          onDoubleClick={() => startEdit({ r, c })}
                        >
                          {isEditing ? (
                            <input
                              className="ar-dtbl__editor"
                              aria-label={`Edit ${col.label}`}
                              autoFocus
                              value={editing.draft}
                              inputMode={col.type === "number" ? "decimal" : undefined}
                              onChange={(e) => setEditing({ pos: editing.pos, draft: e.target.value })}
                              onBlur={() => finishEdit(true)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  finishEdit(true, { r: r + 1, c });
                                } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  finishEdit(true, { r, c: c + (e.shiftKey ? -1 : 1) });
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  finishEdit(false);
                                }
                                e.stopPropagation();
                              }}
                            />
                          ) : (
                            renderValue(row, col)
                          )}
                          {col.type === "tag" && canEdit(c, row) && !isPicking && isActive && (
                            <button type="button" className="ar-dtbl__pick" tabIndex={-1} aria-label={`Change ${col.label}`} onClick={() => setPicker({ r, c })}>
                              ▾
                            </button>
                          )}
                          {isPicking && (
                            <TagPicker
                              idPrefix={`${uid}-opt`}
                              options={tagOptions(col)}
                              tones={tagTones}
                              value={asText(row[col.key])}
                              label={col.label}
                              onPick={(value) => {
                                setPicker(null);
                                if (value !== null && value !== asText(row[col.key])) setCells([{ id: row.id, key: col.key, value }]);
                                focusCell({ r, c });
                              }}
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

type TagPickerProps = {
  idPrefix: string;
  options: string[];
  tones: Record<string, TagTone>;
  value: string;
  label: string;
  onPick: (value: string | null) => void;
};

/** The listbox a tag cell opens; Enter or a click picks, Esc or leaving it cancels. */
function TagPicker({ idPrefix, options, tones, value, label, onPick }: TagPickerProps) {
  const [at, setAt] = useState(Math.max(0, options.indexOf(value)));
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <ul
      ref={ref}
      className="ar-dtbl__picker"
      role="listbox"
      aria-label={label}
      aria-activedescendant={options.length ? `${idPrefix}-${at}` : undefined}
      tabIndex={-1}
      onBlur={() => onPick(null)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "ArrowDown") setAt((at + 1) % Math.max(1, options.length));
        else if (e.key === "ArrowUp") setAt((at - 1 + options.length) % Math.max(1, options.length));
        else if (e.key === "Enter" || e.key === " ") onPick(options[at] ?? null);
        else if (e.key === "Escape" || e.key === "Tab") onPick(null);
        else return;
        e.preventDefault();
      }}
    >
      {options.map((o, i) => (
        <li
          key={o}
          id={`${idPrefix}-${i}`}
          role="option"
          aria-selected={o === value}
          data-active={i === at ? "" : undefined}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(o)}
        >
          <span className="ar-dtbl__tag" data-tone={tones[o] ?? "blue"}>
            {o}
          </span>
        </li>
      ))}
    </ul>
  );
}

const css = `
.ar-dtbl { min-width: 0; border-radius: var(--aui-radius-lg, 6px); background: var(--aui-surface, #fff); box-shadow: var(--aui-shadow-card, 0 0 0 1px #e2e6eb); color: var(--aui-ink, #0f1419); font-family: var(--aui-font, system-ui, sans-serif); font-size: 13px; }
.ar-dtbl__head { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--aui-border, #e2e6eb); }
.ar-dtbl__icon { display: inline-flex; width: 16px; height: 16px; color: var(--aui-muted, #52606d); }
.ar-dtbl__title { margin: 0; font-size: 14px; font-weight: 600; }
.ar-dtbl__count { margin-left: auto; color: var(--aui-muted, #52606d); font-size: 12px; font-variant-numeric: tabular-nums; }
.ar-dtbl__scroll { overflow-x: auto; }
.ar-dtbl__grid { width: 100%; border-collapse: collapse; table-layout: fixed; outline: none; }
.ar-dtbl__grid th, .ar-dtbl__grid td { position: relative; height: 36px; padding: 0 10px; border-bottom: 1px solid var(--aui-border, #e2e6eb); text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-dtbl__grid th { height: 34px; font-weight: 500; color: var(--aui-muted, #52606d); font-size: 12px; background: var(--aui-surface, #fff); }
.ar-dtbl__grid th[data-type="number"], .ar-dtbl__grid td[data-type="number"] { text-align: right; }
.ar-dtbl__grid th[data-type="number"] .ar-dtbl__sort { justify-content: flex-end; }
.ar-dtbl__grid tbody tr:last-child td { border-bottom: 0; }
.ar-dtbl__grid tbody tr:hover td { background: var(--aui-subtle, #f4f6f8); }
.ar-dtbl__grid tbody tr[data-checked] td { background: var(--aui-info-soft, #edf1f8); }
.ar-dtbl__check { width: 36px; padding: 0 0 0 14px !important; }
.ar-dtbl__check input { margin: 0; width: 14px; height: 14px; accent-color: var(--aui-primary, #101a38); cursor: pointer; vertical-align: middle; }
.ar-dtbl__sort { display: flex; align-items: center; gap: 6px; width: 100%; height: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; text-align: inherit; }
.ar-dtbl__sort:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: -2px; }
.ar-dtbl__colicon { display: inline-flex; flex: none; }
.ar-dtbl__label { overflow: hidden; text-overflow: ellipsis; }
.ar-dtbl__arrow { flex: none; opacity: 0; }
.ar-dtbl__sort:hover .ar-dtbl__arrow { opacity: 0.5; }
.ar-dtbl__arrow[data-dir] { opacity: 1 !important; color: var(--aui-ink, #0f1419); }
.ar-dtbl__grid td[data-active]:focus { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: -2px; }
.ar-dtbl__grid td[data-type="number"] { font-variant-numeric: tabular-nums; }
.ar-dtbl__empty { color: var(--aui-muted, #52606d); text-align: center !important; }
.ar-dtbl__editor { position: absolute; inset: 2px; width: calc(100% - 4px); padding: 0 8px; border: 0; border-radius: var(--aui-radius-sm, 3px); outline: 2px solid var(--aui-focus, #3d5a99); background: var(--aui-surface, #fff); color: inherit; font: inherit; text-align: inherit; }
.ar-dtbl__tag { display: inline-block; max-width: 100%; padding: 0 8px; border-radius: 999px; line-height: 20px; font-size: 12px; overflow: hidden; text-overflow: ellipsis; vertical-align: middle; }
.ar-dtbl__tag[data-tone="blue"] { background: #e6edfa; color: #2f4c86; }
.ar-dtbl__tag[data-tone="violet"] { background: #efe9fb; color: #5a3ba3; }
.ar-dtbl__tag[data-tone="pink"] { background: #fbe8f2; color: #9c2f67; }
.ar-dtbl__tag[data-tone="green"] { background: var(--aui-success-soft, #e8f4ee); color: var(--aui-success, #277350); }
.ar-dtbl__tag[data-tone="amber"] { background: var(--aui-warning-soft, #fff5d6); color: var(--aui-warning, #875e00); }
.ar-dtbl__tag[data-tone="gray"] { background: var(--aui-subtle, #f4f6f8); color: var(--aui-muted, #52606d); }
:root[data-theme="dark"] .ar-dtbl__tag[data-tone="blue"] { background: rgba(159, 176, 207, 0.16); color: #b9c7e2; }
:root[data-theme="dark"] .ar-dtbl__tag[data-tone="violet"] { background: rgba(184, 156, 240, 0.16); color: #cdb8f5; }
:root[data-theme="dark"] .ar-dtbl__tag[data-tone="pink"] { background: rgba(240, 140, 190, 0.16); color: #f1a9cc; }
.ar-dtbl__link { color: var(--aui-blue, #3d5a99); text-decoration: underline; text-underline-offset: 2px; }
.ar-dtbl__titlecell { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; }
.ar-dtbl__avatar { flex: none; display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: var(--aui-radius-sm, 3px); overflow: hidden; }
.ar-dtbl__avatar > svg, .ar-dtbl__avatar > img { width: 16px; height: 16px; }
.ar-dtbl__titletext { font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.ar-dtbl__pick { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); width: 20px; height: 20px; padding: 0; border: 0; border-radius: var(--aui-radius-sm, 3px); background: var(--aui-subtle, #f4f6f8); color: var(--aui-muted, #52606d); cursor: pointer; font-size: 10px; }
.ar-dtbl__picker { position: absolute; left: 4px; top: calc(100% - 4px); z-index: 20; min-width: 160px; max-height: 220px; overflow-y: auto; margin: 0; padding: 4px; list-style: none; border-radius: var(--aui-radius, 4px); background: var(--aui-overlay, #fff); box-shadow: var(--aui-shadow-popover, 0 8px 24px rgba(0,0,0,.14)); outline: none; }
.ar-dtbl__picker li { padding: 4px 6px; border-radius: var(--aui-radius-sm, 3px); cursor: pointer; }
.ar-dtbl__picker li[data-active] { background: var(--aui-subtle, #f4f6f8); }
.ar-dtbl__grid td:has(.ar-dtbl__picker) { overflow: visible; }
`;
