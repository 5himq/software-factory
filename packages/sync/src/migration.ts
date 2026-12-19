import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  sign,
  verify,
} from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { EventEnvelope, Sha256 } from "@agentrail/contracts";
import {
  type Baseline,
  beginHandoff,
  type CommitRef,
  type CoordinatorAuthority,
  canonical,
  type Domain,
  emptyLineage,
  engine,
  extendLineage,
  type Json,
  type LogCommit,
  type OperatorFence,
  orderedCommits,
  promoteIn,
  type QueueRow,
  replayPrefix,
  requireFullStore,
  type Successor,
  sealHandoff,
  storedRole,
  tombstoneKey,
  transitionSchema,
  type Views,
  validAuthority,
  verifyJournal,
} from "@agentrail/core";
import type { EventStore, StoreTransaction, TeamScope } from "@agentrail/store";
import {
  type BlobStore,
  blobLedger,
  foldBlobEvent,
  retentionExpiry,
  runBlobReferences,
} from "@agentrail/workflow";
import { SYNC_LIMITS } from "./contract.ts";
import { syncPath as syncDir } from "./fs-sync.ts";
import { orphansIn } from "./quarantine.ts";

type Inventory = { count: number; digest: Sha256 };
type Parity = Record<
  "commits" | "events" | "receipts" | "queueRows" | "blobs" | "tombstones",
  Inventory
>;
type BlobEntry = { hash: Sha256; sizeBytes: number; mediaType: string };
export type ExportManifest = {
  format: "agentrail/export/1";
  version: 1;
  schemaVersion: number;
  sourceTeam: string;
  sourceAuthority: CoordinatorAuthority;
  targetInstallationKey: string;
  targetNode: string;
  cutover: "handoff" | "recovery";
  tip: CommitRef;
  baseline: Baseline;
  counts: Record<keyof Parity, number>;
  commitsSha256: Sha256;
  contents: Parity;
  blobs: BlobEntry[];
};
type ReportBody = {
  manifestDigest: Sha256;
  target: TeamScope | string;
  adopted: CommitRef;
  promotionTip: CommitRef;
  source: Parity;
  restored: Parity;
  headChain: Sha256;
  destinationEpoch: number;
  destinationWriter: string;
  targetInstallationKey: string;
  imported: true;
  verified: true;
};
export type ImportReport = ReportBody & { publicKey: string; signature: string };

const digest = (b: string | Uint8Array): Sha256 =>
  "sha256:" + createHash("sha256").update(b).digest("hex");
const cmp = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function same(a: unknown, b: unknown, what: string) {
  check(canonical(a) === canonical(b), what + " mismatch");
}
function inventory(rows: readonly unknown[]): Inventory {
  const h = createHash("sha256");
  for (const row of rows) h.update(canonical(row)).update("\n");
  return { count: rows.length, digest: "sha256:" + h.digest("hex") };
}
function lineage(commits: LogCommit[]) {
  const p = commits.reduce(extendLineage, emptyLineage());
  check(p.authority && p.tip && p.baseline && !p.recovering, "incomplete or recovering history");
  return { ...p, authority: p.authority, tip: p.tip, baseline: p.baseline };
}

