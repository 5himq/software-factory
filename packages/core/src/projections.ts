import { isDeepStrictEqual } from "node:util";
import type { EventEnvelope } from "@agentrail/contracts";
import type { EventStore, StoreTransaction } from "@agentrail/store";
import type { Json, Projections, Views } from "./domain.ts";
import { encode } from "./json.ts";

/**
 * `converts`: whether the engine may rewrite the store's rows in this transaction. Asked only
 * while a version 1 store's rows wait to be converted to this version's layout (one row per
 * projection and stream), or while a versioned projection's row waits to be folded. Converting
 * is a write, in the layout this engine's domain gives the rows, so only the engine that writes
 * the store does it: a replica's engine, or any other that may not write, leaves the rows and
 * their marker as they are, and reads those projections as if nothing had been applied to them.
 *
 * A versioned global projection (`version`, P2-F76) whose row was built at a lower version, or
 * never (a store written before the projection existed), is folded from the whole log:
 *
 * - by the writer, at the start of its next transaction (`converts`), before the transaction's
 *   work reads it, with the row and its version marker written in that transaction. A decision
 *   never reads a row missing what the log holds, and the fold runs once.
 * - by an engine that may not write, never in a read: a read folds the log in memory, and the
 *   row and marker are left as they are. A replica writes them in the transaction that ingests its
 *   next commit, which writes the replica's rows anyway (`apply`).
 */
