/**
 * `factory replay`: fold a factory's event log from scratch and compare every run's projection
 * with the stored one, with the workflow engine's `replayStore` (@agentrail/workflow).
 *
 * Read-only: the store (the one `factory up` writes, `<state dir>/factory.sqlite`) is opened
 * read-only (`openStoreReadOnly`), so it is never written, and every read sees one state of it.
 * A store a running `factory up` holds is refused, not read: `factory up` keeps SQLite's
 * exclusive lock until it stops, so no other process can read one consistent state.
 *
 * A run stream with no stored projection at all can be another writer's: a verify-only run
 * (`factory up --verify`, `factory gate run`) records catalog events through the server's
 * pass-through domain, which keeps no run projection. The workflow engine's own fold tells the
 * two apart: it builds a row only from a workflow run's events (`work_item.created` in the run's
 * stream comes first), and folds a verify-only stream to nothing. A stream the fold makes a row
 * for, with no stored row, lost its projection: a mismatch. Only the others are listed as
 * unprojected, and don't fail the check.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { EventStore } from "@agentrail/store";
import {
  memoryBlobStore,
  replayStore,
  SIMULATED,
  simpleApprovalPolicies,
  simpleBudgetPolicy,
  workflowEngine,
} from "@agentrail/workflow";
import { openStoreReadOnly, refusal, refusalMessage } from "./findings.ts";
import type { StoreRuntime } from "./ledger.ts";
import { REPLAY_EXIT, type ReplayArgs } from "./simulate-args.ts";
import { resolveDefaultStorePath } from "./store-path.ts";
import { defaultStateDir } from "./up.ts";
import { isRec } from "./util.ts";

export type Difference = { pointer: string; stored: unknown; replayed: unknown };

export interface ReplayResult {
  ok: boolean;
  /** The store that was read. */
  store: string;
  events: number;
  /** Run streams in the log. */
  runs: number;
  /** Runs whose stored projection matches the replayed one. */
  matching: number;
  /** Runs whose stored projection differs, each with its first difference. */
  differing: { runId: string; first: Difference }[];
  /** Runs with no stored projection (written without the workflow engine). */
  unprojected: string[];
  /** The list of active runs: whether it matches, and the first difference when it doesn't. */
  active: { matches: boolean; first?: Difference };
}

const escapeKey = (k: string | number) => String(k).replaceAll("~", "~0").replaceAll("/", "~1");

/** The first place two JSON values differ, depth first, keys in sorted order. */
export function firstDifference(
  stored: unknown,
  replayed: unknown,
  at = "",
): Difference | undefined {
  if (Array.isArray(stored) && Array.isArray(replayed)) {
    for (let i = 0; i < Math.max(stored.length, replayed.length); i++) {
      if (i >= stored.length || i >= replayed.length)
        return { pointer: `${at}/${i}`, stored: stored[i], replayed: replayed[i] };
      const d = firstDifference(stored[i], replayed[i], `${at}/${i}`);
      if (d) return d;
    }
    return undefined;
  }
  if (isRec(stored) && isRec(replayed)) {
    const keys = [...new Set([...Object.keys(stored), ...Object.keys(replayed)])].sort();
    for (const k of keys) {
      const d = firstDifference(stored[k], replayed[k], `${at}/${escapeKey(k)}`);
      if (d) return d;
    }
    return undefined;
  }
  return Object.is(stored, replayed) ? undefined : { pointer: at, stored, replayed };
}