// The public store enumerates pending rows in ordinal order. Reconstruct settled rows and
// original relative order from the immutable journal, checking pending rows and attempts against SQL.
function materialize(commits: LogCommit[]) {
  const receipts = new Map<string, unknown>();
  const rows = new Map<string, QueueRow & { ordinal: number; done: number }>();
  const attempts = new Map<string, unknown[]>();
  let ordinal = 0;
  for (const c of commits) {
    for (const r of c.receipts ?? []) {
      check(!receipts.has(r.key), "duplicate receipt");
      receipts.set(r.key, r);
    }
    for (const q of c.queue ?? []) {
      if (q.op === "enqueue") {
        const id = canonical([q.row.kind, q.row.key]);
        check(!rows.has(id), "duplicate queue row");
        rows.set(id, { ...q.row, ordinal: ++ordinal, done: 0 });
      } else {
        const row = rows.get(canonical([q.kind, q.key]));
        check(row && !row.done, "invalid queue transition");
        if (q.op === "attempt") {
          const list = attempts.get(q.key) ?? [];
          check(q.attempt.n === list.length + 1, "invalid attempt");
          list.push(q.attempt);
          attempts.set(q.key, list);
          row.ordinal = ++ordinal;
          row.due = q.due;
        } else row.done = q.op === "finish" ? 1 : 2;
      }
    }
  }
  const sorted = [...rows.values()].sort((a, b) => cmp(a.kind, b.kind) || cmp(a.key, b.key));
  const byKey = (map: Map<string, unknown>) =>
    [...map].sort(([a], [b]) => cmp(a, b)).map(([key, value]) => ({ key, value }));
  return {
    events: commits.flatMap((c) => c.events),
    receipts: byKey(receipts),
    attempts: byKey(attempts),
    pending: sorted
      .filter((r) => !r.done)
      .sort((a, b) => a.ordinal - b.ordinal)
      .map(({ ordinal: _, done: __, ...r }) => r),
    rows: sorted.map((r) => ({
      ...r,
      attempts: r.kind === "effect" ? (attempts.get(r.key) ?? []) : [],
    })),
  };
}
async function checkStore(tx: StoreTransaction, commits: LogCommit[]) {
  const cut = materialize(commits);
  check(tx.entries && tx.pending, "store cannot inventory migration rows");
  same(await tx.history(), cut.events, "events");
  for (const bucket of ["receipt", "attempt"] as const) {
    const rows = (await tx.entries(bucket))
      .sort((a, b) => cmp(a.key, b.key))
      .map((r) => ({ key: r.key, value: JSON.parse(r.value) }));
    same(rows, bucket === "receipt" ? cut.receipts : cut.attempts, bucket);
  }
  same(await tx.pending(), cut.pending, "pending queue");
  const full = tx as StoreTransaction & {
    queueInventory?: () => Promise<(QueueRow & { ordinal: number; done: number })[]>;
  };
  if (full.queueInventory) {
    const actual = await full.queueInventory();
    const expected = cut.rows.map(({ attempts: _, ...row }) => row);
    same(
      actual.sort((a, b) => cmp(a.kind, b.kind) || cmp(a.key, b.key)),
      expected,
      "materialized queue",
    );
  }
  return cut;
}
function describe(commits: LogCommit[], blobs: BlobEntry[]) {
  const cut = materialize(commits);
  const contents: Parity = {
    commits: inventory(commits),
    events: inventory(cut.events),
    receipts: inventory(cut.receipts),
    queueRows: inventory(cut.rows),
    blobs: inventory(blobs),
    tombstones: inventory(cut.events.filter((e) => e.type === "artifact.tombstoned")),
  };
  return {
    contents,
    counts: {
      commits: commits.length,
      events: cut.events.length,
      receipts: cut.receipts.length,
      queueRows: cut.rows.length,
      blobs: blobs.length,
      tombstones: contents.tombstones.count,
    },
    commitsSha256: contents.commits.digest,
  };
}

function ledgerAt(events: EventEnvelope[]) {
  const ledger = blobLedger();
  for (const e of events) foldBlobEvent(ledger, e, undefined, true);
  return ledger;
}
async function visitBlobs(
  events: EventEnvelope[],
  load: (hash: Sha256) => Promise<{ content: Uint8Array; mediaType: string }>,
) {
  const ledger = ledgerAt(events);
  const hashes = new Set<Sha256>(),
    resume = new Set<Sha256>();
  for (const e of events) {
    const p = e.payload as {
      resume?: Sha256;
      manifest?: { type: string; hash: Sha256 };
      kind?: string;
      blob?: { sha256: Sha256 };
    };
    for (const h of runBlobReferences(e)) {
      const r = ledger.reference(e.id, h);
      if (ledger.executionHeld(h) || (r && !ledger.tombstone(r))) hashes.add(h);
      if (
        p.resume === h ||
        (p.kind === "harness/resume" && p.blob?.sha256 === h) ||
        (p.manifest?.type === "harness/resume" && p.manifest.hash === h)
      )
        resume.add(h);
    }
  }
  // Submitted git/change artifacts identify commits, not stored bytes. Other
  // execution holds can outlive the public reference or exist only on a submission.
  const git = new Set<string>();
  for (const e of events)
    if (e.type === "artifact.recorded" && e.typeVersion === 1) {
      const { manifest } = e.payload as import("@agentrail/contracts").ArtifactRecordedPayload;
      if (manifest.type === "git/change") git.add(manifest.hash);
    }
  for (const [hash] of ledger.snapshot().holds) if (!git.has(hash)) hashes.add(hash);
  const entries: BlobEntry[] = [];
  for (const hash of hashes) {
    check(/^sha256:[a-f0-9]{64}$/.test(hash), "invalid blob hash");
    const { content, mediaType } = await load(hash);
    check(digest(content) === hash, "blob digest mismatch");
    if (resume.has(hash)) {
      const archive = JSON.parse(Buffer.from(content).toString()).stateArchive;
      if (archive) {
        check(/^sha256:[a-f0-9]{64}$/.test(archive.hash), "invalid archive");
        hashes.add(archive.hash);
      }
    }
    entries.push({ hash, sizeBytes: content.byteLength, mediaType });
  }
  return entries.sort((a, b) => cmp(a.hash, b.hash));
}

