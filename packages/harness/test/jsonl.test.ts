import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createLineSplitter, OVERSIZED_LINE, parseJsonLine } from "../src/index.ts";

const encode = (s: string) => new TextEncoder().encode(s);

function splitAll(bytes: Uint8Array, cuts: number[], max?: number): string[] {
  const splitter = createLineSplitter(max);
  const out: string[] = [];
  let start = 0;
  for (const cut of [...cuts].sort((a, b) => a - b)) {
    out.push(...splitter.push(bytes.subarray(start, cut)));
    start = cut;
  }
  out.push(...splitter.push(bytes.subarray(start)));
  out.push(...splitter.end());
  return out;
}

describe("line splitter", () => {
  it("joins lines split across chunks, including inside a UTF-8 character", () => {
    const bytes = encode('{"type":"a","t":"héllo → 世界"}\n{"type":"b"}\n');
    // Cut inside the 3-byte "→".
    const arrow = bytes.indexOf(0xe2);
    expect(splitAll(bytes, [arrow + 1, arrow + 2])).toEqual([
      '{"type":"a","t":"héllo → 世界"}',
      '{"type":"b"}',
    ]);
  });

  it("enforces the limit in UTF-8 bytes, not UTF-16 code units", () => {
    // {"type":"\u4e16\u754c"} is 17 UTF-8 bytes but 13 UTF-16 code units.
    const line = '{"type":"\u4e16\u754c"}';
    expect(encode(line).length).toBe(17);
    expect(line.length).toBe(13);
    expect(splitAll(encode(`${line}\n`), [], 17)).toEqual([line]);
    expect(splitAll(encode(`${line}\n`), [], 16)).toEqual([OVERSIZED_LINE]);
    // A limit of 13 must reject what the old code-unit check accepted.
    expect(splitAll(encode(`${line}\n`), [], 13)).toEqual([OVERSIZED_LINE]);
    // ASCII at exactly the limit passes; one byte over is dropped once.
    expect(splitAll(encode('{"type":"a"}\n'), [], 12)).toEqual(['{"type":"a"}']);
    expect(splitAll(encode('{"type":"a"}\n'), [], 11)).toEqual([OVERSIZED_LINE]);
  });

  it("byte limit is independent of chunking, including splits inside multibyte characters", () => {
    const line = '{"type":"\u4e16\u754c"}';
    const bytes = encode(`${line}\n{"type":"ok"}\n`);
    const everyByte = [...Array(bytes.length).keys()];
    expect(splitAll(bytes, everyByte, 17)).toEqual([line, '{"type":"ok"}']);
    expect(splitAll(bytes, everyByte, 16)).toEqual([OVERSIZED_LINE, '{"type":"ok"}']);
    expect(splitAll(bytes, [], 16)).toEqual([OVERSIZED_LINE, '{"type":"ok"}']);
  });

  it("drops an oversized final line without a newline and reports it once", () => {
    const line = '{"type":"\u4e16\u754c"}';
    expect(splitAll(encode(line), [], 16)).toEqual([OVERSIZED_LINE]);
    expect(splitAll(encode(line), [], 17)).toEqual([line]);
    const big = `{"type":"x","pad":"${"y".repeat(100)}"}`;
    expect(splitAll(encode(big), [10, 50, 90], 64)).toEqual([OVERSIZED_LINE]);
  });

  it("counts astral characters (surrogate pairs) as 4 UTF-8 bytes", () => {
    // {"type":"\u{1F642}"} is 15 UTF-8 bytes but 13 UTF-16 code units.
    const line = '{"type":"\u{1F642}"}';
    expect(encode(line).length).toBe(15);
    expect(line.length).toBe(13);
    expect(splitAll(encode(`${line}\n`), [], 15)).toEqual([line]);
    expect(splitAll(encode(`${line}\n`), [], 14)).toEqual([OVERSIZED_LINE]);
    // Fragmented inside the 4-byte sequence, exactly at the limit.
    const bytes = encode(`${line}\n`);
    const emojiStart = bytes.indexOf(0xf0);
    expect(splitAll(bytes, [emojiStart + 1, emojiStart + 2, emojiStart + 3], 15)).toEqual([line]);
    expect(splitAll(bytes, [emojiStart + 1, emojiStart + 2, emojiStart + 3], 14)).toEqual([
      OVERSIZED_LINE,
    ]);
  });

  it("strips CR, keeps a final line without a newline", () => {
    expect(splitAll(encode('{"type":"a"}\r\n{"type":"b"}'), [])).toEqual([
      '{"type":"a"}',
      '{"type":"b"}',
    ]);
  });

  it("drops an oversized line as malformed and recovers on the next one", () => {
    const big = `{"type":"x","pad":"${"y".repeat(100)}"}`;
    const lines = splitAll(encode(`${big}\n{"type":"ok"}\n`), [10, 50], 64);
    expect(lines).toHaveLength(2);
    expect(parseJsonLine(lines[0] as string).ok).toBe(false);
    expect(parseJsonLine(lines[1] as string)).toEqual({ ok: true, value: { type: "ok" } });
  });

  it("any chunking of a stream yields the same lines (property)", () => {
    const line = fc
      .array(fc.oneof(fc.string(), fc.constantFrom("é", "→", "世", "🙂", '"', "\\")), {
        maxLength: 8,
      })
      .map((parts) => JSON.stringify({ type: "t", text: parts.join("") }));
    fc.assert(
      fc.property(
        fc.array(line, { minLength: 1, maxLength: 12 }),
        fc.array(fc.nat(), { maxLength: 20 }),
        (lines, rawCuts) => {
          const bytes = encode(`${lines.join("\n")}\n`);
          const cuts = rawCuts.map((c) => c % (bytes.length + 1));
          expect(splitAll(bytes, cuts)).toEqual(lines);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("parseJsonLine", () => {
  it("reports why a line is malformed instead of throwing", () => {
    expect(parseJsonLine("not json")).toMatchObject({ ok: false, reason: "not valid JSON" });
    expect(parseJsonLine("[1,2]")).toMatchObject({ ok: false, reason: "not a JSON object" });
    expect(parseJsonLine('{"kind":"x"}')).toMatchObject({
      ok: false,
      reason: "no string `type` field",
    });
    expect(parseJsonLine('{"type":"x"}')).toEqual({ ok: true, value: { type: "x" } });
  });
});
