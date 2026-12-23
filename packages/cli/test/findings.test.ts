/**
 * `factory findings` (P2-11): its arguments, its window, and the report from a ledger file and
 * from the event store `factory up` writes. The report itself is @agentrail/ledger's, and its
 * golden files are there (packages/ledger/test/findings-golden).
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite, type SqliteOpenOptions } from "@agentrail/store";
import { afterEach, describe, expect, it } from "vitest";
import { sqliteOpen } from "../../core/test/stores.ts";
import { parseArgs } from "../src/args.ts";
import { findingsWindow, refusal } from "../src/findings.ts";
import { parseFindingsArgs, parseSince } from "../src/findings-args.ts";
import { ledgerImport, openLog } from "../src/ledger.ts";
import { runAsync } from "../src/main.ts";

const repoRoot = join(import.meta.dirname, "../../../");
const exampleLedger = join(repoRoot, "examples/ledger/ledger.jsonl");
/** A golden file as the renderer writes it (Biome formats the JSON ones). */
const golden = (name: string) => {
  const text = readFileSync(join(repoRoot, "packages/ledger/test/findings-golden", name), "utf8");
  return name.endsWith(".json") ? `${JSON.stringify(JSON.parse(text), null, 2)}\n` : text;
};

const openStore = (path: string, options?: SqliteOpenOptions) =>
  openSqlite(sqliteOpen, path, options);
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "factory-findings-test-"));
  dirs.push(dir);
  return dir;
}

const findings = (cwd: string, ...flags: string[]) =>
  runAsync(["findings", ...flags], {
    cwd,
    openStore,
    now: () => Date.parse("2026-11-25T00:00:00Z"),
  });

describe("factory findings arguments", () => {
  it("defaults to the last seven days, as Markdown, from the state directory", () => {
    expect(parseFindingsArgs([])).toEqual({
      ok: true,
      args: {
        since: { kind: "duration", ms: 7 * 86_400_000, text: "7d" },
        until: undefined,
        ledger: undefined,
        stateDir: undefined,
        json: false,
      },
    });
    expect(parseArgs(["findings", "--json"])).toMatchObject({
      command: "findings",
      args: { json: true },
    });
  });

  it("takes durations in hours, days and weeks, and dates", () => {
    expect(parseSince("36h")).toEqual({ kind: "duration", ms: 36 * 3_600_000, text: "36h" });
    expect(parseSince("2w")).toEqual({ kind: "duration", ms: 14 * 86_400_000, text: "2w" });
    expect(parseSince("2026-11-01")).toEqual({ kind: "time", at: "2026-11-01T00:00:00.000Z" });
    expect(parseSince("2026-11-01T12:00:00+02:00")).toEqual({
      kind: "time",
      at: "2026-11-01T10:00:00.000Z",
    });
    expect(parseSince("2024-02-29")).toEqual({ kind: "time", at: "2024-02-29T00:00:00.000Z" });
    for (const bad of [
      "0d",
      "7",
      "7m",
      "-7d",
      "1.5d",
      "yesterday",
      "2026-13-45",
      "2026-02-29",
      "2026-02-30",
      "2026-04-31",
      "2026-01-01T24:00:00Z",
    ])
      expect(parseSince(bad), bad).toBeUndefined();
  });

  it("rejects bad options", () => {
    const message = (argv: string[]) => {
      const p = parseFindingsArgs(argv);
      return p !== "help" && !p.ok ? p.message : undefined;
    };
    expect(message(["--since", "soon"])).toMatch(/--since needs/);
    expect(message(["--since"])).toMatch(/--since needs/);
    expect(message(["--until", "7d"])).toMatch(/--until needs/);
    expect(message(["--json=yes"])).toBe("--json takes no value");
    expect(message(["--ledger", "a.jsonl", "--state-dir", "s"])).toMatch(/together/);
    expect(message(["--top"])).toBe("unknown option: --top");
    expect(message(["extra"])).toBe("unexpected argument: extra");
    expect(parseFindingsArgs(["--help"])).toBe("help");
    expect(parseArgs(["findings", "--since", "soon"])).toMatchObject({ command: "error" });
  });

  it("puts the window's end at --until, or now", () => {
    const since = { kind: "duration" as const, ms: 86_400_000, text: "1d" };
    expect(findingsWindow({ since, until: undefined }, Date.parse("2026-11-25T06:00:00Z"))).toEqual(
      {
        ok: true,
        window: { from: "2026-11-24T06:00:00.000Z", to: "2026-11-25T06:00:00.000Z" },
      },
    );
    expect(
      findingsWindow(
        {
          since: { kind: "time", at: "2026-11-26T00:00:00.000Z" },
          until: "2026-11-25T00:00:00.000Z",
        },
        0,
      ),
    ).toMatchObject({ ok: false });
  });
});