async function write(path: string, data: string | Uint8Array) {
  const f = await open(path, "wx", 0o600);
  try {
    await f.writeFile(data);
    await f.sync();
  } finally {
    await f.close();
  }
}
async function bytes(path: string, max: number) {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await f.stat();
    check(s.isFile() && s.size <= max, "unsafe or oversized bundle file");
    const result = Buffer.alloc(s.size);
    let off = 0;
    while (off < s.size) {
      const { bytesRead } = await f.read(result, off, s.size - off, off);
      check(bytesRead, "truncated bundle file");
      off += bytesRead;
    }
    return result;
  } finally {
    await f.close();
  }
}
async function directory(path: string, names: string[]) {
  check((await lstat(path)).isDirectory(), "unsafe bundle directory");
  same((await readdir(path)).sort(), names.sort(), "bundle files");
}
async function readBundle(dir: string, pin: Sha256, stage?: string) {
  await directory(dir, ["manifest.json", "manifest.sha256", "commits.jsonl", "blobs"]);
  const raw = await bytes(join(dir, "manifest.json"), 16 * 1024 * 1024);
  check(
    digest(raw) === pin && (await bytes(join(dir, "manifest.sha256"), 71)).toString() === pin,
    "manifest digest mismatch",
  );
  const m: ExportManifest = JSON.parse(raw.toString());
  check(
    raw.equals(Buffer.from(canonical(m))) &&
      m.format === "agentrail/export/1" &&
      m.version === 1 &&
      [3, 4].includes(m.schemaVersion) &&
      validAuthority(m.sourceAuthority) &&
      Array.isArray(m.blobs) &&
      /^install:[0-9a-f]{64}$/.test(m.targetInstallationKey) &&
      typeof m.sourceTeam === "string" &&
      m.sourceTeam.length > 0 &&
      ["handoff", "recovery"].includes(m.cutover),
    "invalid manifest",
  );
  const data = await bytes(join(dir, "commits.jsonl"), 256 * 1024 * 1024);
  check(digest(data) === m.commitsSha256 && data.at(-1) === 10, "journal digest mismatch");
  const commits: LogCommit[] = data
    .toString()
    .slice(0, -1)
    .split("\n")
    .map((line) => {
      const c = JSON.parse(line);
      check(canonical(c) === line, "noncanonical commit");
      return c;
    });
  const prefix = lineage(commits);
  same(prefix.tip, m.tip, "tip");
  same(prefix.baseline, m.baseline, "baseline");
  same(
    prefix.authority.key
      ? prefix.authority
      : {
          ...prefix.authority,
          coordinator: m.sourceAuthority.coordinator,
          key: m.sourceAuthority.key,
        },
    m.sourceAuthority,
    "authority",
  );
  if (m.cutover === "handoff" || prefix.retired)
    same(prefix.retired, { key: m.targetInstallationKey, node: m.targetNode }, "retire successor");
  check(
    m.blobs.reduce((n, b) => n + b.sizeBytes, 0) <= 16 * 1024 ** 3,
    "bundle exceeds blob staging limit",
  );
  const byHash = new Map(m.blobs.map((b) => [b.hash, b]));
  await directory(
    join(dir, "blobs"),
    m.blobs.map((b) => {
      check(
        /^sha256:[a-f0-9]{64}$/.test(b.hash) &&
          Number.isSafeInteger(b.sizeBytes) &&
          b.sizeBytes >= 0 &&
          b.sizeBytes <= SYNC_LIMITS.blobBytes &&
          typeof b.mediaType === "string" &&
          /^[\x20-\x7e]{1,255}$/.test(b.mediaType),
        "invalid blob entry",
      );
      return b.hash.slice(7);
    }),
  );
  const blobs = await visitBlobs(
    commits.flatMap((c) => c.events),
    async (hash) => {
      const b = byHash.get(hash);
      check(b, "missing blob");
      const content = await bytes(join(dir, "blobs", hash.slice(7)), b.sizeBytes);
      check(content.length === b.sizeBytes && digest(content) === hash, "blob mismatch");
      if (stage) await write(join(stage, hash.slice(7)), content);
      return { content, mediaType: b.mediaType };
    },
  );
  same(blobs, m.blobs, "blob inventory");
  const description = describe(commits, blobs);
  same(description.contents, m.contents, "parity");
  same(description.counts, m.counts, "counts");
  check(description.commitsSha256 === m.commitsSha256, "canonical journal mismatch");
  return { m, commits };
}

