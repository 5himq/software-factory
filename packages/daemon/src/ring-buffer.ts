/**
 * Bounded terminal scrollback. Holds the newest output within both a line and a byte limit, and
 * never cuts a UTF-8 character in half.
 */
import { StringDecoder } from "node:string_decoder";

export const DEFAULT_MAX_LINES = 10_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
/** Text is kept in chunks of about this size, so trimming copies little however long a line is. */
const CHUNK_CHARS = 8 * 1024;

export interface RingBuffer {
  append(chunk: string | Uint8Array): void;
  /** Everything retained, oldest first. */
  snapshot(): string;
  /** The last `lines` lines. A trailing partial line counts as one. */
  tail(lines: number): string;
  clear(): void;
  readonly byteLength: number;
  readonly lineCount: number;
}

type Chunk = { text: string; bytes: number; newlines: number };

function measure(text: string): Chunk {
  let newlines = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) newlines++;
  return { text, bytes: Buffer.byteLength(text), newlines };
}

/** Index just after the `count`-th newline from the start, or -1 when there are fewer. */
function afterNewline(text: string, count: number): number {
  let at = 0;
  for (let i = 0; i < count; i++) {
    const next = text.indexOf("\n", at);
    if (next === -1) return -1;
    at = next + 1;
  }
  return at;
}

/** Drops at least `excess` bytes from the front: up to a line start if there is one to cut at. */
function dropBytes(text: string, excess: number): string {
  const bytes = Buffer.from(text);
  const newline = bytes.indexOf(0x0a, Math.max(0, excess - 1));
  let cut = newline === -1 ? excess : newline + 1;
  while (cut < bytes.length && ((bytes[cut] ?? 0) & 0xc0) === 0x80) cut++;
  return bytes.subarray(cut).toString("utf8");
}

export function createRingBuffer(
  options: { maxLines?: number; maxBytes?: number } = {},
): RingBuffer {
  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isInteger(maxLines) || maxLines < 1) throw new Error("maxLines must be at least 1");
  if (!Number.isInteger(maxBytes) || maxBytes < 1) throw new Error("maxBytes must be at least 1");

  let decoder = new StringDecoder("utf8");
  let chunks: Chunk[] = [];
  let bytes = 0;
  let newlines = 0;

  const lineCount = () => {
    const last = chunks.at(-1)?.text;
    return newlines + (last && !last.endsWith("\n") ? 1 : 0);
  };

  function replaceHead(text: string) {
    const head = chunks[0];
    if (!head) return;
    bytes -= head.bytes;
    newlines -= head.newlines;
    if (text === "") {
      chunks.shift();
      return;
    }
    const next = measure(text);
    chunks[0] = next;
    bytes += next.bytes;
    newlines += next.newlines;
  }

  function trim() {
    for (let over = lineCount() - maxLines; over > 0; over = lineCount() - maxLines) {
      const head = chunks[0];
      if (!head) return;
      const cut = afterNewline(head.text, over);
      replaceHead(cut === -1 ? "" : head.text.slice(cut));
    }
    while (bytes > maxBytes) {
      const head = chunks[0];
      if (!head) return;
      const excess = bytes - maxBytes;
      replaceHead(excess >= head.bytes ? "" : dropBytes(head.text, excess));
    }
  }

  return {
    append(chunk) {
      const text = typeof chunk === "string" ? chunk : decoder.write(Buffer.from(chunk));
      for (let at = 0; at < text.length; ) {
        let end = Math.min(text.length, at + CHUNK_CHARS);
        // Keep a surrogate pair together.
        const code = text.charCodeAt(end - 1);
        if (end < text.length && code >= 0xd800 && code <= 0xdbff) end++;
        const next = measure(text.slice(at, end));
        const last = chunks.at(-1);
        if (last && last.text.length + next.text.length <= CHUNK_CHARS) {
          last.text += next.text;
          last.bytes += next.bytes;
          last.newlines += next.newlines;
        } else {
          chunks.push(next);
        }
        bytes += next.bytes;
        newlines += next.newlines;
        at = end;
      }
      trim();
    },
    snapshot: () => chunks.map((chunk) => chunk.text).join(""),
    tail(lines) {
      if (lines < 1) return "";
      let text = "";
      let found = 0;
      for (let i = chunks.length - 1; i >= 0 && found <= lines; i--) {
        const chunk = chunks[i];
        if (!chunk) break;
        text = chunk.text + text;
        found += chunk.newlines;
      }
      const total = measure(text).newlines + (text && !text.endsWith("\n") ? 1 : 0);
      return total <= lines ? text : text.slice(afterNewline(text, total - lines));
    },
    clear() {
      decoder = new StringDecoder("utf8");
      chunks = [];
      bytes = 0;
      newlines = 0;
    },
    get byteLength() {
      return bytes;
    },
    get lineCount() {
      return lineCount();
    },
  };
}
