import { createHash, randomUUID } from "node:crypto";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs as parseFlags } from "node:util";
import { type EventEnvelope, type Principal, validate } from "@agentrail/contracts";
import {
  type CommitRef,
  cancelHandoff as cancelIn,
  canonical,
  isReservedWriterId,
  type Json,
  type MissingBlobHold,
  mintWriterId,
  type OperatorFence,
  promoteIn,
  requireFullStore,
  resumeIn,
  type Successor,
  sameTip,
  storedRole,
  verifyJournal,
} from "@agentrail/core";
import type { EventStore, StoreTransaction } from "@agentrail/store";
import { type Candidate, listOrphans, type StandbyReadiness, syncPath } from "@agentrail/sync";
import { rebuildAcceptedHeads } from "@agentrail/workflow";

export type OperatorInventory = {
  version: 1;
  revision: number;
  maxCapabilityLifetimeMs: number;
  epochs: {
    epoch: number;
    key: string;
    writer: string;
    adopted?: CommitRef;
    status: "active" | "retired" | "burned";
  }[];
  candidates: (Candidate & { transportKey?: string })[];
  holders: string[];
};
export async function readInventory(path: string): Promise<OperatorInventory> {
  const i = JSON.parse(await readFile(path, "utf8")) as OperatorInventory;
  if (
    i.version !== 1 ||
    !Number.isSafeInteger(i.revision) ||
    i.revision < 0 ||
    !Number.isSafeInteger(i.maxCapabilityLifetimeMs) ||
    i.maxCapabilityLifetimeMs <= 0 ||
    !Array.isArray(i.holders) ||
    i.holders.some((h) => typeof h !== "string" || !h) ||
    !Array.isArray(i.epochs) ||
    !i.epochs.length ||
    i.epochs.some(
      (e, n) =>
        e.epoch !== n + 1 ||
        !e.key ||
        !e.writer ||
        !["active", "retired", "burned"].includes(e.status),
    ) ||
    !Array.isArray(i.candidates) ||
    i.candidates.length !== 1 ||
    !i.candidates[0]?.key ||
    !i.candidates[0]?.node ||
    (i.candidates[0].transportKey !== undefined &&
      (typeof i.candidates[0].transportKey !== "string" || !i.candidates[0].transportKey)) ||
    isReservedWriterId(i.candidates[0].node)
  )
    throw new Error("invalid operator inventory");
  return i;
}

