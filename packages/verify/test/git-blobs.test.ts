/** `readBlobs`: many blobs from one `git cat-file --batch` process (#261). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv, readBlobs } from "../src/index.ts";
import { type FixtureRepo, fixtureRepo } from "./support.ts";

let repo: FixtureRepo;
beforeEach(async () => {
  repo = await fixtureRepo();
});
afterEach(() => repo.dispose());

const files = {
  "a/with-newline.yaml": "kind: Gate\n",
  "a/no-newline.txt": "no newline at the end",
  "a/empty": "",
  "a/binary.bin": "\u0000\u0001\n\n\u00ff blob 12\n",
  "a/large.txt": "0123456789abcdef\n".repeat(20_000),
};

/** `ls-tree --long` rows for `path`: what the callers hand to `readBlobs`. */
async function listed(path: string) {
  const out = await repo.git(["ls-tree", "-r", "-z", "--long", "HEAD", "--", path]);
  return out
    .split("\0")
    .filter(Boolean)
    .map((row) => {
      const [, , oid, size] = row.slice(0, row.indexOf("\t")).split(/\s+/);
      return { path: row.slice(row.indexOf("\t") + 1), oid: oid as string, size: Number(size) };
    });
}

const read = (blobs: { oid: string; size: number }[]) =>
  readBlobs(repo.dir, blobs, { env: isolatedGitEnv(), signal: AbortSignal.timeout(30_000) });

describe("readBlobs", () => {
  it("returns each blob's exact bytes, in the order asked", async () => {
    await repo.commit(files);
    const rows = (await listed("a")).reverse();
    const blobs = await read(rows);
    expect(rows).toHaveLength(Object.keys(files).length);
    for (const [i, row] of rows.entries())
      expect(blobs[i]?.toString("utf8")).toBe(files[row.path as keyof typeof files]);
  });

  it("starts no process for an empty list", async () => {
    expect(await readBlobs("/no/such/repository", [], { env: isolatedGitEnv() })).toEqual([]);
  });

  it("refuses an object that is missing, isn't a blob or has another size", async () => {
    await repo.commit(files);
    const [row] = await listed("a/with-newline.yaml");
    if (!row) throw new Error("fixture has no file");
    const tree = (await repo.git(["rev-parse", "HEAD:a"])).trim();
    await expect(read([{ oid: "0".repeat(40), size: 1 }])).rejects.toThrow();
    await expect(read([{ oid: tree, size: row.size }])).rejects.toThrow();
    await expect(read([{ oid: row.oid, size: row.size + 1 }])).rejects.toThrow();
    await expect(read([row, { oid: "0".repeat(40), size: 0 }])).rejects.toThrow();
  });

  it("sends only object ids to git", async () => {
    await repo.commit(files);
    for (const oid of ["HEAD:a/empty", "HEAD", "--batch-all-objects", `${"a".repeat(40)}\nHEAD`])
      await expect(read([{ oid, size: 0 }])).rejects.toThrow("not a git blob entry");
  });

  it("stops when the signal aborts", async () => {
    await repo.commit(files);
    const rows = await listed("a");
    await expect(
      readBlobs(repo.dir, rows, { env: isolatedGitEnv(), signal: AbortSignal.abort() }),
    ).rejects.toThrow();
  });
});