export type RecoveryReservation = (
  source: CoordinatorAuthority,
  tip: CommitRef,
  target: Successor,
) => Promise<OperatorFence>;
export type MigrationSource = {
  store: EventStore;
  blobs: BlobStore;
  sourceTeam: string;
  local: Successor;
  target: Successor;
  dir: string;
  withPins: <T>(work: () => Promise<T>) => Promise<T>;
  drain: (
    operation: string,
    target: Successor,
    checkpoint: CommitRef,
  ) => Promise<{ revoked: boolean; inFlight: string[] }>;
  recovery?: RecoveryReservation;
  validateRecovery?: (...args: Parameters<RecoveryReservation>) => Promise<void>;
  reserveHandoff?: (...args: Parameters<RecoveryReservation>) => Promise<void>;
  clock?: () => number;
};
async function guard(tx: StoreTransaction) {
  await requireFullStore(tx);
  const role = await storedRole(tx);
  check(
    role?.role !== "replica" && role?.lifecycle?.state !== "recovering",
    "full coordinator required",
  );
  const dead = new Set(
    (await tx.history()).filter((e) => e.type === "artifact.tombstoned").map(tombstoneKey),
  );
  for (const archive of await orphansIn(tx))
    for (const e of archive.tombstones)
      check(dead.has(tombstoneKey(e)), "unreplayed quarantined tombstone");
}
const offlineFenceKey = "migration/offline-fence/v1";