describe("factory findings on a ledger file", () => {
  it("prints the golden Markdown and JSON for the example ledger", async () => {
    const md = await findings(repoRoot, "--ledger", exampleLedger, "--until", "2026-11-25");
    expect(md).toEqual({ code: 0, stdout: golden("example.md"), stderr: "" });
    const json = await findings(repoRoot, "--ledger", exampleLedger, "--json");
    expect(json).toEqual({ code: 0, stdout: golden("example.json"), stderr: "" });
  });

  it("an empty ledger gives one line", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "empty.jsonl"), "");
    const out = await findings(dir, "--ledger", "empty.jsonl", "--since", "2d");
    expect(out).toEqual({
      code: 0,
      stdout:
        "No findings: the ledger has no entries from 2026-11-23T00:00:00.000Z to 2026-11-25T00:00:00.000Z.\n",
      stderr: "",
    });
  });

  it("a shorter window leaves the revert out", async () => {
    const out = await findings(repoRoot, "--ledger", exampleLedger, "--since", "3d");
    expect(out.code).toBe(0);
    // Only le_8f2c finished in the last three days (2026-11-22 to 2026-11-25), and it trips nothing.
    expect(out.stdout).toBe(
      "No findings in 1 ledger entry from 2026-11-22T00:00:00.000Z to 2026-11-25T00:00:00.000Z.\n",
    );
  });

  it("reports bad lines and fails when nothing could be read", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "bad.jsonl"), "{not json\n");
    const bad = await findings(dir, "--ledger", "bad.jsonl");
    expect(bad.code).toBe(1);
    expect(bad.stderr).toMatch(/bad\.jsonl:1:/);
    expect(bad.stderr).toMatch(/no ledger entries could be read/);
    const missing = await findings(dir, "--ledger", "missing.jsonl");
    expect(missing).toEqual({
      code: 1,
      stdout: "",
      stderr: "factory: cannot read missing.jsonl\n",
    });
  });

  it("an empty window is a usage error", async () => {
    const out = await findings(repoRoot, "--ledger", exampleLedger, "--since", "2026-12-01");
    expect(out.code).toBe(2);
    expect(out.stderr).toMatch(/--since must come before --until/);
  });
});

/** A state directory holding the example ledger, as `factory up` keeps it. */
async function exampleStore(dir: string): Promise<string> {
  const stateDir = join(dir, "state");
  let imported = "";
  const code = await ledgerImport(
    { file: exampleLedger, stateDir, json: false },
    { openStore, cwd: dir, out: (t) => (imported += t), err: () => {} },
  );
  expect(code).toBe(0);
  expect(imported).toMatch(/6 added/);
  return stateDir;
}

const refusedHeld = (path: string) =>
  `factory: the event store ${path} is held by a running \`factory up\`, so findings can't read it consistently; stop \`factory up\`, or pass --ledger <file> with an exported ledger (\`factory gate run --ledger-out\`)\n`;

