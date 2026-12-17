import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSessionVault, type VaultDocument } from "../src/session-vault.ts";
import { tempDirs } from "./support.ts";

const temps = tempDirs();
afterEach(() => temps.clean());

function doc(id: string, text: string, extra: Partial<VaultDocument> = {}): VaultDocument {
  return { id, source: "pty", title: id, text, updatedAt: "2026-12-01T00:00:00.000Z", ...extra };
}

function setup(options: Partial<Parameters<typeof createSessionVault>[0]> = {}) {
  const stateDir = options.stateDir ?? temps.make();
  const vault = createSessionVault({ stateDir, ...options });
  const ids = (q: string, more = {}) => vault.search({ q, ...more }).hits.map((hit) => hit.id);
  return { vault, stateDir, ids, file: join(stateDir, "vault-index.json") };
}

describe("session vault", () => {
  it("finds documents that contain every word, best match first", () => {
    const { vault, ids } = setup();
    const filler = "unrelated words about something else entirely ".repeat(20);
    vault.indexDocument(doc("passing", `${filler} the flaky login test ${filler}`));
    vault.indexDocument(doc("focused", "Flaky login test. The login test is flaky on retry."));
    vault.indexDocument(doc("titled", "a test that fails", { title: "Flaky login" }));
    vault.indexDocument(doc("partial", "login page"));
    expect(ids("flaky LOGIN test")).toEqual(["titled", "focused", "passing"]);
    expect(ids("login").sort()).toEqual(["focused", "partial", "passing", "titled"]);
    for (const q of ["flaky checkout", "", "  !? "]) expect(ids(q)).toEqual([]);
  });

  it("replaces and removes documents", () => {
    const { vault, ids } = setup();
    vault.indexDocument(doc("a", "first version"));
    vault.indexDocument(doc("a", "second version"));
    expect([vault.size, ids("first"), ids("second")]).toEqual([1, [], ["a"]]);
    expect([vault.removeDocument("a"), vault.removeDocument("a")]).toEqual([true, false]);
    expect([vault.size, ids("second")]).toEqual([0, []]);
  });

  it("shows the part of the text with the most matched words, marked", () => {
    const { vault } = setup();
    const text = `${"login ".repeat(5)}${"lorem ipsum ".repeat(60)}the Login\n\ttoken expired early ${"dolor sit ".repeat(60)}`;
    vault.indexDocument(doc("a", text, { sessionId: "s_1", harness: "agent" }));
    const [hit] = vault.search({ q: "expired login" }).hits;
    expect(hit?.snippet).toContain("the **Login** token **expired** early");
    expect(hit?.snippet).toMatch(/^….*…$/);
    expect(hit?.snippet.length).toBeLessThan(230);
    expect(hit).toMatchObject({ id: "a", source: "pty", sessionId: "s_1", harness: "agent" });
    expect(hit).not.toHaveProperty("text");

    vault.indexDocument(doc("b", "short body", { title: "Only here" }));
    expect(vault.search({ q: "only" }).hits[0]?.snippet).toBe("short body");
  });

  it("filters by harness and repository", () => {
    const { vault, ids } = setup();
    vault.indexDocument(doc("a", "deploy", { harness: "one", repo: "/r/a" }));
    vault.indexDocument(doc("b", "deploy", { harness: "two", repo: "/r/a" }));
    vault.indexDocument(doc("c", "deploy", { harness: "two", repo: "/r/b" }));
    expect(ids("deploy", { harness: "two" })).toEqual(["b", "c"]);
    expect(ids("deploy", { harness: "two", repo: "/r/b" })).toEqual(["c"]);
    expect(ids("deploy", { repo: "/r" })).toEqual([]);
  });

  it("pages through every result once", () => {
    const { vault } = setup();
    for (let i = 0; i < 25; i++) {
      vault.indexDocument(doc(`d${String(i).padStart(2, "0")}`, "same words here"));
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = vault.search({ q: "words", limit: 10, ...(cursor ? { cursor } : {}) });
      seen.push(...page.hits.map((hit) => hit.id));
      cursor = page.next;
      pages++;
    } while (cursor && pages < 10);
    expect([pages, seen.length, new Set(seen).size]).toEqual([3, 25, 25]);

    const { next } = vault.search({ q: "words", limit: 10 });
    for (const bad of [
      { q: "words", cursor: "junk" },
      { q: "same", cursor: next as string },
    ]) {
      expect(vault.search(bad)).toEqual({ hits: [] });
    }
  });

  it("keeps the index across restarts in a private file, and clears it", () => {
    const { vault, stateDir, file } = setup();
    vault.indexDocument(doc("a", "remember the migration", { runId: "r_1", source: "run" }));
    vault.flush();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const next = setup({ stateDir });
    expect(next.vault.search({ q: "migration" }).hits[0]).toMatchObject({ id: "a", runId: "r_1" });
    next.vault.clear();
    expect(readFileSync(file, "utf8")).not.toContain("migration");
    expect(setup({ stateDir }).vault.size).toBe(0);

    writeFileSync(file, "not json");
    expect(setup({ stateDir }).vault.size).toBe(0);
  });

  it("never indexes or stores a credential", () => {
    const { vault, file, ids } = setup({
      redact: (text) => text.replaceAll("hunter2-test", "[redacted]"),
    });
    const token = `ghp_${"a1".repeat(18)}`;
    // Colors inside the token would hide it from a check of the raw output.
    const printed = `export T=${token.slice(0, 10)}\u001b[0m${token.slice(10)} pass hunter2-test ok`;
    vault.indexDocument(doc("a", printed, { title: `use ${token}` }));
    vault.flush();
    const stored = readFileSync(file, "utf8");
    expect(stored).not.toContain(token);
    expect(stored).not.toContain("hunter2-test");
    expect([ids(token), ids("ok")]).toEqual([[], ["a"]]);
  });

  it("redacts credentials before truncating scanned file titles", () => {
    const customSecret = "super-secret-value-12345";
    const { vault, file, ids } = setup({
      redact: (text) => text.replaceAll(customSecret, "[redacted]"),
    });
    const dir = temps.make();
    const jwt = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "eyJzdWIiOiJ1c2VyXzQyIiwiZW1haWwiOiJwcml2YXRlQGV4YW1wbGUuY29tIn0",
      "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    ].join(".");
    const ghp = `ghp_${"a1".repeat(18)}`;

    writeFileSync(join(dir, "jwt.log"), `Authorization: Bearer ${jwt}\nmarker alpha\n`);
    writeFileSync(join(dir, "ghp.log"), `${"prefix ".repeat(14)}token=${ghp}\nmarker beta\n`);
    writeFileSync(join(dir, "custom.log"), `${"x".repeat(105)} ${customSecret}\nmarker gamma\n`);

    expect(vault.scanDirectory(dir)).toEqual({ indexed: 3, unchanged: 0, removed: 0 });
    vault.flush();

    const stored = readFileSync(file, "utf8");
    expect(stored).not.toContain("eyJzdWIiOiJ1c2VyXzQy");
    expect(stored).not.toContain("ghp_a1a1");
    expect(stored).not.toContain("super-sec");
    expect(ids("marker")).toHaveLength(3);
    for (const hit of vault.search({ q: "marker" }).hits) {
      expect(hit.title).toContain("[redacted]");
    }
  });

  it("bounds each document and the whole index", () => {
    const { vault, ids } = setup({ maxDocumentChars: 400, maxTotalChars: 1_000 });
    vault.indexDocument(doc("long", `start ${"x ".repeat(5_000)} finish`));
    expect([ids("start"), ids("finish")]).toEqual([["long"], ["long"]]);
    vault.indexDocument(doc("new", "n ".repeat(200), { updatedAt: "2026-12-03T00:00:00.000Z" }));
    vault.indexDocument(doc("mid", "m ".repeat(200), { updatedAt: "2026-12-02T00:00:00.000Z" }));
    expect([ids("start"), ids("n"), ids("m")]).toEqual([[], ["new"], ["mid"]]);
  });

  it("indexes a directory of transcripts, and keeps up with it", () => {
    const { vault, ids } = setup();
    const dir = temps.make();
    mkdirSync(join(dir, "nested"));
    const lines = [
      { type: "user", cwd: "/work/app", message: { role: "user", content: "Fix the checkout" } },
      { type: "assistant", message: { content: [{ type: "text", text: "Found a rounding bug" }] } },
    ];
    const session = join(dir, "nested", "session.jsonl");
    writeFileSync(session, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n{"torn`);
    writeFileSync(join(dir, "notes.log"), "\u001b[31mdeploy failed\u001b[0m\n");
    writeFileSync(join(dir, "image.png"), "deploy");
    const outside = join(temps.make(), "outside.log");
    writeFileSync(outside, "deploy secrets");
    symlinkSync(outside, join(dir, "link.log"));

    expect(vault.scanDirectory(dir, { harness: "agent" })).toEqual({
      indexed: 2,
      unchanged: 0,
      removed: 0,
    });
    expect(vault.search({ q: "rounding" }).hits[0]).toMatchObject({
      title: "Fix the checkout",
      source: "run",
      harness: "agent",
      repo: "/work/app",
    });
    expect(ids("deploy")).toHaveLength(1);
    expect(ids("assistant")).toEqual([]);

    expect(vault.scanDirectory(dir)).toEqual({ indexed: 0, unchanged: 2, removed: 0 });
    writeFileSync(join(dir, "notes.log"), "deploy succeeded\n");
    utimesSync(join(dir, "notes.log"), new Date(), new Date(Date.now() + 5_000));
    rmSync(session);
    expect(vault.scanDirectory(dir)).toEqual({ indexed: 1, unchanged: 0, removed: 1 });
    expect([ids("rounding"), ids("succeeded").length]).toEqual([[], 1]);
  });
});