/** SQLite holds the process lock around JSON CAS. Closing or losing the connection releases it. */
export async function updateInventory(
  path: string,
  expected: number,
  change: (current: OperatorInventory) => void,
) {
  const driver = process.versions.bun
    ? await import("@agentrail/store/sqlite-bun")
    : await import("@agentrail/store/sqlite-node");
  const lock = driver.open(path + ".lock");

  const tmp = path + "." + randomUUID();
  try {
    lock.prepare("begin immediate").run([]);
    const i = await readInventory(path);
    if (i.revision !== expected) throw new Error("inventory revision conflict");
    change(i);
    i.revision++;
    const f = await open(tmp, "wx", 0o600);
    try {
      await f.writeFile(JSON.stringify(i) + "\n");
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(tmp, path);
    await syncPath(dirname(path));
    return i;
  } finally {
    await rm(tmp, { force: true });
    lock.close();
  }
}
type Inspection = { readiness: StandbyReadiness; holds: MissingBlobHold[] };
export type PromotionOptions = {
  store: EventStore;
  target: Successor;
  inventory: string;
  inspect: (tx: StoreTransaction, adopted: CommitRef) => Promise<Inspection>;
  // Deployment independently closes each holder or waits through its verified lifetime cap.
  sweepRetention: (tx: StoreTransaction) => Promise<void>;
  fenceHolders: (
    inventory: Readonly<OperatorInventory>,
    fence: OperatorFence,
  ) => Promise<{ isolated: boolean; required: OperatorFence["confirmed"]; closed: string[] }>;
  fence?: OperatorFence;
  allowMissingBlobs?: boolean;
  expectedTip?: CommitRef;
  clock?: () => number;
};
export async function promoteCoordinator(o: PromotionOptions) {
  const i = await readInventory(o.inventory);
  const candidate = i.candidates[0];
  if (candidate?.key !== o.target.key || candidate.node !== o.target.node)
    throw new Error("candidate binding mismatch");
  const prep = await o.store.transaction(async (tx) => {
    await requireFullStore(tx);
    const stored = await storedRole(tx);
    if (
      stored?.role === "coordinator" &&
      stored.authority.how !== "initial" &&
      stored.authority.key === o.target.key &&
      stored.authority.coordinator === o.target.node
    )
      return { done: stored.authority } as const;
    if (stored?.role !== "replica" || !stored.baseline) throw new Error("standby_not_ready");
    const prefix = await verifyJournal(tx);
    const bound = stored.following;
    if (!bound || (o.expectedTip && !sameTip(o.expectedTip, prefix.tip))) throw new Error("fork");
    if (
      !o.fence &&
      (prefix.retired?.key !== candidate.key || prefix.retired.node !== candidate.node)
    )
      throw new Error("missing retirement proof");
    return { prefix, bound } as const;
  });
  if (prep.done) {
    const latest = i.epochs.at(-1);
    if (
      latest?.key !== prep.done.key ||
      latest.epoch !== prep.done.epoch ||
      latest.status !== "active"
    )
      throw new Error("inventory contains a newer epoch");
    return prep.done;
  }
  const { prefix, bound } = prep;
  const old = i.epochs[prefix.authority.epoch - 1];
  if (!old || old.status === "burned" || old.writer !== bound.writer || old.key !== bound.key)
    throw new Error("inventory lineage mismatch");
  if (o.fence) {
    const evidence = await o.fenceHolders(i, o.fence);
    if (
      !evidence.isolated ||
      !o.fence.confirmed.includes("old_coordinator_stopped") ||
      evidence.required.some((c) => !o.fence?.confirmed.includes(c)) ||
      i.holders.some((h) => !evidence.closed.includes(h))
    )
      throw new Error("operator fence incomplete");
  }
  const burned = o.fence?.burnedEpochs ?? [];
  const epoch = old.epoch + burned.length + 1;
  const writer = mintWriterId(epoch, o.target.key);
  if (burned.some((n, j) => n !== old.epoch + j + 1 || !i.epochs[n - 1]))
    throw new Error("unknown burned epoch");
  const latest = i.epochs.at(-1)!;
  const reserved =
    latest.epoch === epoch &&
    latest.status === "active" &&
    latest.key === candidate.key &&
    latest.writer === writer &&
    sameTip(latest.adopted, prefix.tip);
  if (!reserved && (latest.epoch !== epoch - 1 || i.epochs.some((e) => e.key === candidate.key)))
    throw new Error("inventory contains a newer epoch or reused key");
  return o.store.transaction(async (tx) => {
    await requireFullStore(tx);
    const { readiness, holds } = await o.inspect(tx, prefix.tip);
    const distinct = new Set(holds.flatMap((h) => h.missing));
    if (
      distinct.size !== readiness.missingBlobs ||
      holds.some((h) => !h.runId || !h.missing.length) ||
      (readiness.ready && (!readiness.caughtUp || distinct.size))
    )
      throw new Error("standby_not_ready");
    if (
      o.fence ? readiness.missingBlobs && (!o.allowMissingBlobs || !holds.length) : !readiness.ready
    )
      throw new Error("standby_not_ready");
    // The store transaction rolls back if CAS fails. A crash after reservation can retry only this exact prefix/key.
    const a = await promoteIn(tx, {
      target: o.target,
      adopted: prefix.tip,
      epoch,
      now: (o.clock ?? Date.now)(),
      missing: holds,
      ...(o.fence ? { fence: o.fence } : {}),
      ...(o.allowMissingBlobs ? { allowMissingBlobs: true } : {}),
    });
    if (o.fence) await o.sweepRetention(tx);
    await rebuildAcceptedHeads(tx);
    await updateInventory(o.inventory, i.revision, (current) => {
      if (reserved) return;
      current.epochs[old.epoch - 1]!.status = "retired";
      for (const n of burned) current.epochs[n - 1]!.status = "burned";
      current.epochs.push({
        epoch,
        key: candidate.key,
        writer,
        adopted: prefix.tip,
        status: "active",
      });
    });
    return a;
  });
}
export async function cancelHandoff(
  store: EventStore,
  operation: string,
  quiesce: (operation: string) => Promise<boolean>,
) {
  if (!(await quiesce(operation))) throw new Error("outstanding grants have not been quiesced");
  await store.transaction((tx) => cancelIn(tx, operation));
}
export const resumeCoordinator = (
  store: EventStore,
  target: Successor,
  by: Principal,
  reviewed?: readonly string[],
  now = Date.now(),
) => store.transaction((tx) => resumeIn(tx, target, by, reviewed, now));
export { listOrphans } from "@agentrail/sync";

/** Persist the operation before POST. A lost final reply reuses it after either installation restarts. */
export async function handoffCoordinator(
  o: PromotionOptions & {
    pull: () => Promise<CommitRef>;
    post: (
      req: import("@agentrail/sync").HandoffRequest,
    ) => Promise<
      import("@agentrail/workflow").Result<
        import("@agentrail/sync").HandoffResult,
        import("@agentrail/sync").SyncError
      >
    >;
  },
) {
  const inventory = await readInventory(o.inventory);
  if (o.fence) throw new Error("planned handoff cannot use a recovery fence");
  const prior = await o.store.transaction(storedRole);
  if (prior?.role === "coordinator") return promoteCoordinator(o);
  const checkpoint = await o.pull();
  const intent = await o.store.transaction(async (tx) => {
    await requireFullStore(tx);
    const stored = await storedRole(tx);
    if (
      stored?.role === "coordinator" &&
      stored.authority.how === "handoff" &&
      stored.authority.key === o.target.key
    )
      return { done: stored.authority } as const;
    if (stored?.role !== "replica" || !stored.following || !stored.baseline)
      throw new Error("standby_not_ready");
    const prefix = await verifyJournal(tx);
    if (!sameTip(prefix.tip, checkpoint) || !(await o.inspect(tx, checkpoint)).readiness.ready)
      throw new Error("standby_not_ready");
    if (prefix.retired?.key === o.target.key && prefix.retired.node === o.target.node)
      return { final: checkpoint } as const;
    const a = stored.following;
    const candidate = inventory.candidates[0]!;
    if (
      candidate.key !== o.target.key ||
      candidate.node !== o.target.node ||
      inventory.epochs.at(-1)?.key !== a.key ||
      inventory.epochs.at(-1)?.epoch !== a.epoch ||
      inventory.epochs.some((e) => e.key === candidate.key)
    )
      throw new Error("inventory conflict");
    mintWriterId(a.epoch + 1, candidate.key);
    const k = "intent:" + a.epoch + ":" + candidate.key;
    const operation = (await tx.get("authority", k)) ?? randomUUID();
    await tx.put("authority", k, operation);
    return { req: { operation, epoch: a.epoch, successor: o.target, checkpoint } } as const;
  });
  if (intent.done) return promoteCoordinator(o);
  if (intent.final) return promoteCoordinator({ ...o, expectedTip: intent.final });
  const req = intent.req;
  const until = performance.now() + inventory.maxCapabilityLifetimeMs + 60_000;
  let answer = await o.post(req);
  // A drain can journal releases or settlements. Pin through the new tip before
  // acknowledging it. A holder that has not answered can lapse during this wait.
  while (!answer.ok && answer.error.code === "standby_not_ready" && performance.now() < until) {
    const delay = Math.max(1, Math.min(1000, answer.error.retryAfterMs ?? 1000));
    await new Promise((resolve) => setTimeout(resolve, delay));
    const tip = await o.pull();
    await o.store.transaction(async (tx) => {
      if (
        !sameTip((await verifyJournal(tx)).tip, tip) ||
        !(await o.inspect(tx, tip)).readiness.ready
      )
        throw Error("standby_not_ready");
    });
    answer = await o.post({ ...req, checkpoint: tip });
  }
  if (!answer.ok) {
    if (answer.error.canceledOperation === intent.req.operation)
      await o.store.transaction(async (tx) => {
        const k = `intent:${intent.req.epoch}:${intent.req.successor.key}`;
        if ((await tx.get("authority", k)) === intent.req.operation)
          await tx.put("authority", k, randomUUID());
      });
    throw new Error(answer.error.code);
  }
  const final = await o.pull();
  if (!sameTip(final, answer.value.final)) throw new Error("standby_not_ready");
  return promoteCoordinator({ ...o, expectedTip: final });
}

type Decision = "delivered" | "retry" | "hold";
const isDecision = (s: string | undefined): s is Decision =>
  s === "delivered" || s === "retry" || s === "hold";
export type CoordinatorArgs =
  | { kind: "handoff" }
  | { kind: "pending" }
  | { kind: "resume"; confirmed: boolean; reviews: { key: string; decision: Decision }[] }
  | { kind: "orphans"; exportPath?: string }
  | { kind: "import"; path: string }
  | { kind: "reconcile"; key: string; decision: Decision; note?: string; result?: Json }
  | { kind: "repair-blobs"; from?: string }
  | { kind: "cancel"; operation: string }
  | { kind: "recover"; confirmed: OperatorFence["confirmed"]; allowMissingBlobs: boolean };
export const COORDINATOR_USAGE =
  "factory coordinator promote [--recover --confirm <checks> [--allow-missing-blobs]] | handoff cancel <operation> | pending | reconcile <key> --decision delivered|retry|hold [--note <text>] [--result <json>] | repair-blobs [--from <dir>] | resume [--confirm-orphans-checked] [--review <key>=<decision>] | orphans [--export <path> | --import <path>]";
export function fenceChecks(s: string | undefined): OperatorFence["confirmed"] | undefined {
  if (!s) return;
  const checks = s.split(",");
  if (
    !checks.includes("old_coordinator_stopped") ||
    new Set(checks).size !== checks.length ||
    checks.some(
      (c) => !["old_coordinator_stopped", "forge_key_rotated", "model_keys_rotated"].includes(c),
    )
  )
    return;
  return checks as OperatorFence["confirmed"];
}
export function parseCoordinatorArgs(
  argv: string[],
):
  | { command: "coordinator"; args: CoordinatorArgs }
  | { command: "error"; message: string }
  | { command: "help" } {
  if (argv.includes("--help") || argv.includes("-h")) return { command: "help" };
  const [verb, ...rest] = argv;
  const bad = { command: "error", message: COORDINATOR_USAGE } as const;
  const parsed = (args: CoordinatorArgs) => ({ command: "coordinator" as const, args });
  try {
    if (verb === "pending" && !rest.length) return parsed({ kind: verb });
    if (verb === "orphans") {
      if (!rest.length) return parsed({ kind: verb });
      if (rest.length !== 2 || !rest[1]) return bad;
      if (rest[0] === "--export") return parsed({ kind: verb, exportPath: rest[1] });
      if (rest[0] === "--import") return parsed({ kind: "import", path: rest[1] });
      return bad;
    }
    if (verb === "repair-blobs") {
      const { values } = parseFlags({ args: rest, options: { from: { type: "string" } } });
      return parsed({ kind: verb, ...(values.from && { from: values.from }) });
    }
    if (verb === "reconcile" && rest[0]) {
      const { values } = parseFlags({
        args: rest.slice(1),
        options: {
          decision: { type: "string" },
          note: { type: "string" },
          result: { type: "string" },
        },
      });
      if (values.result !== undefined && values.decision !== "delivered") return bad;
      return isDecision(values.decision)
        ? parsed({
            kind: verb,
            key: rest[0],
            decision: values.decision,
            ...(values.note && { note: values.note }),
            ...(values.result !== undefined && { result: JSON.parse(values.result) }),
          })
        : bad;
    }
    if (verb === "resume") {
      const { values } = parseFlags({
        args: rest,
        options: {
          review: { type: "string", multiple: true },
          "confirm-orphans-checked": { type: "boolean" },
        },
      });
      const reviews = [];
      for (const review of values.review ?? []) {
        const i = review.lastIndexOf("=");
        const decision = review.slice(i + 1);
        if (i < 1 || !isDecision(decision)) return bad;
        reviews.push({ key: review.slice(0, i), decision });
      }
      return parsed({ kind: verb, reviews, confirmed: !!values["confirm-orphans-checked"] });
    }
  } catch {
    return bad;
  }
  if (verb === "handoff" && rest.length === 2 && rest[0] === "cancel" && rest[1])
    return { command: "coordinator", args: { kind: "cancel", operation: rest[1] } };
  if (verb !== "promote") return bad;
  if (!rest.length) return { command: "coordinator", args: { kind: "handoff" } };
  try {
    const { values } = parseFlags({
      args: rest,
      options: {
        recover: { type: "boolean" },
        confirm: { type: "string" },
        "allow-missing-blobs": { type: "boolean" },
      },
    });
    const confirmed = fenceChecks(values.confirm);
    return values.recover && confirmed
      ? {
          command: "coordinator",
          args: {
            kind: "recover",
            confirmed,
            allowMissingBlobs: values["allow-missing-blobs"] ?? false,
          },
        }
      : bad;
  } catch {
    return bad;
  }
}

/** Facts come from the deployment inventory's management channels after operator isolation. */
export type HolderFenceEvidence = {
  holder: string;
  /** Verified isolation of issuance, renewal and delayed installs. */
  isolatedAt: number;
  /** An enforcing process acknowledged that grants, streams and upstream access all ended. */
  revoked: boolean;
  /** Includes skew and delayed/upstream expiry. False requires positive revocation. */
  bounded: boolean;
  rotate: ("forge_key_rotated" | "model_keys_rotated")[];
};
export function assessHolderFence(
  i: Readonly<OperatorInventory>,
  oldInstallationsIsolated: boolean,
  evidence: readonly HolderFenceEvidence[],
  now: number,
) {
  const required: OperatorFence["confirmed"] = ["old_coordinator_stopped"];
  const closed: string[] = [];
  for (const holder of i.holders) {
    const matches = evidence.filter((e) => e.holder === holder);
    const e = matches[0];
    if (
      matches.length !== 1 ||
      !e ||
      !Number.isSafeInteger(e.isolatedAt) ||
      e.isolatedAt > now ||
      e.isolatedAt < 0
    )
      continue;
    required.push(...e.rotate);
    if (e.revoked || (e.bounded && now - e.isolatedAt >= i.maxCapabilityLifetimeMs))
      closed.push(holder);
  }
  return { isolated: oldInstallationsIsolated, required: [...new Set(required)], closed };
}

type TombstoneWriter = {
  reconcileTombstones(items: readonly ReturnType<typeof tombstoneItem>[]): Promise<void>;
};

/** Each tombstone gets a bounded journal commit. Replaying a partial local sweep is idempotent. */
export async function reconcileOrphans(store: EventStore, core: TombstoneWriter) {
  const archives = await listOrphans(store);
  for (const archive of archives)
    for (const event of archive.tombstones) await core.reconcileTombstones([tombstoneItem(event)]);
  return archives;
}

function tombstoneItem(event: EventEnvelope) {
  const checked = validate("Event", event);
  if (!checked.ok || checked.value.type !== "artifact.tombstoned")
    throw Error("invalid quarantined tombstone");
  const e = checked.value;
  return e.typeVersion === 2
    ? { stream: e.stream, expiry: e.payload }
    : { stream: e.stream, ...e.payload };
}

const manifestDigest = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");

export async function exportOrphans(store: EventStore, path: string) {
  const archives = (await listOrphans(store)).map(({ id, adopted, end, tombstones }) => ({
    id,
    adopted,
    end,
    tombstones,
  }));
  const manifest = { format: "factory-quarantine/v1", archives };
  const checksum = manifestDigest(manifest);
  await writeFile(path, JSON.stringify({ manifest, checksum }) + "\n", { flag: "wx", mode: 0o600 });
  return { archives: archives.length, checksum };
}

export async function importOrphans(
  store: EventStore,
  target: Successor,
  writer: (tx: StoreTransaction) => TombstoneWriter,
  path: string,
) {
  const { manifest, checksum } = JSON.parse(await readFile(path, "utf8"));
  if (
    manifest?.format !== "factory-quarantine/v1" ||
    !Array.isArray(manifest.archives) ||
    checksum !== manifestDigest(manifest)
  )
    throw Error("invalid quarantine manifest or checksum");
  return store.transaction(async (tx) => {
    const role = await storedRole(tx);
    if (
      role?.role !== "coordinator" ||
      role.lifecycle?.state !== "recovering" ||
      role.authority.how !== "recovery" ||
      role.authority.key !== target.key ||
      role.authority.coordinator !== target.node
    )
      throw Error("recovering coordinator required");
    const { adopted, epoch } = role.authority;
    const archives = (manifest.archives as Awaited<ReturnType<typeof listOrphans>>).filter((a) =>
      sameTip(a.adopted, adopted),
    );
    if (!archives.length) throw Error("no peer quarantine records for adopted checkpoint");
    const items = archives.flatMap((a) => a.tombstones.map(tombstoneItem));
    const core = writer(tx);
    for (const item of items) await core.reconcileTombstones([item]);
    await tx.put("authority", `peer-quarantine:${epoch}`, checksum);
    return { archives: archives.length, tombstones: items.length, checksum };
  });
}
