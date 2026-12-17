/**
 * The phone's terminal engine: enough ANSI to read an agent's output, a bounded scrollback and the
 * keys a touch keyboard lacks. It is a line-oriented viewer, not a terminal emulator: full-screen
 * programs that move the cursor around won't lay out as they do on the desktop.
 *
 * Pure TypeScript: no React Native imports.
 */
import { type TerminalPalette, terminalPalettes } from "@agentrail/design-tokens";

export const DEFAULT_SCROLLBACK_LINES = 2_000;
/** A longer line wraps, so one endless line can't grow without limit. */
const MAX_COLUMNS = 2_000;
/** An unfinished escape sequence longer than this is dropped. */
const MAX_ESCAPE = 4_096;

export type TerminalSpan = {
  text: string;
  color?: string;
  backgroundColor?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
};

export type TerminalLine = { id: number; spans: TerminalSpan[] };

/** A palette index, or a literal `#rrggbb`. */
type Color = number | string;
type Style = {
  readonly fg?: Color;
  readonly bg?: Color;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly inverse?: boolean;
};
type Cell = { char: string; style: Style };
type StoredLine = { id: number; runs: { text: string; style: Style }[] };

const PLAIN: Style = {};

const BASE_COLORS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const satisfies readonly (keyof TerminalPalette)[];