describe("factory findings on the event store", () => {
  it("reads the ledger `factory up` keeps, read-only, when no `factory up` holds it", async () => {
    const dir = tempDir();
    const stateDir = await exampleStore(dir);
    const db = join(stateDir, "factory.sqlite");
    const before = readFileSync(db);

    const md = await findings(dir, "--state-dir", "state", "--until", "2026-11-25");
    expect(md).toEqual({ code: 0, stdout: golden("example.md"), stderr: "" });
    const json = await findings(dir, "--state-dir", "state", "--json");
    expect(json).toEqual({ code: 0, stdout: golden("example.json"), stderr: "" });
    // Opened read-only: the store file is unchanged, and no journal was left behind.
    expect(readFileSync(db).equals(before)).toBe(true);
    expect(existsSync(`${db}-journal`)).toBe(false);
  });

  it("fails without creating a store where there is none", async () => {
    const dir = tempDir();
    const out = await findings(dir, "--state-dir", "nowhere");
    expect(out.code).toBe(1);
    expect(out.stderr).toMatch(/no event store in .*nowhere/);
    expect(existsSync(join(dir, "nowhere"))).toBe(false);
  });

  it("refuses a store that a running `factory up` holds, with no partial report", async () => {
    const dir = tempDir();
    const stateDir = await exampleStore(dir);
    const db = join(stateDir, "factory.sqlite");
    // `factory up` keeps the store open, with SQLite's exclusive lock, until it stops.
    const quiet = { openStore, cwd: dir, out: () => {}, err: () => {} };
    const log = await openLog(quiet, stateDir);
    try {
      for (const flags of [["--until", "2026-11-25"], ["--json"]]) {
        const out = await findings(dir, "--state-dir", "state", ...flags);
        expect(out).toEqual({ code: 1, stdout: "", stderr: refusedHeld(db) });
      }
      // The refusal didn't disturb the holder: it still reads and writes its store.
      await log.store.transaction((tx) => tx.put("projection", "findings-test", "{}"));
    } finally {
      await log.close();
    }
    // Once it stops, the same command reads the store.
    const md = await findings(dir, "--state-dir", "state", "--until", "2026-11-25");
    expect(md.stdout).toBe(golden("example.md"));
  });

  it("refuses a store with an unfinished write, or reads its last committed state", async () => {
    const dir = tempDir();
    const stateDir = await exampleStore(dir);
    const db = join(stateDir, "factory.sqlite");
    // What a `factory up` killed in the middle of a write leaves on disk: the database file and
    // its hot journal, copied while a large transaction is open.
    const crashed = join(dir, "crashed");
    mkdirSync(crashed);
    const copy = join(crashed, "factory.sqlite");
    const store = await openStore(db);
    try {
      await store.transaction(async (tx) => {
        for (let i = 0; i < 2000; i++) await tx.put("clock", `filler-${i}`, "x".repeat(4000));
        copyFileSync(db, copy);
        copyFileSync(`${db}-journal`, `${copy}-journal`);
        throw new Error("rolled back");
      });
    } catch (error) {
      expect(String(error)).toMatch(/rolled back/);
    } finally {
      await store.close();
    }
    const files = [readFileSync(copy), readFileSync(`${copy}-journal`)];

    const out = await findings(dir, "--state-dir", "crashed", "--until", "2026-11-25");
    // node:sqlite refuses a hot journal on a read-only connection (SQLITE_READONLY_ROLLBACK).
    // bun:sqlite's build reads the last committed state, without rolling the journal back.
    if (out.code === 0) expect(out).toEqual({ code: 0, stdout: golden("example.md"), stderr: "" });
    else
      expect(out).toEqual({
        code: 1,
        stdout: "",
        stderr: `factory: the event store ${copy} has an unfinished write from a \`factory up\` that stopped; start \`factory up\` once to recover it, or pass --ledger <file> with an exported ledger (\`factory gate run --ledger-out\`)\n`,
      });
    // Nothing was written either way.
    expect(readFileSync(copy).equals(files[0] as Buffer)).toBe(true);
    expect(readFileSync(`${copy}-journal`).equals(files[1] as Buffer)).toBe(true);
  });

  it("refuses a store an older `factory up` wrote, which only a writer can upgrade", async () => {
    const dir = tempDir();
    const stateDir = join(dir, "state");
    mkdirSync(stateDir);
    const db = join(stateDir, "factory.sqlite");
    // The first schema (version 1, before the queue's `ordinal`), which the store's open migrates.
    await (await openStore(db)).close();
    const raw = sqliteOpen(db);
    for (const statement of [
      "drop index sf_due",
      "drop index sf_ordinal",
      "alter table sf_queue drop column ordinal",
      "create index sf_due on sf_queue (kind, done, due, key)",
      "update sf_version set version = 1",
    ])
      raw.prepare(statement).run([]);
    raw.close();
    const before = readFileSync(db);

    const out = await findings(dir, "--state-dir", "state");
    expect(out).toEqual({
      code: 1,
      stdout: "",
      stderr: `factory: the event store ${db} was written by an older \`factory up\` and must be upgraded before findings can read it; start \`factory up\` once, or pass --ledger <file> with an exported ledger (\`factory gate run --ledger-out\`)\n`,
    });
    expect(readFileSync(db).equals(before)).toBe(true);
  });
});

describe("refusal", () => {
  it("sorts both drivers' errors by SQLite result code", () => {
    // bun:sqlite names the code; node:sqlite gives the (extended) number.
    expect(refusal({ code: "SQLITE_BUSY" }).reason).toBe("held");
    expect(refusal({ code: "ERR_SQLITE_ERROR", errcode: 5 }).reason).toBe("held");
    expect(refusal({ code: "ERR_SQLITE_ERROR", errcode: 517 }).reason).toBe("held");
    expect(refusal({ code: "SQLITE_READONLY_ROLLBACK" }).reason).toBe("unfinished");
    expect(refusal({ code: "ERR_SQLITE_ERROR", errcode: 776 }).reason).toBe("unfinished");
    expect(refusal({ code: "SQLITE_READONLY" }).reason).toBe("outdated");
    expect(refusal({ code: "ERR_SQLITE_ERROR", errcode: 8 }).reason).toBe("outdated");
    expect(refusal({ code: "SQLITE_NOTADB" }).reason).toBe("other");
    expect(refusal(new Error("database is locked")).reason).toBe("other");
  });
});
