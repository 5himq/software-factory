import { randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open as openFile,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Sha256 } from "@agentrail/contracts";
import { canonical } from "@agentrail/core";
import type { SqliteOpen, TeamScope, TenantScopedStore } from "@agentrail/store";
import { type ImportReport, importMigration, migrationIdentity, syncPath } from "@agentrail/sync";
import { directoryBlobStore } from "@agentrail/verify";
import { type BlobStore, hashBytes } from "@agentrail/workflow";
import { readInventory } from "./coordinator.ts";
import {
  installationApart,
  installationDir,
  installationKey,
  isNodeId,
  keepCoordinatorNode,
} from "./coordinator-identity.ts";
import { handoffReservation, openMigrationSqlite, recoveryReservation } from "./export.ts";
import type { ImportArgs } from "./migration-args.ts";
import { replicaDomain } from "./replica.ts";

export { type ImportArgs, parseImportArgs } from "./migration-args.ts";
export type HostedMigrationTarget = {
  into: string;
  target: TeamScope;
  store: TenantScopedStore;
  blobs: BlobStore & { remove(hash: Sha256): Promise<void> };
  stagingParent: string;
  node: string;
};
// One successor installation may retry an adopted cut only at its original location.
async function claim(dir: string, digest: Sha256, target: string | TeamScope, epoch: number) {
  const path = join(dir, "migration-epoch-" + epoch),
    tmp = path + "." + randomUUID();
  const value = canonical({ digest, target });
  const f = await openFile(tmp, "wx", 0o600);
  try {
    try {
      await f.writeFile(value);
      await f.sync();
    } finally {
      await f.close();
    }
    try {
      await link(tmp, path);
    } catch (e) {
      if (
        (e as NodeJS.ErrnoException).code !== "EEXIST" ||
        (await readFile(path, "utf8")) !== value
      )
        throw Error("installation reserved for another destination");
    }
    await syncPath(dir);
  } finally {
    await rm(tmp, { force: true });
  }
}
export async function runImport(
  args: ImportArgs,
  cwd: string,
  open: SqliteOpen,
  env = process.env,
  hosted?: HostedMigrationTarget,
) {
  try {
    const idDir = installationDir(env);
    const requested = resolve(cwd, args.into);
    if (!hosted) {
      const apart = installationApart(idDir, requested);
      if (!apart.ok) throw Error(apart.error);
    }
    const key = installationKey({ dir: idDir, create: false });
    if (!key.ok) throw Error(key.error);
    const installation = migrationIdentity((await readFile(key.value.file, "utf8")).trim());
    let node = hosted?.node ?? args.node ?? env.FACTORY_NODE;
    if (!node) {
      const book = await readInventory(
        env.FACTORY_OPERATOR_INVENTORY ?? join(idDir, "inventory.json"),
      );
      if (book.candidates[0]?.key === installation.key) node = book.candidates[0].node;
    }
    if (!node || !isNodeId(node)) throw Error("destination node is required");
    const opts = {
      installation,
      node,
      domain: replicaDomain(),
      dir: resolve(cwd, args.dir),
      manifestDigest: args.digest,
      claim: (d: Sha256, t: string | TeamScope, epoch: number) => claim(idDir, d, t, epoch),
      recovery: recoveryReservation(env),
      reserveHandoff: handoffReservation(env),
    };
    if (hosted) {
      if (hosted.into !== args.into || (args.node && args.node !== hosted.node))
        throw Error("hosted target binding mismatch");
      const report = await importMigration({
        ...opts,
        storage: { scopedStore: hosted.store, target: hosted.target, blobs: hosted.blobs },
        stagingParent: hosted.stagingParent,
      });
      return { code: 0, stdout: canonical(report) + "\n", stderr: "" };
    }
    // Keep publication and retries on the same private database, including a restart
    // between the promotion COMMIT and the directory rename.
    const lock = open(join(idDir, "migration-publication.sqlite"));
    try {
      lock.prepare("BEGIN IMMEDIATE").run([]);
      const parent = await realpath(dirname(requested)),
        into = join(parent, basename(requested));
      const stat = await lstat(into).catch((e) => {
        if (e.code !== "ENOENT") throw e;
        return undefined;
      });
      if (stat && !stat.isDirectory()) throw Error("unsafe import target");
      const existing = stat && (await readdir(into)).length > 0;
      if (existing && !(await lstat(join(into, "factory.sqlite"))).isFile())
        throw Error("destination is occupied");
      const stage = existing
        ? into
        : join(
            parent,
            ".migration-peer-" + hashBytes(canonical([into, args.digest, key.value.key])).slice(7),
          );
      if (!existing) {
        try {
          await mkdir(stage, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const held = await lstat(stage);
          if (
            !held.isDirectory() ||
            held.mode & 0o077 ||
            (process.getuid && held.uid !== process.getuid())
          )
            throw Error("unsafe peer staging directory");
        }
      }
      let discardStage = false;
      try {
        const store = await openMigrationSqlite(open, join(stage, "factory.sqlite"));
        let report: ImportReport;
        try {
          if (
            existing &&
            !(await store.transaction((tx) => tx.get("authority", "migration/report/v1")))
          )
            throw Error("destination is occupied");
          report = await importMigration({
            ...opts,
            storage: { store, target: into, blobs: directoryBlobStore(join(stage, "evidence")) },
            stagingParent: stage,
          });
          if (!existing) keepCoordinatorNode(stage, node);
        } catch (error) {
          // Check the durable report even when importMigration threw after an ambiguous COMMIT.
          discardStage =
            !existing &&
            (await store
              .transaction(async (tx) => !(await tx.get("authority", "migration/report/v1")))
              .catch(() => false));
          throw error;
        } finally {
          await store.close();
        }
        if (!existing) {
          if (report.restored.blobs.count) await syncPath(join(stage, "evidence"));
          await syncPath(join(stage, "coordinator.json"));
          await syncPath(join(stage, "factory.sqlite"));
          await syncPath(stage);
          await rename(stage, into);
          await syncPath(parent);
        }
        return { code: 0, stdout: canonical(report) + "\n", stderr: "" };
      } finally {
        if (discardStage) await rm(stage, { recursive: true, force: true });
      }
    } finally {
      lock.close();
    }
  } catch (e) {
    return { code: 1, stdout: "", stderr: String(e) + "\n" };
  }
}
