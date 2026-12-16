"use client";

/*
 * CommandMenu: a search field over grouped commands, driven from the keyboard. Written for
 * Agentrail; Apache-2.0 like the rest of the repo.
 *
 * Follows the ARIA combobox pattern: the field owns a listbox and points at the active option
 * with aria-activedescendant, so focus never leaves the field. Every word typed must appear in
 * a command's label, hint or keywords; matches on the label rank first. With an empty query the
 * first group counts as suggestions and its first five commands answer to ⌘1–⌘5 (Ctrl on other
 * systems). Any non-empty query also offers "Ask …", which runs onRun("ask", query).
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type Command = {
  id: string;
  label: string;
  /** Lighter text after the label, e.g. a person, a channel or a page */
  hint?: string;
  /** A plain glyph before the label */
  icon?: ReactNode;
  /** A brand mark, drawn on a small tile */
  logo?: ReactNode;
  /** Keys shown on the right, e.g. ["G", "I"] */
  keys?: string[];
  /** More words that should find this command */
  keywords?: string;
};

export type CommandGroup = { id: string; label: string; commands: Command[] };

export type CommandMenuProps = {
  groups?: CommandGroup[];
  placeholder?: string;
  /** Runs a command by id; the ask fallback calls it with "ask" and the query */
  onRun?: (id: string, query?: string) => void;
  /** Esc in an empty field */
  onClose?: () => void;
  /** Focus the field on mount */
  autoFocus?: boolean;
  className?: string;
};

/** A neutral starter set, used when no groups are passed. */
export const defaultGroups: CommandGroup[] = [
  {
    id: "suggestions",
    label: "Suggestions",
    commands: [
      { id: "new", label: "Create new…", keywords: "add make start" },
      { id: "search", label: "Search everything", keywords: "find look up" },
      { id: "settings", label: "Open settings", keywords: "preferences options configure" },
    ],
  },
  {
    id: "navigation",
    label: "Go to",
    commands: [
      { id: "go-home", label: "Home", keys: ["G", "H"] },
      { id: "go-inbox", label: "Inbox", keys: ["G", "I"] },
      { id: "go-activity", label: "Activity", keys: ["G", "A"] },
    ],
  },
  {
    id: "help",
    label: "Help",
    commands: [
      { id: "shortcuts", label: "Keyboard shortcuts", keys: ["?"] },
      { id: "docs", label: "Documentation", keywords: "help guide manual" },
    ],
  },
];

type Hit = { command: Command; group: CommandGroup; score: number; quick?: number };

function score(command: Command, words: string[]): number {
  if (words.length === 0) return 1;
  const label = command.label.toLowerCase();
  const rest = `${command.hint ?? ""} ${command.keywords ?? ""}`.toLowerCase();
  let total = 0;
  for (const w of words) {
    const at = label.indexOf(w);
    if (at === 0) total += 4;
    else if (at > 0) total += /[\s\-_/:.]/.test(label[at - 1]) ? 3 : 2;
    else if (rest.includes(w)) total += 1;
    else return 0;
  }
  return total;
}