const hex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((part) => part.toString(16).padStart(2, "0")).join("")}`;

/** The 256-colour set: 16 from the theme, a 6×6×6 cube, then 24 greys. */
function resolveColor(color: Color, palette: TerminalPalette): string {
  if (typeof color === "string") return color;
  const name = BASE_COLORS[color];
  if (name) return palette[name];
  if (color >= 232) {
    const level = 8 + (color - 232) * 10;
    return hex(level, level, level);
  }
  const index = color - 16;
  const part = (n: number) => (n === 0 ? 0 : 55 + n * 40);
  return hex(part(Math.floor(index / 36)), part(Math.floor(index / 6) % 6), part(index % 6));
}

function toSpan(text: string, style: Style, palette: TerminalPalette): TerminalSpan {
  const span: TerminalSpan = { text };
  let color = style.fg === undefined ? undefined : resolveColor(style.fg, palette);
  let background = style.bg === undefined ? undefined : resolveColor(style.bg, palette);
  if (style.inverse) {
    [color, background] = [background ?? palette.background, color ?? palette.foreground];
  }
  if (color !== undefined) span.color = color;
  if (background !== undefined) span.backgroundColor = background;
  if (style.bold) span.bold = true;
  if (style.dim) span.dim = true;
  if (style.italic) span.italic = true;
  if (style.underline) span.underline = true;
  return span;
}

/** Applies one `CSI … m` sequence. */
function applySgr(style: Style, params: string): Style {
  const codes = params.split(/[;:]/).map((part) => Number(part || 0));
  let next: { -readonly [K in keyof Style]: Style[K] } = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i] ?? 0;
    if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 7) next.inverse = true;
    else if (code === 22) {
      delete next.bold;
      delete next.dim;
    } else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code === 27) delete next.inverse;
    else if (code >= 30 && code <= 37) next.fg = code - 30;
    else if (code >= 90 && code <= 97) next.fg = code - 90 + 8;
    else if (code === 39) delete next.fg;
    else if (code >= 40 && code <= 47) next.bg = code - 40;
    else if (code >= 100 && code <= 107) next.bg = code - 100 + 8;
    else if (code === 49) delete next.bg;
    else if (code === 38 || code === 48) {
      const key = code === 38 ? "fg" : "bg";
      const byte = (n: number | undefined) => Math.min(255, Math.max(0, n ?? 0));
      if (codes[i + 1] === 5) {
        next[key] = byte(codes[i + 2]);
        i += 2;
      } else if (codes[i + 1] === 2) {
        next[key] = hex(byte(codes[i + 2]), byte(codes[i + 3]), byte(codes[i + 4]));
        i += 4;
      }
    }
  }
  return next;
}

/** The length of the escape sequence at the start of `text`, or 0 if more input is needed. */
function escapeLength(text: string): number {
  const kind = text[1];
  if (kind === undefined) return 0;
  if (kind === "[") {
    for (let i = 2; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) return i + 1;
    }
    return 0;
  }
  // Window titles, hyperlinks and other strings end with BEL or ESC backslash.
  if ("]P^_X".includes(kind)) {
    for (let i = 2; i < text.length; i++) {
      if (text[i] === "\u0007") return i + 1;
      if (text[i] === "\u001b" && text[i + 1] === "\\") return i + 2;
    }
    return 0;
  }
  if ("()*+#%".includes(kind)) return text.length >= 3 ? 3 : 0;
  return 2;
}

export interface TerminalBuffer {
  write(data: string): void;
  reset(): void;
  /** Oldest first. An unchanged line is the same object from one call to the next. */
  lines(palette?: TerminalPalette): TerminalLine[];
  /** The last `count` lines without styles. */
  plainText(count?: number): string;
}

export function createTerminalBuffer(options: { maxLines?: number } = {}): TerminalBuffer {
  const maxLines = Math.max(1, options.maxLines ?? DEFAULT_SCROLLBACK_LINES);
  let history: StoredLine[] = [];
  let cells: Cell[] = [];
  let column = 0;
  let style: Style = PLAIN;
  let pending = "";
  let nextId = 1;
  const resolved = new WeakMap<StoredLine, { palette: TerminalPalette; line: TerminalLine }>();

  function runsOf(row: Cell[]): StoredLine["runs"] {
    const runs: StoredLine["runs"] = [];
    for (const cell of row) {
      const last = runs.at(-1);
      if (last && last.style === cell.style) last.text += cell.char;
      else runs.push({ text: cell.char, style: cell.style });
    }
    return runs;
  }

  function newLine() {
    history.push({ id: nextId++, runs: runsOf(cells) });
    // The line being written counts towards the limit.
    if (history.length >= maxLines) history = history.slice(history.length - maxLines + 1);
    cells = [];
    column = 0;
  }

  function put(char: string) {
    if (column >= MAX_COLUMNS) newLine();
    while (cells.length < column) cells.push({ char: " ", style: PLAIN });
    cells[column++] = { char, style };
  }

  function control(sequence: string) {
    if (sequence[1] !== "[") return;
    const final = sequence.at(-1);
    const params = sequence.slice(2, -1);
    if (final === "m") {
      // SGR supports colon-separated color subparameters (e.g. `38:2::r:g:b`).
      if (!/^[0-9;:]*$/.test(params)) return;
      style = applySgr(style, params);
      return;
    }
    // Non-SGR CSI commands only accept semicolon-separated numeric parameters.
    if (!/^[0-9;]*$/.test(params)) return;
    const raw = Number(params.split(";")[0] || 0);
    if (!Number.isFinite(raw)) return;
    const amount = Math.min(MAX_COLUMNS, Math.max(0, Math.trunc(raw)));
    if (final === "K") {
      if (amount === 0) cells.length = Math.min(cells.length, column);
      else if (amount === 2) cells = [];
      else for (let i = 0; i <= column && i < cells.length; i++) cells[i] = { char: " ", style };
    } else if (final === "J" && (amount === 2 || amount === 3)) {
      history = [];
      cells = [];
      column = 0;
    } else if (final === "G") column = Math.max(0, amount - 1);
    else if (final === "C") column = Math.min(MAX_COLUMNS, column + Math.max(1, amount));
    else if (final === "D") column = Math.max(0, column - Math.max(1, amount));
  }

  return {
    write(data) {
      const text = pending + data;
      pending = "";
      for (let at = 0; at < text.length; ) {
        const code = text.codePointAt(at) ?? 0;
        if (code === 0x1b) {
          const length = escapeLength(text.slice(at, at + MAX_ESCAPE));
          if (length === 0) {
            if (text.length - at < MAX_ESCAPE) {
              pending = text.slice(at);
              return;
            }
            at += 2;
            continue;
          }
          control(text.slice(at, at + length));
          at += length;
          continue;
        }
        const width = code > 0xffff ? 2 : 1;
        if (code === 0x0a) newLine();
        else if (code === 0x0d) column = 0;
        else if (code === 0x08) column = Math.max(0, column - 1);
        else if (code === 0x09) {
          const spaces = Math.min(8, 8 - (column % 8));
          for (let i = 0; i < spaces; i++) put(" ");
        } else if (code >= 0x20 && code !== 0x7f) put(text.slice(at, at + width));
        at += width;
      }
    },
    reset() {
      history = [];
      cells = [];
      column = 0;
      style = PLAIN;
      pending = "";
    },
    lines(palette = terminalPalettes.dark) {
      const render = (line: StoredLine): TerminalLine => ({
        id: line.id,
        spans: line.runs.map((run) => toSpan(run.text, run.style, palette)),
      });
      const done = history.map((stored) => {
        const cached = resolved.get(stored);
        if (cached?.palette === palette) return cached.line;
        const line = render(stored);
        resolved.set(stored, { palette, line });
        return line;
      });
      if (cells.length > 0) done.push(render({ id: nextId, runs: runsOf(cells) }));
      return done;
    },
    plainText(count = maxLines) {
      const rows = history.map((line) => line.runs.map((run) => run.text).join(""));
      if (cells.length > 0) rows.push(cells.map((cell) => cell.char).join(""));
      return rows.slice(-Math.max(1, count)).join("\n");
    },
  };
}

export function parseAnsiLines(
  text: string,
  palette: TerminalPalette = terminalPalettes.dark,
  maxLines = DEFAULT_SCROLLBACK_LINES,
): TerminalLine[] {
  const buffer = createTerminalBuffer({ maxLines });
  buffer.write(text);
  return buffer.lines(palette);
}

export const MIN_FONT_SIZE = 9;
export const MAX_FONT_SIZE = 22;
export const DEFAULT_FONT_SIZE = 12;

export function stepFontSize(size: number, step: 1 | -1): number {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size + step));
}

// Accessory keys.

export type TerminalKey = {
  id: string;
  label: string;
  accessibilityLabel: string;
} & ({ modifier: "ctrl" | "alt" } | { data: string });

export const TERMINAL_KEYS: readonly TerminalKey[] = [
  { id: "esc", label: "Esc", accessibilityLabel: "Escape", data: "\u001b" },
  { id: "tab", label: "Tab", accessibilityLabel: "Tab", data: "\t" },
  { id: "ctrl", label: "Ctrl", accessibilityLabel: "Control modifier", modifier: "ctrl" },
  { id: "alt", label: "Alt", accessibilityLabel: "Alt modifier", modifier: "alt" },
  { id: "up", label: "↑", accessibilityLabel: "Arrow up", data: "\u001b[A" },
  { id: "down", label: "↓", accessibilityLabel: "Arrow down", data: "\u001b[B" },
  { id: "left", label: "←", accessibilityLabel: "Arrow left", data: "\u001b[D" },
  { id: "right", label: "→", accessibilityLabel: "Arrow right", data: "\u001b[C" },
  { id: "interrupt", label: "^C", accessibilityLabel: "Control C", data: "\u0003" },
  { id: "eof", label: "^D", accessibilityLabel: "Control D", data: "\u0004" },
  { id: "slash", label: "/", accessibilityLabel: "Slash", data: "/" },
  { id: "pipe", label: "|", accessibilityLabel: "Pipe", data: "|" },
];

/** A key that types the user's own text. */
export function macroKey(id: string, label: string, data: string): TerminalKey {
  return { id: `macro_${id}`, label, accessibilityLabel: `Macro ${label}`, data };
}

export type Modifiers = { ctrl: boolean; alt: boolean };

function controlCharacter(char: string): string {
  if (/^[a-z@[\\\]^_]$/i.test(char)) return String.fromCharCode(char.charCodeAt(0) & 0x1f);
  if (char === " ") return "\0";
  if (char === "?") return "\u007f";
  return char;
}

/** Sticky modifiers: tapping one arms it for the next key only. */
export function createKeyEncoder() {
  let modifiers: Modifiers = { ctrl: false, alt: false };

  function encode(data: string): string {
    const { ctrl, alt } = modifiers;
    modifiers = { ctrl: false, alt: false };
    if (!ctrl && !alt) return data;
    const arrow = data.length === 3 && data.startsWith("\u001b[") ? data.charAt(2) : "";
    if (arrow && "ABCD".includes(arrow)) {
      return `\u001b[1;${1 + (alt ? 2 : 0) + (ctrl ? 4 : 0)}${arrow}`;
    }
    const [first = "", ...rest] = data;
    const head = ctrl ? controlCharacter(first) : first;
    return `${alt ? "\u001b" : ""}${head}${rest.join("")}`;
  }

  return {
    modifiers: (): Modifiers => ({ ...modifiers }),
    /** The bytes to send, or undefined when the key only armed or released a modifier. */
    press(key: TerminalKey): string | undefined {
      if ("modifier" in key) {
        modifiers = { ...modifiers, [key.modifier]: !modifiers[key.modifier] };
        return undefined;
      }
      return encode(key.data);
    },
    /** Text from the soft keyboard. */
    type: (text: string): string => (text ? encode(text) : ""),
  };
}