/** Replays an open store. Exported for tests that hand it a store directly. */
export async function replayOpenStore(store: EventStore, display: string): Promise<ReplayResult> {
  // Only the projections are read; the policies and the blob store are never called.
  const engine = workflowEngine({
    store,
    node: "replay",
    blobs: memoryBlobStore(),
    approvals: simpleApprovalPolicies(),
    budget: simpleBudgetPolicy(),
    effectors: [],
    identity: { owner: SIMULATED.owner, agent: SIMULATED.agent },
    core: { role: "replica" },
  });
  const verdict = await replayStore(engine);
  const events = (await engine.core.history()).length;
  const { rebuilt } = await engine.core.replay();
  const rows = (isRec(rebuilt.run) ? rebuilt.run : {}) as Record<string, unknown>;

  const differing: ReplayResult["differing"] = [];
  const unprojected: string[] = [];
  for (const runId of verdict.differing) {
    const stream = `run:${runId}`;
    const stored = (await engine.core.projections(stream)).run;
    const replayed = rows[stream];
    if (
      (stored === null || stored === undefined) &&
      (replayed === null || replayed === undefined)
    ) {
      unprojected.push(runId);
      continue;
    }
    const first = firstDifference(stored, rows[stream]) ?? {
      pointer: "",
      stored,
      replayed: rows[stream],
    };
    differing.push({ runId, first });
  }

  // A stored run row with no events behind it (the replayed fold has no such stream).
  const storedRows = await store.transaction((tx) => tx.projectionRows());
  for (const { key, value } of storedRows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(key);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || parsed[0] !== "run" || typeof parsed[1] !== "string") continue;
    const stream = parsed[1];
    if (!stream.startsWith("run:") || stream in rows) continue;
    differing.push({
      runId: stream.slice(4),
      first: { pointer: "", stored: JSON.parse(value), replayed: undefined },
    });
  }

  // The active-runs list, without the runs the workflow engine never projected.
  const storedActive = (await engine.core.projections("")).active;
  const replayedActive = Array.isArray(rebuilt.active)
    ? rebuilt.active.filter((r) => typeof r !== "string" || !unprojected.includes(r))
    : rebuilt.active;
  const activeFirst = firstDifference(storedActive, replayedActive);

  return {
    ok: differing.length === 0 && activeFirst === undefined,
    store: display,
    events,
    runs: verdict.runs,
    matching: verdict.runs - verdict.differing.length,
    differing,
    unprojected: unprojected.sort(),
    active: activeFirst === undefined ? { matches: true } : { matches: false, first: activeFirst },
  };
}

const show = (v: unknown) => (v === undefined ? "(absent)" : JSON.stringify(v));

function formatReplay(r: ReplayResult): string {
  const lines: string[] = [];
  lines.push(`factory replay: ${r.store} (read-only)`);
  lines.push(
    `${r.events} event${r.events === 1 ? "" : "s"}, ${r.runs} run${r.runs === 1 ? "" : "s"}: ${r.matching} match, ${r.differing.length} differ${r.unprojected.length ? `, ${r.unprojected.length} without a stored projection` : ""}`,
  );
  for (const d of r.differing)
    lines.push(
      `  ${d.runId}  differs at ${d.first.pointer || "/"}: stored ${show(d.first.stored)}, replayed ${show(d.first.replayed)}`,
    );
  if (!r.active.matches && r.active.first)
    lines.push(
      `  active runs  differ at ${r.active.first.pointer || "/"}: stored ${show(r.active.first.stored)}, replayed ${show(r.active.first.replayed)}`,
    );
  if (r.unprojected.length > 0)
    lines.push(
      `note: ${r.unprojected.join(", ")} ${r.unprojected.length === 1 ? "has" : "have"} no stored projection: written by verify-only mode or another writer without the workflow engine, so there is nothing to compare.`,
    );
  lines.push(
    r.ok
      ? "ok: every run's stored projection matches its log."
      : "mismatch: the stored projections differ from what the log folds to.",
  );
  return `${lines.join("\n")}\n`;
}

export async function replayCommand(args: ReplayArgs, rt: StoreRuntime): Promise<number> {
  const dir = args.stateDir
    ? resolve(rt.cwd, args.stateDir)
    : defaultStateDir(resolve(rt.cwd, args.dir ?? "."));
  const path = resolveDefaultStorePath(dir);
  // Opening a store creates it; only one that already exists can be replayed.
  if (!existsSync(path)) {
    rt.err(
      `factory: no event store in ${dir}; replay reads the store \`factory up\` writes (pass --state-dir)\n`,
    );
    return REPLAY_EXIT.unreadable;
  }
  const opened = await openStoreReadOnly(rt.openStore, path);
  if (!opened.ok) {
    rt.err(refusalMessage("replay", path, opened, ", then run replay again"));
    return REPLAY_EXIT.unreadable;
  }
  let result: ReplayResult;
  try {
    result = await replayOpenStore(opened.store, path);
  } catch (error) {
    const refused = refusal(error);
    rt.err(
      refused.reason === "other"
        ? `factory: cannot replay the event store ${path}: ${String(error)}\n`
        : refusalMessage("replay", path, refused, ", then run replay again"),
    );
    return REPLAY_EXIT.unreadable;
  } finally {
    await opened.store.close();
  }
  rt.out(args.json ? `${JSON.stringify(result, null, 2)}\n` : formatReplay(result));
  return result.ok ? REPLAY_EXIT.ok : REPLAY_EXIT.mismatch;
}
