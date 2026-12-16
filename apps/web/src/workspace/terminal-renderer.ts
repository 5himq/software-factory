/**
 * The seam between a terminal pane and what draws it. `domRenderer` needs no packages. A
 * GPU-drawn one (xterm.js has the same calls) can take its place: pass it to `TerminalPane` as
 * `createRenderer`.
 */
import {
  createScreen,
  cssColor,
  findInRows,
  keyInput,
  pasteInput,
  type Row,
  runs,
} from "./terminal-screen.ts";

export interface TerminalRenderer {
  write(data: string): void;
  /**
   * Starts over with old output, drawn at the size it was printed for and then fitted. Questions
   * in it were answered when it was new.
   */
  replay(data: string, size: { cols: number; rows: number }): void;
  focus(): void;
  /** Marks `query` and goes to the next or previous place; an empty query removes the marks. */
  search(query: string, step?: 1 | -1): { index: number; total: number };
  dispose(): void;
}

export type TerminalEvents = {
  onInput(data: string): void;
  onResize(size: { cols: number; rows: number }): void;
};
export type CreateTerminalRenderer = (
  element: HTMLElement,
  events: TerminalEvents,
  label: string,
) => TerminalRenderer;

export const domRenderer: CreateTerminalRenderer = (element, events, label) => {
  const doc = element.ownerDocument;
  let replaying = false;
  const screen = createScreen(
    { cols: 80, rows: 24 },
    {
      onReply: (data) => {
        if (!replaying) events.onInput(data);
      },
    },
  );

  const scroller = doc.createElement("div");
  scroller.className = "ws-term__scroll";
  const list = doc.createElement("div");
  list.className = "ws-term__rows";
  const cursor = doc.createElement("span");
  cursor.className = "ws-term__cursor";
  cursor.setAttribute("aria-hidden", "true");
  // Typed text, pastes and input methods all arrive in a field. It sits at the cursor, where an
  // input method shows its candidates.
  const field = doc.createElement("textarea");
  field.className = "ws-term__input";
  field.setAttribute("aria-label", label);
  field.autocapitalize = "off";
  field.autocomplete = "off";
  field.spellcheck = false;
  const probe = doc.createElement("span");
  probe.className = "ws-term__probe";
  probe.textContent = "0".repeat(20);
  scroller.append(list, cursor, field);
  element.append(scroller, probe);

  let cell = { width: 8, height: 17 };
  const drawn = new WeakMap<Row, { node: HTMLElement; version: number }>();
  let query = "";
  let found: ReturnType<typeof findInRows> = [];
  let current = 0;
  let follow = true;
  /** The size of the pane, once it has been on show. */
  let shown: { cols: number; rows: number } | undefined;
  let frame = 0;

  function fill(
    node: HTMLElement,
    row: Row,
    marks: { col: number; length: number; on: boolean }[],
  ) {
    const pieces: HTMLElement[] = [];
    let at = 0;
    for (const { text, style } of runs(row)) {
      let rest = text;
      while (rest) {
        // Cut where a search mark starts or ends.
        const mark = marks.find((m) => at < m.col + m.length && m.col < at + rest.length);
        const inside = mark !== undefined && mark.col <= at;
        const end = mark ? (inside ? mark.col + mark.length : mark.col) - at : rest.length;
        const piece = rest.slice(0, end);
        rest = rest.slice(piece.length);
        at += piece.length;
        const span = doc.createElement(inside ? "mark" : "span");
        span.textContent = piece;
        if (inside && mark.on) span.dataset.current = "";
        const { fg, bg } = style.inverse
          ? { fg: style.bg ?? "var(--ws-term-bg)", bg: style.fg ?? "var(--ws-term-fg)" }
          : style;
        if (!inside) {
          // Bold text in one of the eight plain colors is drawn bright, as terminals do.
          const bright = style.bold && typeof fg === "number" && fg < 8 ? fg + 8 : fg;
          if (bright !== undefined) span.style.color = cssColor(bright);
          if (bg !== undefined) span.style.backgroundColor = cssColor(bg);
        }
        if (style.bold) span.style.fontWeight = "600";
        if (style.dim) span.style.opacity = "0.65";
        if (style.italic) span.style.fontStyle = "italic";
        if (style.underline || style.strike)
          span.style.textDecoration = style.strike ? "line-through" : "underline";
        pieces.push(span);
      }
    }
    node.replaceChildren(...pieces);
  }

  function draw() {
    frame = 0;
    const rows = screen.rows();
    let next = list.firstElementChild;
    rows.forEach((row, index) => {
      let known = drawn.get(row);
      if (!known) {
        const node = doc.createElement("div");
        node.className = "ws-term__row";
        known = { node, version: -1 };
        drawn.set(row, known);
      }
      const marks = query
        ? found.flatMap((f, i) => (f.row === index ? [{ ...f, on: i === current }] : []))
        : [];
      // A marked row is drawn each time: the marks move without the row changing.
      if (known.version !== row.version || marks.length || known.node.dataset.marked) {
        fill(known.node, row, marks);
        known.version = row.version;
        if (marks.length) known.node.dataset.marked = "1";
        else delete known.node.dataset.marked;
      }
      if (next === known.node) next = next.nextElementSibling;
      else list.insertBefore(known.node, next);
    });
    while (next) {
      const gone = next;
      next = next.nextElementSibling;
      gone.remove();
    }
    const { row, col, visible } = screen.cursor;
    const place = `translate(${col * cell.width}px, ${row * cell.height}px)`;
    cursor.style.transform = place;
    field.style.transform = place;
    cursor.hidden = !visible;
    if (follow) scroller.scrollTop = scroller.scrollHeight;
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };

  function measure() {
    const box = probe.getBoundingClientRect();
    if (box.width > 0) cell = { width: box.width / 20, height: box.height };
    const style = getComputedStyle(scroller);
    const pad = (side: string) => Number.parseFloat(style.getPropertyValue(side)) || 0;
    const width = scroller.clientWidth - pad("padding-left") - pad("padding-right");
    const height = scroller.clientHeight - pad("padding-top") - pad("padding-bottom");
    // A hidden pane has no size; the program keeps the one it has.
    if (width < cell.width * 2 || height < cell.height) return;
    const size = {
      cols: Math.min(1000, Math.floor(width / cell.width)),
      rows: Math.min(1000, Math.floor(height / cell.height)),
    };
    shown = size;
    screen.resize(size);
    events.onResize(size);
    schedule();
  }

  const send = (data: string) => {
    follow = true;
    events.onInput(data);
    schedule();
  };
  const listening = new AbortController();
  const { signal } = listening;
  let composing = false;
  const flush = () => {
    if (composing || !field.value) return;
    send(field.value);
    field.value = "";
  };
  field.addEventListener(
    "compositionstart",
    () => {
      composing = true;
    },
    { signal },
  );
  field.addEventListener(
    "compositionend",
    () => {
      composing = false;
      flush();
    },
    { signal },
  );
  field.addEventListener("input", flush, { signal });
  field.addEventListener(
    "keydown",
    (e) => {
      if (composing || e.isComposing) return;
      const data = keyInput(e, screen.appCursor);
      if (data === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      send(data);
    },
    { signal },
  );
  field.addEventListener(
    "paste",
    (e) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain");
      if (text) send(pasteInput(text, screen.bracketedPaste));
    },
    { signal },
  );
  element.addEventListener(
    "mouseup",
    () => {
      // Selecting text to copy must not lose the selection to the field.
      if (doc.getSelection()?.isCollapsed !== false) field.focus({ preventScroll: true });
    },
    { signal },
  );
  scroller.addEventListener(
    "scroll",
    () => {
      follow = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - cell.height;
    },
    { signal },
  );
  const observer = new ResizeObserver(measure);
  observer.observe(element);
  measure();

  return {
    write(data) {
      screen.write(data);
      schedule();
    },
    replay(data, size) {
      screen.reset();
      screen.resize(size);
      replaying = true;
      screen.write(data);
      replaying = false;
      follow = true;
      if (shown) screen.resize(shown);
      schedule();
    },
    focus: () => field.focus({ preventScroll: true }),
    search(text, step = 1) {
      const changed = text !== query;
      query = text;
      found = findInRows(screen.rows(), text);
      if (changed) current = found.length - 1;
      else if (found.length) current = (current + step + found.length) % found.length;
      const hit = found[current];
      if (hit) {
        follow = false;
        scroller.scrollTop = Math.max(0, hit.row * cell.height - scroller.clientHeight / 2);
      }
      schedule();
      return { index: hit ? current + 1 : 0, total: found.length };
    },
    dispose() {
      listening.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
      element.replaceChildren();
    },
  };
};