export function projectionStore<S extends Views>(
  store: EventStore,
  definitions: Projections<S>,
  converts: (tx: StoreTransaction) => Promise<boolean> = async () => true,
) {
  const names = Object.keys(definitions) as (keyof S & string)[];
  const rowKey = (name: keyof S & string, stream: string) =>
    JSON.stringify(definitions[name].perStream ? [name, stream] : [name]);
  const initial = (name: keyof S & string): S[typeof name] =>
    structuredClone(definitions[name].initial);
  /** The global projections with a version: folded from the log when their row is older. */
  const versioned = names.filter(
    (name) => !definitions[name].perStream && definitions[name].version !== undefined,
  );
  const markerKey = (name: string) => `projection-version:${name}`;

  /** Whether `name`'s row is older than its version (or was never built): it must be folded. */
  async function stale(tx: StoreTransaction, name: keyof S & string) {
    const version = definitions[name].version;
    if (version === undefined || definitions[name].perStream) return false;
    const marked = Number((await tx.get("clock", markerKey(name))) ?? 0);
    return !(marked >= version);
  }
  /** `name` folded from the whole log, from its initial state. */
  async function fold<K extends keyof S & string>(tx: StoreTransaction, name: K): Promise<S[K]> {
    let state: S[K] = structuredClone(definitions[name].initial);
    let after: string | number = 0;
    while (true) {
      const page = await tx.historyPage(after, 256);
      for (const { position, event } of page) {
        after = position;
        if (definitions[name].appliesTo?.(event) === false) continue;
        state = definitions[name].reduce(state, event);
      }
      if (page.length < 256) break;
    }
    return JSON.parse(encode(state));
  }
  /** Writes `name`'s row folded from the log, and the version it was built at. */
  async function install(tx: StoreTransaction, name: keyof S & string) {
    await tx.put("projection", rowKey(name, ""), encode(await fold(tx, name)));
    await tx.put("clock", markerKey(name), String(definitions[name].version));
  }

  function transaction<T>(work: (tx: StoreTransaction) => Promise<T>) {
    return store.transaction(async (tx) => {
      const mayConvert = async () => !store.readOnly && (await converts(tx));
      if ((await tx.get("clock", "legacy-projections")) === "pending" && (await mayConvert())) {
        const rows = await tx.projectionRows();
        for (const { key } of rows) await tx.removeProjection(key);
        for (const { key, value } of rows) {
          if (definitions[key]?.perStream) {
            for (const [stream, row] of Object.entries(JSON.parse(value)))
              await tx.put("projection", rowKey(key, stream), encode(row));
          } else await tx.put("projection", JSON.stringify([key]), value);
        }
        await tx.put("clock", "legacy-projections", "done");
      }
      // After the layout's conversion, which would take a folded row for a version 1 one.
      if (versioned.length > 0) {
        const pending: (keyof S & string)[] = [];
        for (const name of versioned) if (await stale(tx, name)) pending.push(name);
        if (pending.length > 0 && (await mayConvert()))
          for (const name of pending) await install(tx, name);
      }
      return work(tx);
    });
  }
  async function readRow<K extends keyof S & string>(
    tx: StoreTransaction,
    name: K,
    stream: string,
  ): Promise<S[K]> {
    // A row not yet folded at its version is read as the fold, writing nothing.
    if (await stale(tx, name)) return fold(tx, name);
    const raw = await tx.get("projection", rowKey(name, stream));
    if (raw !== undefined) return JSON.parse(raw);
    if ((await tx.get("clock", "legacy-projections")) === "pending") {
      const legacy = await tx.get("projection", name);
      if (legacy !== undefined) {
        const parsed = JSON.parse(legacy);
        if (!definitions[name].perStream) return parsed;
        if (parsed && typeof parsed === "object" && Object.hasOwn(parsed, stream))
          return parsed[stream];
      }
    }
    return structuredClone(definitions[name].initial);
  }
  /** One projection's row for `stream`, as `state` gives it, with no other row read or parsed. */
  function row<K extends keyof S & string>(tx: StoreTransaction, name: K, stream: string) {
    if (!Object.hasOwn(definitions, name)) throw new Error(`unknown projection: ${name}`);
    return readRow(tx, name, stream);
  }
  async function state(tx: StoreTransaction, stream: string): Promise<S> {
    return Object.fromEntries(
      await Promise.all(names.map(async (name) => [name, await readRow(tx, name, stream)])),
    );
  }
  function affected(e: EventEnvelope) {
    return names.filter((name) => definitions[name].appliesTo?.(e) !== false);
  }
  async function apply(tx: StoreTransaction, e: EventEnvelope) {
    for (const name of affected(e)) {
      // Not folded yet (a replica's, ingesting): fold the log, `e` included, and keep it.
      if (await stale(tx, name)) {
        await install(tx, name);
        continue;
      }
      const prev = await readRow(tx, name, e.stream);
      const next = definitions[name].reduce(prev, e);
      if (next !== prev) await tx.put("projection", rowKey(name, e.stream), encode(next));
    }
  }
  async function replay(tx: StoreTransaction) {
    // Global defaults may be materialized in v1 or absent in a sparse v2 store.
    const defaults = names
      .filter((name) => !definitions[name].perStream)
      .map((name) => [rowKey(name, ""), initial(name)] as const);
    const rows = new Map<string, Json>(defaults);
    let after: string | number = 0;
    while (true) {
      const page = await tx.historyPage(after, 256);
      for (const { position, event } of page) {
        after = position;
        for (const name of affected(event)) {
          const key = rowKey(name, event.stream);
          const prev = rows.has(key) ? (rows.get(key) as S[typeof name]) : initial(name);
          const next = definitions[name].reduce(prev, event);
          if (next !== prev) rows.set(key, JSON.parse(encode(next)));
        }
      }
      if (page.length < 256) break;
    }
    const live = new Map<string, Json>(defaults);
    for (const { key, value } of await tx.projectionRows()) live.set(key, JSON.parse(value));
    // A row not yet folded at its version is what a read returns: the fold.
    for (const name of versioned)
      if (await stale(tx, name)) live.set(rowKey(name, ""), await fold(tx, name));
    const matches = isDeepStrictEqual(rows, live);
    const rebuilt: Record<string, Json> = Object.create(null);
    for (const name of names)
      rebuilt[name] = definitions[name].perStream ? Object.create(null) : initial(name);
    for (const [key, value] of rows) {
      const [name, stream] = JSON.parse(key);
      if (stream === undefined) rebuilt[name] = value;
      else (rebuilt[name] as Record<string, Json>)[stream] = value;
    }
    return { rebuilt, matches };
  }
  return { transaction, state, row, apply, replay };
}
