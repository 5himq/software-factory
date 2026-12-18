/**
 * `engine.projection(name, stream)`: one projection's row, read alone. It answers what
 * `(await engine.projections(stream))[name]` answers, by the same rules for a row not yet folded
 * and for a version 1 store's layout, and it reads and parses no other projection's row.
 */
import type { EventStore } from "@agentrail/store";
import { describe, expect, it } from "vitest";
import { type Domain, engine, type Json } from "../src/index.ts";
import { add, coordinator, MINI, notes, replica, sync } from "./notes.ts";
import { backends, withStores } from "./stores.ts";

const TIMEOUT = 30_000;
const RESULTS = JSON.stringify(["results"]);

/** The notes domain with a versioned global `count` of the notes added. */
const counting = {
  ...notes,
  projections: {
    ...notes.projections,
    count: {
      version: 1,
      initial: 0,
      reduce: (n: number, e: { type: string }) => (e.type === "note.added" ? n + 1 : n),
    },
  },
} as unknown as Domain<
  Parameters<typeof notes.decide>[0]["body"],
  { notes: string[]; results: Json[]; count: number }
>;

const rows = (store: EventStore) => store.transaction((tx) => tx.projectionRows());

for (const backend of backends) {
  describe(`one projection's row on ${backend}`, () => {
    it(
      "is what projections() gives for it: a stream's row, a global row, and a stream with no row",
      () =>
        withStores(backend, async (open) => {
          const store = await open();
          try {
            const app = coordinator(store, () => 1000);
            for (const text of ["a", "b"]) await app.handle(add(`k-${text}`, text));
            await app.handle(add("k-r", "", { body: { op: "result", key: "x", result: 7 } }));

            const all = await app.projections("board");
            expect(all).toEqual({ notes: ["a", "b"], results: [{ key: "x", result: 7 }] });
            expect(await app.projection("notes", "board")).toEqual(all.notes);
            expect(await app.projection("results", "board")).toEqual(all.results);
            // A stream nothing was written to: the initial state, and a copy of it each time.
            const empty = await app.projection("notes", "elsewhere");
            expect(empty).toEqual([]);
            empty.push("mine");
            expect(await app.projection("notes", "elsewhere")).toEqual([]);
            // A read writes nothing.
            const before = await rows(store);
            await app.projection("notes", "board");
            expect(await rows(store)).toEqual(before);
          } finally {
            await store.close();
          }
        }),
      TIMEOUT,
    );

    it(
      "reads and parses no other projection's row",
      () =>
        withStores(backend, async (open) => {
          const store = await open();
          try {
            const app = coordinator(store, () => 1000);
            await app.handle(add("k-a", "a"));
            // A `results` row nothing can parse: reading every row fails on it.
            await store.transaction((tx) => tx.put("projection", RESULTS, "{not json"));
            await expect(app.projections("board")).rejects.toThrow();
            expect(await app.projection("notes", "board")).toEqual(["a"]);
          } finally {
            await store.close();
          }
        }),
      TIMEOUT,
    );

    it(
      "refuses a name the domain has no projection for",
      () =>
        withStores(backend, async (open) => {
          const store = await open();
          try {
            const app = coordinator(store, () => 1000);
            await expect(app.projection("nope" as never, "board")).rejects.toThrow(
              "unknown projection: nope",
            );
          } finally {
            await store.close();
          }
        }),
      TIMEOUT,
    );

    it(
      "folds a versioned projection never built: installed by the writer, in memory on a replica",
      () =>
        withStores(backend, async (openSource) =>
          withStores(backend, async (openCopy) => {
            const source = await openSource();
            const copy = await openCopy();
            try {
              const clock = () => 1000;
              // Engines whose domain has no `count` write and copy two notes.
              const old = coordinator(source, clock);
              for (const text of ["a", "b"]) await old.handle(add(`k-${text}`, text));
              await sync(old, await replica(copy, clock));

              // The replica's next version reads the fold and writes nothing.
              const upgraded = engine(copy, "copy", counting, clock, { role: "replica" });
              const before = await rows(copy);
              expect(await upgraded.projection("count", "")).toBe(2);
              expect(await upgraded.projection("notes", "board")).toEqual(["a", "b"]);
              expect(await rows(copy)).toEqual(before);

              // The writer's next version installs the row in the transaction that reads it.
              const writer = engine(source, "writer", counting, clock, { identity: MINI });
              expect(await writer.projection("count", "")).toBe(2);
              expect(
                await source.transaction((tx) => tx.get("projection", JSON.stringify(["count"]))),
              ).toBe("2");
            } finally {
              await copy.close();
              await source.close();
            }
          }),
        ),
      TIMEOUT,
    );

    it(
      "reads a version 1 store's rows on an engine that may not convert them",
      () =>
        withStores(backend, async (open) => {
          const store = await open();
          try {
            // Version 1's layout: one row per projection, a per-stream one keyed by stream.
            await store.transaction(async (tx) => {
              await tx.put("clock", "legacy-projections", "pending");
              await tx.put("projection", "notes", JSON.stringify({ board: ["a"] }));
              await tx.put("projection", "results", JSON.stringify([7]));
            });
            const copy = engine(store, "copy", notes, () => 1000, { role: "replica" });
            const before = await rows(store);
            expect(await copy.projection("notes", "board")).toEqual(["a"]);
            expect(await copy.projection("notes", "elsewhere")).toEqual([]);
            expect(await copy.projection("results", "")).toEqual([7]);
            expect(await copy.projections("board")).toEqual({ notes: ["a"], results: [7] });
            expect(await rows(store)).toEqual(before);
          } finally {
            await store.close();
          }
        }),
      TIMEOUT,
    );
  });
}
