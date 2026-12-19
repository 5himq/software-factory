import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { EventEnvelope, Sha256 } from "@agentrail/contracts";
import {
  type CommitRef,
  type CoordinatorAuthority,
  type Domain,
  type Json,
  type LogCommit,
  orderedCommits,
  replayPrefix,
  requireFullStore,
  sameTip,
  storedRole,
  type Views,
  verifyJournal,
} from "@agentrail/core";
import type { EventStore, StoreTransaction } from "@agentrail/store";
import type { BlobReferences } from "@agentrail/workflow";
import { syncPath } from "./fs-sync.ts";
export type OrphanArchive = {
  id: string;
  authority: CoordinatorAuthority;
  adopted: CommitRef;
  end: CommitRef;
  exported: number;
  path: string;
  tombstones: EventEnvelope[];
  blobs: Sha256[];
};
export async function orphansIn(tx: StoreTransaction): Promise<OrphanArchive[]> {
  if (!tx.entries) throw new Error("store cannot enumerate quarantines");
  return (await tx.entries("orphan")).map((r) => JSON.parse(r.value));
}
export const listOrphans = (store: EventStore) => store.transaction(orphansIn);

/** Export under the same barrier as reset and replay. An interrupted SQL transaction retains the original prefix and tail. */
export function quarantineOrphans<C extends Json, S extends Views>(o: {
  store: EventStore;
  domain: Domain<C, S>;
  dir: string;
  adopted: CommitRef;
  blobRefs: BlobReferences;
  pin: (hashes: readonly Sha256[]) => Promise<void>;
  clock?: () => number;
}) {
  return o.store.transaction(async (tx) => {
    await requireFullStore(tx);
    const stored = await storedRole(tx);
    if (stored?.role !== "replica" || !tx.resetReplica) throw new Error("replica required");
    const whole = await verifyJournal(tx);
    const archived = await orphansIn(tx);
    if (sameTip(whole.tip, o.adopted)) {
      const found = archived.find((a) => sameTip(a.adopted, o.adopted));
      if (found) return found;
    }
    const prefix: LogCommit[] = [];
    const tail: LogCommit[] = [];
    let matched = false;
    for await (const c of orderedCommits(tx)) {
      (matched ? tail : prefix).push(c);
      if (sameTip(c, o.adopted)) matched = true;
    }
    if (!matched || !tail.length || tail.some((c) => c.authority?.kind === "promote"))
      throw new Error("fork");
    const blobs = new Set<Sha256>();
    const tombstones = [];
    for (const c of tail)
      for (const event of c.events) {
        for (const hash of o.blobRefs(event)) blobs.add(hash);
        if (event.type === "artifact.tombstoned") tombstones.push(event);
      }
    await o.pin([...blobs]);
    const id = whole.tip.chain.slice(7) + "-" + o.adopted.chain.slice(7);
    await mkdir(o.dir, { recursive: true, mode: 0o700 });
    const path = join(o.dir, id + ".jsonl");
    const tmp = path + "." + randomUUID();
    const file = await open(tmp, "wx", 0o600);
    try {
      try {
        for (const c of tail) await file.writeFile(JSON.stringify(c) + "\n");
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tmp, path);
      await syncPath(o.dir);
    } finally {
      await rm(tmp, { force: true });
    }
    const archive: OrphanArchive = {
      id,
      authority: whole.authority,
      adopted: o.adopted,
      end: whole.tip,
      exported: tail.length,
      path,
      tombstones,
      blobs: [...blobs].sort(),
    };
    await tx.resetReplica();
    await replayPrefix(
      tx,
      o.domain,
      stored.following ?? whole.authority,
      prefix,
      (o.clock ?? Date.now)(),
    );
    await tx.put("orphan", id, JSON.stringify(archive));
    return archive;
  });
}

export function replicaQuarantine<C extends Json, S extends Views>(
  options: Omit<Parameters<typeof quarantineOrphans<C, S>>[0], "adopted">,
): NonNullable<import("./contract.ts").ReplicaLog["quarantine"]> {
  return async (adopted) => {
    try {
      return { ok: true, value: await quarantineOrphans({ ...options, adopted }) };
    } catch (e) {
      const message = e instanceof Error ? e.message : "quarantine failed";
      return { ok: false, error: { code: message === "fork" ? "fork" : "unavailable", message } };
    }
  };
}