/** Bolds the parts of the label that match the typed words. */
function Highlight({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return <>{text}</>;
  const lower = text.toLowerCase();
  const marks = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    const at = lower.indexOf(w);
    if (at >= 0) for (let i = at; i < at + w.length; i++) marks[i] = true;
  }
  const parts: { text: string; on: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.on === marks[i]) last.text += text[i];
    else parts.push({ text: text[i], on: marks[i] });
  }
  return (
    <>
      {parts.map((p, i) =>
        p.on ? (
          <mark key={i} className="ar-cmd__match">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function CommandMenu({
  groups = defaultGroups,
  placeholder = "Type a command or search…",
  onRun,
  onClose,
  autoFocus = false,
  className,
}: CommandMenuProps) {
  const uid = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [mac, setMac] = useState(true);
  useEffect(() => setMac(isMac()), []);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  const words = useMemo(
    () =>
      query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [query],
  );

  const sections = useMemo(() => {
    const out: { group: CommandGroup; hits: Hit[] }[] = [];
    groups.forEach((group, gi) => {
      let hits: Hit[] = group.commands
        .map((command) => ({ command, group, score: score(command, words) }))
        .filter((h) => h.score > 0);
      if (words.length > 0) hits = hits.sort((a, b) => b.score - a.score);
      else if (gi === 0) hits = hits.map((h, i) => (i < 5 ? { ...h, quick: i + 1 } : h));
      if (hits.length > 0) out.push({ group, hits });
    });
    return out;
  }, [groups, words]);

  const flat = useMemo(() => sections.flatMap((s) => s.hits), [sections]);
  const askable = query.trim().length > 0;
  const count = flat.length + (askable ? 1 : 0);
  const current = count === 0 ? -1 : Math.min(active, count - 1);
  const optionId = (i: number) => `${uid}-opt-${i}`;

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (current < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(optionId(current))}`);
    el?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const runAt = (i: number) => {
    if (i < 0) return;
    if (i < flat.length) onRun?.(flat[i].command.id);
    else if (askable) onRun?.("ask", query.trim());
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && /^[1-5]$/.test(e.key) && words.length === 0) {
      const i = flat.findIndex((h) => h.quick === Number(e.key));
      if (i >= 0) {
        e.preventDefault();
        runAt(i);
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (count) setActive((current + 1) % count);
        break;
      case "ArrowUp":
        e.preventDefault();
        if (count) setActive((current - 1 + count) % count);
        break;
      case "Home":
        if (count && !e.shiftKey) {
          e.preventDefault();
          setActive(0);
        }
        break;
      case "End":
        if (count && !e.shiftKey) {
          e.preventDefault();
          setActive(count - 1);
        }
        break;
      case "Enter":
        e.preventDefault();
        runAt(current);
        break;
      case "Escape":
        if (query) {
          e.preventDefault();
          e.stopPropagation();
          setQuery("");
        } else if (onClose) {
          e.preventDefault();
          onClose();
        }
        break;
    }
  };

  let index = -1;
  const modKey = mac ? "⌘" : "Ctrl+";

  return (
    <>
      <style href="ar-command-menu" precedence="default">
        {css}
      </style>
      <div className={["ar-cmd", className].filter(Boolean).join(" ")}>
        <div className="ar-cmd__field">
          <svg className="ar-cmd__glass" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            className="ar-cmd__input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${uid}-list`}
            aria-autocomplete="list"
            aria-activedescendant={current >= 0 ? optionId(current) : undefined}
            aria-label={placeholder}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="ar-cmd__esc">Esc</kbd>
        </div>
        <div ref={listRef} id={`${uid}-list`} className="ar-cmd__list" role="listbox" aria-label="Commands">
          {sections.map(({ group, hits }) => (
            <div key={group.id} role="group" aria-labelledby={`${uid}-g-${group.id}`} className="ar-cmd__group">
              <div id={`${uid}-g-${group.id}`} className="ar-cmd__heading">
                {group.label}
              </div>
              {hits.map((h) => {
                index += 1;
                const i = index;
                const keys = h.quick ? [`${modKey}${h.quick}`] : h.command.keys;
                return (
                  <div
                    key={h.command.id}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === current}
                    className="ar-cmd__item"
                    data-active={i === current ? "" : undefined}
                    onPointerMove={() => i !== current && setActive(i)}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => runAt(i)}
                  >
                    {h.command.logo != null ? (
                      <span className="ar-cmd__logo" aria-hidden="true">
                        {h.command.logo}
                      </span>
                    ) : h.command.icon != null ? (
                      <span className="ar-cmd__icon" aria-hidden="true">
                        {h.command.icon}
                      </span>
                    ) : null}
                    <span className="ar-cmd__label">
                      <Highlight text={h.command.label} words={words} />
                      {h.command.hint && <span className="ar-cmd__hint"> {h.command.hint}</span>}
                    </span>
                    {keys && keys.length > 0 && (
                      <span className="ar-cmd__keys" aria-hidden="true">
                        {keys.map((k) => (
                          <kbd key={k}>{k}</kbd>
                        ))}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          {askable && (
            <div
              id={optionId(flat.length)}
              role="option"
              aria-selected={current === flat.length}
              className="ar-cmd__item ar-cmd__ask"
              data-active={current === flat.length ? "" : undefined}
              onPointerMove={() => current !== flat.length && setActive(flat.length)}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => runAt(flat.length)}
            >
              <span className="ar-cmd__icon" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="16" height="16" focusable="false">
                  <path d="M8 2l1.4 3.6L13 7l-3.6 1.4L8 12l-1.4-3.6L3 7l3.6-1.4z" fill="currentColor" />
                </svg>
              </span>
              <span className="ar-cmd__label">
                Ask “{query.trim()}”
              </span>
              <span className="ar-cmd__keys" aria-hidden="true">
                <kbd>↵</kbd>
              </span>
            </div>
          )}
          {flat.length === 0 && (
            <p className="ar-cmd__empty" role="status">
              {askable ? "No matching commands" : "No commands"}
            </p>
          )}
        </div>
      </div>
    </>
  );
}

const css = `
.ar-cmd {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: min(70vh, 520px);
  border-radius: var(--aui-radius-lg, 6px);
  background: var(--aui-overlay, #fff);
  color: var(--aui-ink, #0f1419);
  font-family: var(--aui-font, system-ui, sans-serif);
  font-size: 14px;
  overflow: hidden;
}
.ar-cmd__field { display: flex; align-items: center; gap: 8px; padding: 0 14px; border-bottom: 1px solid var(--aui-border, #e2e6eb); }
.ar-cmd__glass { flex: none; color: var(--aui-muted, #52606d); }
.ar-cmd__input { flex: 1; min-width: 0; height: 48px; border: 0; outline: none; background: transparent; color: inherit; font: inherit; font-size: 15px; }
.ar-cmd__input::placeholder { color: var(--aui-placeholder, #7b8794); }
.ar-cmd__esc, .ar-cmd__keys kbd {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: var(--aui-radius-sm, 3px);
  border: 1px solid var(--aui-border, #e2e6eb);
  background: var(--aui-subtle, #f4f6f8);
  color: var(--aui-muted, #52606d);
  font-family: var(--aui-font, system-ui, sans-serif);
  font-size: 11px;
  line-height: 1;
}
.ar-cmd__list { overflow-y: auto; padding: 6px; overscroll-behavior: contain; }
.ar-cmd__group + .ar-cmd__group { margin-top: 6px; }
.ar-cmd__heading { padding: 6px 8px 4px; font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--aui-muted, #52606d); }
.ar-cmd__item { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 8px; border-radius: var(--aui-radius, 4px); cursor: pointer; user-select: none; }
.ar-cmd__item[data-active] { background: var(--aui-subtle, #f4f6f8); }
.ar-cmd__icon { flex: none; display: inline-flex; width: 16px; height: 16px; color: var(--aui-muted, #52606d); }
.ar-cmd__icon > svg { width: 16px; height: 16px; }
.ar-cmd__logo { flex: none; display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: var(--aui-radius-sm, 3px); background: #fff; box-shadow: 0 0 0 1px var(--aui-border, #e2e6eb); }
.ar-cmd__logo > svg, .ar-cmd__logo > img { width: 14px; height: 14px; }
.ar-cmd__label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ar-cmd__hint { color: var(--aui-muted, #52606d); }
.ar-cmd__match { background: none; color: inherit; font-weight: 650; }
.ar-cmd__keys { display: inline-flex; gap: 4px; flex: none; }
.ar-cmd__ask .ar-cmd__icon { color: var(--aui-purple, #6d4ab8); }
.ar-cmd__empty { margin: 0; padding: 16px 8px; color: var(--aui-muted, #52606d); font-size: 13px; text-align: center; }
`;
