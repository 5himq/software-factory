import { describe, expect, it } from "vitest";
import { createRingBuffer } from "../src/ring-buffer.ts";

describe("ring buffer", () => {
  it("keeps everything within its limits and counts lines and bytes", () => {
    const ring = createRingBuffer();
    ring.append("one\ntwo\n");
    ring.append("thr");
    ring.append("ee é");
    expect(ring.snapshot()).toBe("one\ntwo\nthree é");
    expect(ring.lineCount).toBe(3);
    expect(ring.byteLength).toBe(Buffer.byteLength("one\ntwo\nthree é"));
  });

  it("drops the oldest lines over maxLines", () => {
    const ring = createRingBuffer({ maxLines: 3 });
    for (let i = 1; i <= 10; i++) ring.append(`line ${i}\n`);
    expect(ring.snapshot()).toBe("line 8\nline 9\nline 10\n");
    ring.append("partial");
    expect(ring.snapshot()).toBe("line 9\nline 10\npartial");
    expect(ring.lineCount).toBe(3);
  });

  it("drops the oldest bytes over maxBytes, from a line start when there is one", () => {
    const ring = createRingBuffer({ maxBytes: 10 });
    ring.append("aaaa\nbbbb\ncccc\n");
    expect(ring.snapshot()).toBe("bbbb\ncccc\n");
    expect(ring.byteLength).toBe(10);
  });

  it("stays bounded on one endless line and across chunk boundaries", () => {
    const ring = createRingBuffer({ maxBytes: 50_000 });
    let all = "";
    for (let i = 0; i < 200; i++) {
      const piece = `${i}😀é`.repeat(97);
      all += piece;
      ring.append(piece);
      expect(ring.byteLength).toBeLessThanOrEqual(50_000);
    }
    const kept = ring.snapshot();
    expect(all.endsWith(kept)).toBe(true);
    expect(Buffer.byteLength(kept)).toBe(ring.byteLength);
    expect(ring.byteLength).toBeGreaterThan(49_990);
    expect(kept).not.toContain("�");
  });

  it("joins a UTF-8 character split between byte chunks", () => {
    const ring = createRingBuffer();
    const bytes = Buffer.from("a😀b");
    for (const byte of bytes) ring.append(Uint8Array.of(byte));
    expect(ring.snapshot()).toBe("a😀b");
  });

  it("never cuts a character in half when trimming", () => {
    for (let maxBytes = 1; maxBytes <= 9; maxBytes++) {
      const ring = createRingBuffer({ maxBytes });
      ring.append("😀😀😀");
      expect(ring.snapshot()).toBe("😀".repeat(Math.floor(maxBytes / 4)));
    }
  });

  it("returns the last lines, across chunks", () => {
    const ring = createRingBuffer();
    for (let i = 0; i < 5_000; i++) ring.append(`line ${i}\n`);
    expect(ring.tail(2)).toBe("line 4998\nline 4999\n");
    ring.append("prompt> ");
    expect(ring.tail(2)).toBe("line 4999\nprompt> ");
    expect(ring.tail(0)).toBe("");
    expect(ring.tail(1_000_000)).toBe(ring.snapshot());
    expect(ring.tail(3_000).split("\n")).toHaveLength(3_000);
  });

  it("clears, and rejects limits that make no sense", () => {
    const ring = createRingBuffer();
    ring.append("text\n");
    ring.clear();
    expect([ring.snapshot(), ring.byteLength, ring.lineCount]).toEqual(["", 0, 0]);
    expect(() => createRingBuffer({ maxLines: 0 })).toThrow();
    expect(() => createRingBuffer({ maxBytes: -1 })).toThrow();
  });
});
