import { createHash, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs as parseFlags } from "node:util";
import type { EventEnvelope, Sha256 } from "@agentrail/contracts";
import {
  type CommitRef,
  type CoordinatorAuthority,
  canonical,
  commitRef,
  type Domain,
  emptyLineage,
  extendLineage,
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
import {
  discardUnpublishedSchema,
  type EventStore,
  openSqlite,
  type PostgresTarget,
  restoreSchema,
  type SqliteOpen,
} from "@agentrail/store";
import { syncPath } from "@agentrail/sync";
import type { BlobStore } from "@agentrail/workflow";
import {
  fenceChecks,
  type PromotionOptions,
  promoteCoordinator,
  readInventory,
} from "./coordinator.ts";
import { installationKey } from "./coordinator-identity.ts";

type Backend = "sqlite" | "postgres";
export type BackupManifest = {
  version: 1;
  backend: Backend;
  schemaVersion: number;
  authority: CoordinatorAuthority;
  tip: CommitRef;
  databaseSha256: Sha256;
  blobs: { hash: Sha256; sizeBytes: number }[];
};
type Snapshot = { authority: CoordinatorAuthority; commits: LogCommit[]; schemaVersion: number };
type Derive = (events: readonly EventEnvelope[]) => readonly Sha256[];
const digest = (b: Uint8Array | string): Sha256 =>
  "sha256:" + createHash("sha256").update(b).digest("hex");
const dbFile = (kind: Backend) => (kind === "sqlite" ? "journal.sqlite" : "journal.json");
async function write(path: string, b: Uint8Array | string) {
  const f = await open(path, "wx", 0o600);
  try {
    await f.writeFile(b);
    await f.sync();
  } finally {
    await f.close();
  }
}
async function bytes(path: string) {
  if (!(await lstat(path)).isFile()) throw new Error("regular backup file required");
  return readFile(path);
}
async function snapshot(store: EventStore): Promise<Snapshot> {
  return store.transaction(async (tx) => {
    await requireFullStore(tx);
    const prefix = await verifyJournal(tx);
    const record = await storedRole(tx);
    const authority =
      record?.role === "coordinator"
        ? { ...record.authority, ...record.identity }
        : record?.following;
    if (
      !authority ||
      authority.writer !== prefix.authority.writer ||
      authority.epoch !== prefix.authority.epoch
    )
      throw new Error("snapshot authority mismatch");
    const commits = [];
    for await (const c of orderedCommits(tx)) commits.push(c);
    return { authority, commits, schemaVersion: (await tx.schema?.()) ?? 0 };
  });
}
async function inspect(dir: string, kind: Backend, openDriver: SqliteOpen): Promise<Snapshot> {
  const path = join(dir, dbFile(kind));
  if (kind === "postgres") return JSON.parse((await bytes(path)).toString());
  const store = await openSqlite(openDriver, path, { readOnly: true });
  try {
    return await snapshot(store);
  } finally {
    await store.close();
  }
}
function describe(s: Snapshot, derive: Derive) {
  if (![3, 4].includes(s.schemaVersion)) throw new Error("unsupported backup schema");
  let prefix = emptyLineage();
  for (const c of s.commits) prefix = extendLineage(prefix, c);
  if (!prefix.tip || !prefix.authority || !prefix.baseline) throw new Error("incomplete baseline");
  const a = prefix.authority;
  if (
    a.key
      ? canonical(a) !== canonical(s.authority)
      : a.writer !== s.authority.writer || s.authority.epoch !== 1 || s.authority.how !== "initial"
  )
    throw new Error("snapshot binding mismatch");
  const hashes = [...new Set(derive(s.commits.flatMap((c) => c.events)))].sort();
  if (hashes.some((h) => !/^sha256:[0-9a-f]{64}$/.test(h)))
    throw new Error("invalid blob reference");
  return { tip: prefix.tip, hashes };
}
async function verified(dir: string, driver: SqliteOpen, derive: Derive) {
  const raw = await bytes(join(dir, "manifest.json"));
  if ((await bytes(join(dir, "manifest.sha256")).then((x) => x.toString())) !== digest(raw))
    throw new Error("manifest digest mismatch");
  const m = JSON.parse(raw.toString()) as BackupManifest;
  if (
    m.version !== 1 ||
    !["sqlite", "postgres"].includes(m.backend) ||
    raw.toString() !== canonical(m)
  )
    throw new Error("invalid backup manifest");
  if (digest(await bytes(join(dir, dbFile(m.backend)))) !== m.databaseSha256)
    throw new Error("database digest mismatch");
  const s = await inspect(dir, m.backend, driver);
  const { tip, hashes } = describe(s, derive);
  if (
    !sameTip(tip, m.tip) ||
    canonical(s.authority) !== canonical(m.authority) ||
    s.schemaVersion !== m.schemaVersion ||
    canonical(hashes) !== canonical(m.blobs.map((b) => b.hash))
  )
    throw new Error("manifest differs from snapshot");
  for (const b of m.blobs) {
    const content = await bytes(join(dir, "blobs", b.hash.slice(7)));
    if (content.length !== b.sizeBytes || digest(content) !== b.hash)
      throw new Error("blob digest mismatch");
  }
  return { m, s };
}
type BackupOptions = {
  dest: string;
  backend: Backend;
  open: SqliteOpen;
  store: EventStore;
  blobs: BlobStore;
  /** Includes execution-held hashes. Uses only the ordered events in the captured snapshot. */
  references: Derive;
  /** Deployment's retention/GC barrier, shared with deletion. */
  withPins: <T>(capture: () => Promise<T>) => Promise<T>;
};
export async function createBackup(o: BackupOptions) {
  const stage = await mkdtemp(join(dirname(o.dest), "." + basename(o.dest) + "-"));
  try {
    const m = await o.withPins(async () => {
      const path = join(stage, dbFile(o.backend));
      if (o.backend === "sqlite") {
        if (!o.store.snapshotSqlite) throw new Error("SQLite snapshot unavailable");
        const captured = join(stage, "capture.sqlite");
        await o.store.snapshotSqlite(captured);
        const source = await openSqlite(o.open, captured, { readOnly: true });
        let image: Snapshot;
        try {
          image = await snapshot(source);
        } finally {
          await source.close();
        }
        await rm(captured);
        // Only journal-derived tables enter the published database, even when another
        // component has created extra tables or installation-local state in the source.
        const clean = await openSqlite(o.open, path);
        try {
          await clean.transaction(async (tx) => {
            await replayPrefix(
              tx,
              { projections: {}, accepts: () => true, decide: () => [] },
              image.authority,
              image.commits,
              Date.now(),
            );
            if (image.schemaVersion === 4) await tx.activatePromotion?.();
          });
        } finally {
          await clean.close();
        }
      } else await write(path, canonical(await snapshot(o.store)));
      const s = await inspect(stage, o.backend, o.open);
      const { tip, hashes } = describe(s, o.references);
      const blobs = [];
      await mkdir(join(stage, "blobs"), { mode: 0o700 });
      for (const hash of hashes) {
        const b = await o.blobs.get(hash);
        if (!b || digest(b.content) !== hash) throw new Error("missing or damaged blob " + hash);
        await write(join(stage, "blobs", hash.slice(7)), b.content);
        blobs.push({ hash, sizeBytes: b.content.length });
      }
      await syncPath(join(stage, "blobs"));
      await syncPath(path);
      return {
        version: 1 as const,
        backend: o.backend,
        schemaVersion: s.schemaVersion,
        authority: s.authority,
        tip: commitRef(tip),
        databaseSha256: digest(await bytes(path)),
        blobs,
      };
    });
    const manifest = canonical(m);
    await write(join(stage, "manifest.json"), manifest);
    await write(join(stage, "manifest.sha256"), digest(manifest));
    await verified(stage, o.open, o.references);
    await syncPath(stage);
    try {
      await lstat(o.dest);
      throw new Error("backup destination exists");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    await rename(stage, o.dest);
    await syncPath(dirname(o.dest));
    return m;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
export type RestoreOptions<C extends Json, S extends Views> = {
  bundle: string;
  into: string;
  open: SqliteOpen;
  domain: Domain<C, S>;
  references: Derive;
  blobs: (dir: string) => BlobStore;
  postgres?: PostgresTarget;
  installationDir: string;
  node: string;
  inventory: string;
  fence: NonNullable<PromotionOptions["fence"]>;
  fenceHolders: PromotionOptions["fenceHolders"];
  sweepRetention: PromotionOptions["sweepRetention"];
  clock?: () => number;
};
export async function restoreBackup<C extends Json, S extends Views>(o: RestoreOptions<C, S>) {
  const stage = await mkdtemp(join(dirname(o.into), ".verify-backup-"));
  try {
    const raw = await bytes(join(o.bundle, "manifest.json"));
    const expected = await bytes(join(o.bundle, "manifest.sha256"));
    if (digest(raw) !== expected.toString()) throw new Error("manifest digest mismatch");
    const m = JSON.parse(raw.toString()) as BackupManifest;
    if (
      !["sqlite", "postgres"].includes(m.backend) ||
      !Array.isArray(m.blobs) ||
      m.blobs.some((b) => !/^sha256:[0-9a-f]{64}$/.test(b.hash))
    )
      throw new Error("invalid backup manifest");
    await write(join(stage, "manifest.json"), raw);
    await write(join(stage, "manifest.sha256"), expected);
    const file = dbFile(m.backend);
    await write(join(stage, file), await bytes(join(o.bundle, file)));
    await mkdir(join(stage, "blobs"), { mode: 0o700 });
    for (const blob of m.blobs) {
      const file = join("blobs", blob.hash.slice(7));
      await write(join(stage, file), await bytes(join(o.bundle, file)));
    }
    return await restoreFromStaged({ ...o, bundle: stage });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
async function restoreFromStaged<C extends Json, S extends Views>(o: RestoreOptions<C, S>) {
  const { s, m } = await verified(o.bundle, o.open, o.references);
  const i = await readInventory(o.inventory);
  const key = installationKey({ dir: o.installationDir });
  if (!key.ok) throw new Error(key.error);
  if (
    i.epochs.some((e) => e.key === key.value.key && !sameTip(e.adopted, m.tip)) ||
    key.value.key === m.authority.key ||
    i.candidates[0]?.key !== key.value.key ||
    o.fence.burnedEpochs?.length
  )
    throw new Error("restore requires a fresh appointed installation");
  const latest = i.epochs.at(-1)!;
  if (
    latest.epoch !== m.authority.epoch &&
    !(
      latest.epoch === m.authority.epoch + 1 &&
      latest.key === key.value.key &&
      sameTip(latest.adopted, m.tip)
    )
  )
    throw new Error("inventory contains newer epoch");
  try {
    if ((await readdir(o.into)).length) {
      const db = o.postgres
        ? await restoreSchema(o.postgres, (await bytes(join(o.into, "postgres-schema"))).toString())
        : await openSqlite(o.open, join(o.into, "factory.sqlite"), { readOnly: true });
      try {
        const held = await db.transaction(async (tx) => ({
          stored: await storedRole(tx),
          digest: await tx.get("authority", "restore-digest"),
        }));
        if (
          held.digest === digest(canonical(m)) &&
          held.stored?.role === "coordinator" &&
          held.stored.authority.key === key.value.key
        )
          return held.stored.authority;
      } finally {
        await db.close();
      }
      throw new Error("restore destination must be empty");
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  // The reserved epoch/key can publish to precisely one target, including after a crash.
  const intentPath = join(o.installationDir, "restore-intent");
  const intent = canonical({
    bundle: digest(canonical(m)),
    into: resolve(await realpath(dirname(o.into)), basename(o.into)),
    inventory: await realpath(o.inventory),
  });
  const tmp = intentPath + "." + randomUUID();
  try {
    await write(tmp, intent);
    try {
      await link(tmp, intentPath);
      await syncPath(o.installationDir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if ((await bytes(intentPath)).toString() !== intent)
      throw new Error("installation already reserved for another restore");
  } finally {
    await rm(tmp, { force: true });
  }
  let unpublishedSchema: string | undefined;
  const stage = await mkdtemp(join(dirname(o.into), "." + basename(o.into) + "-"));
  try {
    const target = o.blobs(stage);
    for (const b of m.blobs) {
      const content = await bytes(join(o.bundle, "blobs", b.hash.slice(7)));
      if (
        digest(content) !== b.hash ||
        (await target.put(content, "application/octet-stream")) !== b.hash
      )
        throw new Error("blob restore failed");
      const stored = await target.get(b.hash);
      if (!stored || digest(stored.content) !== b.hash) throw new Error("restored blob differs");
    }
    const schema = "sf_restore_" + randomUUID().replaceAll("-", "");
    if (o.postgres) await write(join(stage, "postgres-schema"), schema);
    const db = o.postgres
      ? await restoreSchema(o.postgres, schema, true)
      : await openSqlite(o.open, join(stage, "factory.sqlite"));
    if (o.postgres) unpublishedSchema = schema;
    let authority: CoordinatorAuthority;
    try {
      await db.transaction((tx) =>
        replayPrefix(tx, o.domain, s.authority, s.commits, (o.clock ?? Date.now)()),
      );
      authority = await promoteCoordinator({
        store: db,
        target: { node: o.node, key: key.value.key },
        inventory: o.inventory,
        expectedTip: m.tip,
        fence: o.fence,
        fenceHolders: o.fenceHolders,
        sweepRetention: o.sweepRetention,
        inspect: async () => ({
          readiness: { ready: false, caughtUp: false, missingBlobs: 0 },
          holds: [],
        }),
        ...(o.clock ? { clock: o.clock } : {}),
      });
      await db.transaction((tx) => tx.put("authority", "restore-digest", digest(canonical(m))));
    } finally {
      await db.close();
    }
    if (!o.postgres) await syncPath(join(stage, "factory.sqlite"));
    await syncPath(stage);
    await rename(stage, o.into);
    unpublishedSchema = undefined;
    await syncPath(dirname(o.into));
    return authority;
  } finally {
    if (unpublishedSchema && o.postgres)
      await discardUnpublishedSchema(o.postgres, unpublishedSchema);
    await rm(stage, { recursive: true, force: true });
  }
}

export type BackupArgs =
  | { kind: "create"; dir: string }
  | {
      kind: "restore";
      dir: string;
      into: string;
      confirmed: NonNullable<PromotionOptions["fence"]>["confirmed"];
    };
export const BACKUP_USAGE =
  "factory backup <dir> | restore <dir> --into <empty-target> --confirm <checks>";
export function parseBackupArgs(
  argv: string[],
):
  | { command: "backup"; args: BackupArgs }
  | { command: "error"; message: string }
  | { command: "help" } {
  if (argv.includes("--help") || argv.includes("-h")) return { command: "help" };
  const bad = { command: "error", message: BACKUP_USAGE } as const;
  if (argv.length === 1 && argv[0] && argv[0] !== "restore" && !argv[0].startsWith("-"))
    return { command: "backup", args: { kind: "create", dir: argv[0] } };
  if (argv[0] !== "restore") return bad;
  try {
    const { values, positionals } = parseFlags({
      args: argv.slice(1),
      allowPositionals: true,
      options: { into: { type: "string" }, confirm: { type: "string" } },
    });
    const confirmed = fenceChecks(values.confirm);
    return positionals.length === 1 && positionals[0] && values.into && confirmed
      ? {
          command: "backup",
          args: { kind: "restore", dir: positionals[0], into: values.into, confirmed },
        }
      : bad;
  } catch {
    return bad;
  }
}