export async function exportMigration(o: MigrationSource) {
  const clock = o.clock ?? Date.now;
  const operation = "migration-" + digest(canonical(o.target)).slice(7);
  check(
    o.sourceTeam &&
      /^install:[0-9a-f]{64}$/.test(o.target.key) &&
      o.local.key &&
      o.target.key !== o.local.key &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(o.target.node),
    "invalid migration identity",
  );
  const stage = await mkdtemp(join(dirname(o.dir), ".migration-export-"));
  try {
    check(
      !(await lstat(o.dir).catch((e) => {
        if (e.code !== "ENOENT") throw e;
        return undefined;
      })),
      "export destination exists",
    );
    await mkdir(join(stage, "blobs"), { mode: 0o700 });
    const manifest = await o.withPins(async () => {
      const start = await o.store.transaction(async (tx) => {
        await guard(tx);
        const original = await storedRole(tx);
        const core = engine(
          { transaction: (f) => f(tx), close: async () => {} },
          o.local.node,
          { projections: {}, accepts: () => true, decide: () => [] },
          clock,
          { identity: { coordinator: o.local.node, key: o.local.key } },
        );
        const state = await core.authority();
        check(
          state.state !== "replica" &&
            state.state !== "recovering" &&
            state.authority.key === o.local.key &&
            state.authority.coordinator === o.local.node,
          "source installation mismatch",
        );
        check(o.recovery || !(await tx.get("authority", offlineFenceKey)), "source is fenced");
        if (state.state === "retired" || o.recovery) return;
        const p = await verifyJournal(tx);
        const req = { operation, epoch: p.authority.epoch, successor: o.target, checkpoint: p.tip };
        await beginHandoff(tx, req, o.local, clock());
        if (state.state !== "handing_off") {
          const solo =
            !original ||
            (original.role === "coordinator" && !original.identity && !original.authority.key);
          await tx.put("authority", "migration/solo-handoff", canonical(solo ? o.target : null));
        }
        return { ...req, checkpoint: (await verifyJournal(tx)).tip };
      });
      const drained = start ? await o.drain(operation, o.target, start.checkpoint) : undefined;
      if (start) check(drained?.revoked, "incomplete handoff drain");
      return o.store.transaction(async (tx) => {
        await guard(tx);
        if (start && drained) await sealHandoff(tx, start, o.local, drained.inFlight, clock());
        const role = await storedRole(tx);
        check(role?.role === "coordinator", "coordinator required");
        const sourceAuthority = { ...role.authority, ...role.identity };
        const p = await verifyJournal(tx);
        same(role.baseline, p.baseline, "stored baseline");
        const offlineFence = canonical({ tip: p.tip, successor: o.target });
        const fenced = await tx.get("authority", offlineFenceKey);
        if (fenced) {
          check(o.recovery && fenced === offlineFence, "source is fenced for another export");
          check(role.lifecycle?.state === "retired", "offline source fence is missing");
          same(role.lifecycle.successor, o.target, "fenced successor");
        } else if (!o.recovery || p.retired) {
          check(role.lifecycle?.state === "retired", "retired source required");
          same(p.retired, o.target, "retire successor");
          same(role.lifecycle.successor, o.target, "retired role successor");
        } else check(!role.lifecycle, "active offline source required");
        const commits = [];
        for await (const c of orderedCommits(tx)) commits.push(c);
        const cut = await checkStore(tx, commits);
        const blobs = await visitBlobs(cut.events, async (hash) => {
          const b = await o.blobs.get(hash);
          check(b && digest(b.content) === hash, "missing or damaged blob " + hash);
          await write(join(stage, "blobs", hash.slice(7)), b.content);
          return b;
        });
        if (o.recovery) await o.validateRecovery?.(sourceAuthority, p.tip, o.target);
        if (o.recovery && !p.retired && !fenced) {
          // Keep the verified journal prefix intact for recovery. The retired local role
          // prevents coordinator writes on restart, even without the operator inventory.
          await transitionSchema(tx);
          await tx.put(
            "authority",
            "role",
            canonical({
              ...role,
              lifecycle: { state: "retired", successor: o.target },
            }),
          );
          await tx.put("authority", offlineFenceKey, offlineFence);
        }
        const m: ExportManifest = {
          version: 1,
          format: "agentrail/export/1",
          schemaVersion: (await tx.schema?.()) ?? 0,
          sourceTeam: o.sourceTeam,
          sourceAuthority,
          targetInstallationKey: o.target.key,
          targetNode: o.target.node,
          cutover: o.recovery ? "recovery" : "handoff",
          tip: p.tip,
          baseline: p.baseline,
          ...describe(commits, blobs),
          blobs,
        };
        await write(join(stage, "commits.jsonl"), commits.map((c) => canonical(c) + "\n").join(""));
        const raw = canonical(m);
        await write(join(stage, "manifest.json"), raw);
        await write(join(stage, "manifest.sha256"), digest(raw));
        await readBundle(stage, digest(raw));
        await syncDir(join(stage, "blobs"));
        await syncDir(stage);
        return m;
      });
    });
    // Commit the local fence before the external reservation can activate the successor.
    // An interrupted reservation can retry the same fenced cut.
    if (o.recovery) await o.recovery(manifest.sourceAuthority, manifest.tip, o.target);
    else await o.reserveHandoff?.(manifest.sourceAuthority, manifest.tip, o.target);
    await rename(stage, o.dir);
    await syncDir(dirname(o.dir));
    return manifest;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

const installationCommitment = (key: KeyObject) =>
  `install:${digest(key.export({ format: "der", type: "spki" })).slice(7)}`;

// Derive a domain-separated Ed25519 seed locally. Only its public key and commitment leave
// the destination installation.
export function migrationIdentity(id: string) {
  check(/^[0-9a-f]{64}$/.test(id), "invalid local installation identity");
  const seed = createHash("sha256")
    .update("agentrail migration report v1\n" + id)
    .digest();
  const privateKey = createPrivateKey({
    format: "der",
    type: "pkcs8",
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
  });
  const spki = createPublicKey(privateKey);
  const key = installationCommitment(spki);
  const publicKey = spki.export({ format: "pem", type: "spki" }).toString();
  return {
    key,
    publicKey,
    sign: (body: ReportBody): ImportReport => ({
      ...body,
      publicKey,
      signature: sign(null, Buffer.from(canonical(body)), privateKey).toString("base64"),
    }),
  };
}
/** Verify against the successor commitment from the independently checked manifest. */
export function verifyImportReport(report: ImportReport, targetInstallationKey: string) {
  try {
    const { signature, publicKey, ...body } = report;
    const key = createPublicKey(publicKey);
    return (
      key.asymmetricKeyType === "ed25519" &&
      body.targetInstallationKey === targetInstallationKey &&
      installationCommitment(key) === targetInstallationKey &&
      verify(null, Buffer.from(canonical(body)), key, Buffer.from(signature, "base64"))
    );
  } catch {
    return false;
  }
}

type ImportedRowKind = "commit" | "event" | "receipt" | "effect" | "timer" | "blob";
type ImportedRow = {
  imported: true;
  manifestDigest: Sha256;
  sourceTeam: string;
  importedGeneration?: number;
  cutoverAt?: number;
};
async function readImportedMarker(
  tx: Pick<StoreTransaction, "get">,
  kind: ImportedRowKind,
  key: string,
): Promise<ImportedRow | undefined> {
  const value = await tx.get("checkpoint", `migration/${kind}/${key}`);
  return value === undefined ? undefined : JSON.parse(value);
}

/** Read blob provenance for physical generation validation. Exclusion requires generation evidence. */
export function importedBlobMarker(tx: Pick<StoreTransaction, "get">, key: string) {
  return readImportedMarker(tx, "blob", key);
}

export async function importedRow(
  tx: Pick<StoreTransaction, "get">,
  kind: ImportedRowKind,
  key: string,
  observation?: { generation: number; at: number },
): Promise<ImportedRow | undefined> {
  const row = await readImportedMarker(tx, kind, key);
  if (row === undefined) return;
  // A digest can recur after cutover. Exempt only observations from the imported history.
  if (
    kind === "blob" &&
    (!observation ||
      observation.generation !== row.importedGeneration ||
      row.cutoverAt === undefined ||
      !(observation.at < row.cutoverAt))
  )
    return;
  return row;
}
type Storage =
  | {
      store: EventStore;
      blobs: BlobStore & { remove?(hash: Sha256): Promise<void> };
      target: string;
    }
  | {
      scopedStore: Pick<import("@agentrail/store").TenantScopedStore, "transaction">;
      blobs: BlobStore & { remove(hash: Sha256): Promise<void> };
      target: TeamScope;
    };
export type MigrationDestination<C extends Json, S extends Views> = {
  storage: Storage;
  domain: Domain<C, S>;
  installation: ReturnType<typeof migrationIdentity>;
  node: string;
  dir: string;
  stagingParent: string;
  manifestDigest: Sha256;
  clock?: () => number;
  // Atomically bind this installation's reservation to a single durable deployment location.
  claim: (manifestDigest: Sha256, target: string | TeamScope, epoch: number) => Promise<void>;
  recovery?: RecoveryReservation;
  reserveHandoff?: (...args: Parameters<RecoveryReservation>) => Promise<void>;
};
function inTarget<T>(s: Storage, f: (tx: StoreTransaction) => Promise<T>) {
  return "scopedStore" in s ? s.scopedStore.transaction(s.target, f) : s.store.transaction(f);
}
// The v1 adoption fallback applies only to embedded git manifests. Restricted v2
// records contain opaque handles, while accepted push attestations remain journal facts.
async function restoreAcceptedHeads(tx: StoreTransaction, commits: LogCommit[]) {
  const outcomes = new Map<string, string>();
  for (const c of commits)
    for (const r of c.receipts ?? []) {
      if (r.key.startsWith("outcome:")) for (const id of r.events) outcomes.set(id, r.key.slice(8));
    }
  function store(run: string, ref: string, record: unknown) {
    return tx.put("lease", "head:" + JSON.stringify([run, ref]), JSON.stringify(record));
  }
  for (const c of commits) {
    if (c.acceptedHead)
      await store(c.acceptedHead.runId, c.acceptedHead.ref, { current: c.acceptedHead });
    for (const e of c.events) {
      if (e.type !== "artifact.recorded" || e.typeVersion !== 1) continue;
      const { manifest } = e.payload as import("@agentrail/contracts").ArtifactRecordedPayload;
      if (manifest.type !== "git/change" || !manifest.git?.branch || !manifest.git.commit) continue;
      const runId = manifest.producedBy.runId,
        ref = "refs/heads/" + manifest.git.branch;
      if (e.stream === "run:" + runId)
        await store(runId, ref, {
          adopted: {
            runId,
            ref,
            sha: manifest.git.commit,
            artifact: e.id,
            leaseId: outcomes.get(e.id),
          },
        });
    }
  }
}
async function retentionSweep<C extends Json, S extends Views>(
  tx: StoreTransaction,
  domain: Domain<C, S>,
  authority: CoordinatorAuthority,
  now: number,
) {
  const ledger = ledgerAt(await tx.history());
  const core = engine(
    { transaction: (f) => f(tx), close: async () => {} },
    authority.coordinator,
    domain,
    () => now,
    { identity: { key: authority.key, coordinator: authority.coordinator } },
  );
  for (const ref of ledger.snapshot().ordered) {
    const expiry = retentionExpiry(ref, ledger.team(), now);
    if (!expiry || ledger.tombstone(ref)) continue;
    if (authority.how === "recovery")
      await core.reconcileTombstones([{ stream: ref.stream, expiry }]);
    else
      await core.retentionTransaction(async (t, _now, append) => {
        await append(ref.stream, {
          type: "artifact.tombstoned",
          typeVersion: 2,
          payload: expiry as unknown as Json,
        });
        await t.put(
          "checkpoint",
          "retention-collection/" + ref.sha256,
          JSON.stringify({ hash: ref.sha256 }),
        );
      });
  }
}

export async function importMigration<C extends Json, S extends Views>(
  o: MigrationDestination<C, S>,
): Promise<ImportReport> {
  const s = o.storage;
  const stage = join(
    o.stagingParent,
    ".migration-" + digest(canonical([s.target, o.manifestDigest])).slice(7),
  );
  const stageKey = "migration/staging/v1",
    reportKey = "migration/report/v1";
  type Operation = { digest: Sha256; newObjects: Sha256[]; installationKey: string; node: string };
  async function cleanup() {
    // Recheck publication after an ambiguous COMMIT before removing any objects.
    // A killed importer leaves the same operation for its retry under the team lock.
    await inTarget(s, async (tx) => {
      const pending = await tx.get("projection", stageKey);
      if (!pending || (await tx.get("authority", reportKey))) return;
      const op: Operation = JSON.parse(pending);
      if (
        op.digest !== o.manifestDigest ||
        op.installationKey !== o.installation.key ||
        op.node !== o.node
      )
        return;
      await rm(stage, { recursive: true, force: true });
      if (s.blobs.remove)
        for (const hash of op.newObjects) if (await s.blobs.get(hash)) await s.blobs.remove(hash);
      await tx.removeProjection(stageKey);
    });
  }
  const { m } = await readBundle(o.dir, o.manifestDigest).catch(async (error) => {
    await cleanup();
    throw error;
  });
  const target = { key: o.installation.key, node: o.node };
  check(
    target.key === m.targetInstallationKey && target.node === m.targetNode,
    "destination installation mismatch",
  );
  check(
    m.cutover !== "recovery" || o.recovery,
    "offline recovery requires fenced inventory reservation",
  );
  async function verifyReservation() {
    if (m.cutover === "handoff") return undefined;
    check(o.recovery, "missing recovery inventory");
    const fence = await o.recovery(m.sourceAuthority, m.tip, target);
    check(
      fence?.confirmed.includes("old_coordinator_stopped") && !fence.burnedEpochs?.length,
      "invalid recovery fence",
    );
    return fence;
  }
  await verifyReservation();
  await inTarget(s, async (tx) => {
    await requireFullStore(tx);
    if (await tx.get("authority", reportKey)) return;
    check(!(await storedRole(tx)), "destination already initialized");
    const previous = await tx.get("projection", stageKey);
    if (previous) {
      check(JSON.parse(previous).digest === o.manifestDigest, "another import is staged");
      return;
    }
    const newObjects = [];
    for (const { hash } of m.blobs) if (!(await s.blobs.get(hash))) newObjects.push(hash);
    await o.claim(o.manifestDigest, s.target, m.sourceAuthority.epoch + 1);
    await tx.put(
      "projection",
      stageKey,
      canonical({
        digest: o.manifestDigest,
        newObjects,
        installationKey: o.installation.key,
        node: o.node,
      } satisfies Operation),
    );
  });
  try {
    return await inTarget(s, async (tx) => {
      await requireFullStore(tx);
      const saved = await tx.get("authority", reportKey);
      if (saved) {
        const r: ImportReport = JSON.parse(saved);
        check(
          verifyImportReport(r, m.targetInstallationKey) &&
            r.manifestDigest === o.manifestDigest &&
            canonical(s.target) === canonical(r.target),
          "destination already imported",
        );
        return r;
      }
      check(!(await storedRole(tx)), "destination already initialized");
      check(
        tx.entries && !(await tx.entries("orphan")).length,
        "destination has quarantined history",
      );
      const pending = await tx.get("projection", stageKey);
      check(
        pending && JSON.parse(pending).digest === o.manifestDigest,
        "missing import reservation",
      );
      await rm(stage, { recursive: true, force: true });
      await mkdir(stage, { mode: 0o700 });
      const { commits } = await readBundle(o.dir, o.manifestDigest, stage);
      const now = (o.clock ?? Date.now)();
      await replayPrefix(tx, o.domain, m.sourceAuthority, commits, now);
      const restored = [];
      for await (const c of orderedCommits(tx)) restored.push(c);
      const cut = await checkStore(tx, restored);
      const local = await verifyJournal(tx);
      same(local.tip, m.tip, "restored tip");
      same(local.baseline, m.baseline, "restored baseline");
      {
        const byHash = new Map(m.blobs.map((b) => [b.hash, b]));
        const objects = await visitBlobs(cut.events, async (hash) => {
          const entry = byHash.get(hash);
          check(entry, "missing staged blob");
          const data = await bytes(join(stage, hash.slice(7)), entry.sizeBytes);
          check(digest(data) === hash, "damaged staging file");
          if (!(await s.blobs.get(hash))) {
            check((await s.blobs.put(data, entry.mediaType)) === hash, "blob upload mismatch");
          }
          const copy = await s.blobs.get(hash);
          check(copy, "missing restored blob");
          return copy;
        });
        const actual = describe(restored, objects);
        same(actual.contents, m.contents, "restored inventories");
        const fence = await verifyReservation();
        if (!fence) await o.reserveHandoff?.(m.sourceAuthority, m.tip, target);
        const a = await promoteIn(tx, {
          target,
          adopted: m.tip,
          epoch: m.sourceAuthority.epoch + 1,
          now,
          missing: [],
          ...(fence && { fence }),
        });
        const promotionTip = (await verifyJournal(tx)).tip;
        await restoreAcceptedHeads(tx, restored);
        await retentionSweep(tx, o.domain, a, now);
        // Provenance stays outside the immutable envelopes and queue bodies.
        const provenance: ImportedRow = {
          imported: true,
          manifestDigest: o.manifestDigest,
          sourceTeam: m.sourceTeam,
        };
        async function mark(kind: ImportedRowKind, key: string) {
          await tx.put("checkpoint", `migration/${kind}/${key}`, canonical(provenance));
          same(await importedRow(tx, kind, key), provenance, "imported row marker");
        }
        for (const c of restored) await mark("commit", c.chain);
        for (const e of cut.events) await mark("event", e.id);
        for (const r of cut.receipts) await mark("receipt", r.key);
        for (const q of cut.rows) await mark(q.kind, q.key);
        for (const b of objects) {
          await tx.put(
            "checkpoint",
            `migration/blob/${b.hash}`,
            canonical({
              ...provenance,
              importedGeneration: m.sourceAuthority.epoch,
              cutoverAt: now,
            } satisfies ImportedRow),
          );
        }
        const r = o.installation.sign({
          manifestDigest: o.manifestDigest,
          target: s.target,
          adopted: m.tip,
          promotionTip,
          source: m.contents,
          restored: actual.contents,
          headChain: local.tip.chain,
          destinationEpoch: a.epoch,
          destinationWriter: a.writer,
          targetInstallationKey: target.key,
          imported: true,
          verified: true,
        });
        check(verifyImportReport(r, m.targetInstallationKey), "invalid report signature");
        await tx.put("authority", reportKey, canonical(r));
        await rm(stage, { recursive: true, force: true });
        await tx.removeProjection(stageKey);
        return r;
      }
    });
  } catch (error) {
    await cleanup();
    throw error;
  }
}
