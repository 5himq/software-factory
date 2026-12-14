/**
 * Turning a byte stream into JSONL records. Chunk boundaries are arbitrary, so
 * a line or a UTF-8 character can be split across chunks. A line that is not
 * a JSON object with a string `type` is reported as malformed, never thrown.
 */

export type ParsedLine =
  | { readonly ok: true; readonly value: { readonly type: string } & Record<string, unknown> }
  | { readonly ok: false; readonly reason: string; readonly preview: string };

/** 16 MiB. Claude Code tool results can be large; anything beyond this is treated as malformed. */
export const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024;

export interface LineSplitter {
  /** Feeds a chunk; returns the complete lines it finished. */
  push(chunk: Uint8Array): string[];
  /** Ends the stream; returns the last line if it had no trailing newline. */
  end(): string[];
}

/** UTF-8 byte length of decoded text, counted per chunk so a limit check never rescans the buffered line. */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function createLineSplitter(maxLineBytes = DEFAULT_MAX_LINE_BYTES): LineSplitter {
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  // UTF-8 bytes of `buffer`, accumulated as chunks arrive. Rescanning the
  // accumulated string on every chunk would be quadratic on long lines.
  let bufferBytes = 0;
  let overflowing = false;

  const take = (text: string): string[] => {
    const lines: string[] = [];
    let start = 0;
    for (;;) {
      const nl = text.indexOf("\n", start);
      if (nl === -1) break;
      const piece = text.slice(start, nl);
      start = nl + 1;
      if (overflowing) {
        overflowing = false;
        lines.push(OVERSIZED_LINE);
        buffer = "";
        bufferBytes = 0;
        continue;
      }
      const lineBytes = bufferBytes + utf8ByteLength(piece);
      const line = buffer + piece;
      lines.push(lineBytes > maxLineBytes ? OVERSIZED_LINE : stripCr(line));
      buffer = "";
      bufferBytes = 0;
    }
    const rest = text.slice(start);
    if (!overflowing) {
      buffer += rest;
      bufferBytes += utf8ByteLength(rest);
      if (bufferBytes > maxLineBytes) {
        overflowing = true;
        buffer = "";
        bufferBytes = 0;
      }
    }
    return lines;
  };

  return {
    push(chunk) {
      return take(decoder.decode(chunk, { stream: true }));
    },
    end() {
      const lines = take(decoder.decode());
      if (overflowing) {
        overflowing = false;
        lines.push(OVERSIZED_LINE);
      } else if (buffer.length > 0) {
        lines.push(stripCr(buffer));
      }
      buffer = "";
      return lines;
    },
  };
}

/** Marker for a line dropped because it went over the size limit. Not valid JSON on purpose. */
export const OVERSIZED_LINE = "\u0000oversized-line";

function stripCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

export function parseJsonLine(line: string): ParsedLine {
  if (line === OVERSIZED_LINE) {
    return { ok: false, reason: "line exceeds the size limit", preview: "" };
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { ok: false, reason: "not valid JSON", preview: preview(line) };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "not a JSON object", preview: preview(line) };
  }
  const type = (value as Record<string, unknown>).type;
  if (typeof type !== "string") {
    return { ok: false, reason: "no string `type` field", preview: preview(line) };
  }
  return { ok: true, value: value as { type: string } & Record<string, unknown> };
}

/** Lines that carry no record: blank lines are skipped, not reported. */
export function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

function preview(line: string): string {
  return line.length > 120 ? `${line.slice(0, 120)}…` : line;
}
