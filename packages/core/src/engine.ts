import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  type Actor,
  type ArtifactTombstonedV2Payload,
  type EventEnvelope,
  type EventId,
  formatEventId,
  type NodeId,
  type Sha256,
  validate,
} from "@agentrail/contracts";
import { type EventStore, journal, type Pending, type StoreTransaction } from "@agentrail/store";
import {
  attemptsOf,
  earlierAttempt,
  effectKeyOf,
  legacyEffects,
  link,
  recordAttempt,
} from "./attempts.ts";
import {
  adopt,
  follow,
  type Identity,
  initial,
  PromotedStore,
  populated,
  promoted,
  type Self,
  standing,
  storedRole,
  storeRole,
} from "./authority.ts";
import { tick, validClock } from "./clock.ts";
import {
  type Baseline,
  COMMIT_LIMITS,
  type CommandReceipt,
  type CommitRef,
  chained,
  commandDigest,
  type EffectAttempt,
  genesis,
  type IngestResult,
  isReservedWriterId,
  type QueueChange,
  validAuthority,
  validCommit,
  validDigest,
} from "./commit.ts";
import type { Command, Domain, Effect, Fact, Fence, Json, Lease, Views } from "./domain.ts";
import { validEnvelope } from "./envelope.ts";
import { encode } from "./json.ts";
import { deadline, heldNow, leases, permits } from "./leases.ts";
import { emptyLineage, extendLineage } from "./lineage.ts";
import {
  appendCommit,
  CommitTooLarge,
  commitBytes,
  freshClock,
  head,
  importLegacy,
  locate,
  page,
  store as storeCommit,
} from "./log.ts";
import { projectionStore } from "./projections.ts";
import {
  missingForStream,
  pendingReview,
  repairMissing,
  requireFullStore,
  tombstoneKey,
} from "./promotion.ts";

const component: Actor = { kind: "system", component: "coordinator" };
/** The most due rows `dispatch` reads at a time while it passes held rows over. */
const DUE_PAGE = 4096;

export type EngineOptions = {
  /** A false decision guard consumes the command without producing facts. Throw to roll back. */
  allowDecision?(tx: StoreTransaction, command: Readonly<Command<Json>>): Promise<boolean>;
  /** Resolve opaque execution inputs inside the decision transaction. */
  prepareRunView?(tx: StoreTransaction, run: Json, now: number): Promise<Json>;
  /** Stage immutable content before the event is validated, projected, or journaled. */
  prepareFact?(
    tx: StoreTransaction,
    fact: Fact,
    command: Readonly<Command<Json>>,
    views: Readonly<Views>,
    now: number,
  ): Promise<Fact>;
  /** Phase 1's `ingest`: the one origin that may relay user-attributed events. */
  coordinatorNode?: string;
  maxPeerSkewMs?: number;
  /**
   * `replica`: this engine never writes. It follows one coordinator and ingests its commits
   * (`ingestCommit`). Default `coordinator`.
   */
  role?: "coordinator" | "replica";
  /**
   * The coordinator's transport identity, in team mode. It goes into the log's `start` commit,
   * or is bound to a store whose `start` was written in solo mode. An engine started under
   * another may not write the store: a store copied to a second machine is not a second
   * coordinator.
   */
  identity?: Identity;
  /** Largest commit this engine writes (`COMMIT_LIMITS.commitBytes`). */
  maxCommitBytes?: number;
  /** How often `appended` looks for commits another engine on the store wrote. */
  appendPollMs?: number;
  /** This process's monotonic clock, in ms: what a redelivery's wait is measured on. */
  monotonic?: () => number;
};

export type Handled =
  | { ok: true; ids: EventId[] }
  | {
      ok: false;
      error:
        | "stale-fence"
        | "worker-command-denied"
        | "key-conflict"
        /** This engine may not write the store: it is a replica's, or another coordinator's. */
        | "not-authority"
        /** The store's HLC is further ahead of this node's clock than the allowed skew. */
        | "clock-ahead"
        /** The decision's commit would be over `maxCommitBytes`. Nothing was written. */
        | "too-large";
    };

/**
 * An outbox row as `dispatch` hands it to the receiver, with its delivery attempt. `previous`:
 * the attempt before it, on this row or, when it has none, on an earlier row of the same effect.
 */
export type Delivered = Effect & { attempt: EffectAttempt; previous?: EffectAttempt };

/** Leaves a transaction, rolling it back, with a result its caller returns. */
class Refusal extends Error {
  readonly value: unknown;
  constructor(value: unknown) {
    super("refused");
    this.value = value;
  }
}

/** What a transaction has written so far that its commit must carry. */
type Draft = {
  now: number;
  events: EventEnvelope[];
  receipts: CommandReceipt[];
  queue: QueueChange[];
  /** Set by work that stores a commit itself (`ingestCommit`). */
  stored: boolean;
};

/** Shared by engines using the same store handle, including the workflow and API writers. */
const commitListeners = new WeakMap<EventStore, Set<() => void>>();

export function engine<C extends Json, S extends Views>(
  store: EventStore,
  node: string,
  domain: Domain<C, S>,
  clock = Date.now,
  {
    allowDecision,
    prepareFact,
    prepareRunView,
    coordinatorNode = node,
    maxPeerSkewMs = 300_000,
    role = "coordinator",
    identity,
    maxCommitBytes = COMMIT_LIMITS.commitBytes,
    appendPollMs = 250,
    monotonic = () => performance.now(),
  }: EngineOptions = {},
) {
  formatEventId(node, 1);
  if (isReservedWriterId(node) || (identity && isReservedWriterId(identity.coordinator)))
    throw new Error("reserved node id");
  if (!Number.isSafeInteger(maxPeerSkewMs) || maxPeerSkewMs < 0)
    throw new RangeError("invalid maximum peer skew");
  const self: Self = { node, role, ...(identity ? { identity } : {}) };
  const projections = projectionStore(
    store,
    domain.projections,
    async (tx) => !store.readOnly && (await standing(tx, self)).writes,
  );
  const { transaction, state } = projections;
  /** This engine instance: new at every start. */
  const incarnation = randomUUID();
  /** This instance's monotonic clock when it started. */
  const started = monotonic();
  /**
   * When an effect this instance took may be delivered again, on that clock: by the effect's
   * key, or by the row's own when it has none. Only effects that wait are kept, until then.
   */
  const waits = new Map<string, number>();
  /**
   * The rows `dispatch` is passing over, and until when on that clock. A hold lives here and
   * nowhere else: it changes no row, so the queue a replica holds stays the coordinator's.
   */
  const held = new Map<string, number>();
  /**
   * What a Phase 1 store left of its effects, fixed once the store is migrated. `rows`: the
   * outbox rows its migration carried. `asked`: the effects (by `effectKey`) its history asked
   * for, as this engine's domain reads the events now.
   *
   * Neither is anything the migrating engine's domain said. A local factory runs two engines on
   * its store, and whichever opens it first migrates it: when that is the server's catalog
   * writer, whose domain names no effect, the engine that delivers must still know them. So the
   * migration keeps only what the store says by itself (the carried rows' keys, and how many
   * events the baseline holds), and each engine reads the rest with its own domain.
   */
  const phase1: { rows?: Set<string>; asked?: Set<string> } = {};
  const carriedRows = async (tx: StoreTransaction) => {
    phase1.rows ??= new Set(await legacyEffects(tx));
    return phase1.rows;
  };
  /**
   * Read once, when a row first needs it: the baseline's events are the store's first ones, in
   * log order. An event this domain doesn't accept is another engine's, and asks it for nothing.
   */
  async function askedBefore(tx: StoreTransaction) {
    if (phase1.asked) return phase1.asked;
    const asked = new Set<string>();
    let left = (await storedRole(tx))?.baseline?.events ?? 0;
    for (let after: number | string = 0; left > 0; ) {
      const events = await tx.historyPage(after, Math.min(left, 256));
      if (events.length === 0) break;
      left -= events.length;
      for (const { position, event } of events) {
        after = position;
        if (!accepted(event)) continue;
        for (const { effectKey } of domain.intents?.(event).effects ?? [])
          if (effectKey !== undefined) asked.add(effectKey);
      }
    }
    phase1.asked = asked;
    return asked;
  }
  /** Whether this engine has seen the store past its `start`. */
  let settled = false;
  const waiters = commitListeners.get(store) ?? new Set<() => void>();
  commitListeners.set(store, waiters);

  /**
   * One store transaction. Recorded (the default): every event appended, receipt written and
   * queue row enqueued, attempted, finished or failed in it becomes one commit, in the same
   * transaction: all of it lands, or none. Not recorded: reads, and state local to this store.
   */
  async function run<T>(
    work: (tx: StoreTransaction, draft: Draft) => Promise<T>,
    recorded = true,
  ): Promise<T> {
    let wrote = false;
    let result: T;
    try {
      result = await transaction(async (raw) => {
        const now = clock();
        if (!settled && (await open(raw, now))) wrote = true;
        const draft: Draft = { now, events: [], receipts: [], queue: [], stored: false };
        const out = await work(recorded ? recording(raw, draft) : raw, draft);
        if (recorded && (await seal(raw, draft))) wrote = true;
        if (draft.stored) wrote = true;
        return out;
      });
    } catch (error) {
      if (error instanceof Refusal) return error.value as T;
      throw error;
    }
    settled = true;
    if (wrote) {
      for (const wake of [...waiters]) {
        try {
          void Promise.resolve(wake()).catch(() => undefined);
        } catch {
          // The commit is durable. One observer cannot fail the writer or other observers.
        }
      }
    }
    return result;
  }
  /**
   * A coordinator's first transaction on a store: the log's `start` commit, after the legacy
   * commits of whatever Phase 1 left (ADR-0018). One transaction, so a store is either as Phase
   * 1 left it or fully migrated. Returns whether it wrote.
   *
   * A replica's engine writes nothing here, whatever the store holds and whatever identity its
   * options name: it starts no log, migrates nothing and binds nothing. A store becomes a
   * replica's when it first follows a coordinator, and only an empty one does (`adopt`).
   */
  async function open(tx: StoreTransaction, now: number) {
    const stored = await storedRole(tx);
    if (role === "replica" || stored?.role === "replica") return false;
    // Before the migration and before any binding: a refused store is left as it was.
    await requireFullStore(tx);
    const refused = await promoted(tx, self, stored);
    if (refused) throw new PromotedStore(refused.generation, refused.bound);
    if (stored) {
      // A store started in solo mode takes the first transport identity it is run under.
      const { key, coordinator, writer } = stored.authority;
      const solo = key === "" && coordinator === writer;
      if (identity && !stored.identity && solo) await storeRole(tx, { ...stored, identity });
      return false;
    }
    const baseline = await importLegacy(tx, node, now, maxCommitBytes);
    const authority = initial(self);
    const hlc = await freshClock(tx, node, now);
    const change = { kind: "start", authority, baseline } as const;
    const start = { writer: node, hlc, events: [], authority: change };
    await appendCommit(tx, start, Number.POSITIVE_INFINITY);
    await storeRole(tx, { role: "coordinator", authority, baseline });
    return true;
  }
  function recording(tx: StoreTransaction, draft: Draft): StoreTransaction {
    return {
      ...tx,
      async append(event) {
        await tx.append(event);
        draft.events.push(event);
      },
      async enqueue(row) {
        await tx.enqueue(row);
        const { kind, key, due, body } = row;
        draft.queue.push({ op: "enqueue", row: { kind, key, due, body } });
      },
      async finish(kind, key) {
        const finished = await tx.finish(kind, key);
        if (finished) draft.queue.push({ op: "finish", kind, key });
        return finished;
      },
      async failTimer(key) {
        await tx.failTimer(key);
        draft.queue.push({ op: "fail", kind: "timer", key });
      },
    };
  }
  async function seal(tx: StoreTransaction, draft: Draft) {
    const { events, receipts, queue } = draft;
    if (events.length + receipts.length + queue.length === 0) return false;
    const stored = await storedRole(tx);
    if (stored?.role !== "coordinator") throw new Error("only a coordinator's store is written");
    // One log, one writer: the node id the store was started under.
    const writer = stored.authority.writer;
    const hlc = events.at(-1)?.hlc ?? (await freshClock(tx, writer, draft.now));
    await appendCommit(
      tx,
      {
        writer,
        hlc,
        events,
        ...(receipts.length ? { receipts } : {}),
        ...(queue.length ? { queue } : {}),
      },
      maxCommitBytes,
    );
    return true;
  }
  async function draining(tx: StoreTransaction, operation: string) {
    return (
      (await standing(tx, self)).state.state === "handing_off" &&
      (await tx.get("authority", "operation")) === operation
    );
  }
  /** Refuse writes when authority or the local clock cannot admit them. */
  async function gate(tx: StoreTransaction, now: number, operation?: string) {
    if (
      !(operation === undefined ? (await standing(tx, self)).writes : await draining(tx, operation))
    )
      return "not-authority" as const;
    // A clock that jumped forward and came back leaves the HLC ahead. Writing on would put every
    // later event further ahead than a replica accepts, so a coordinator that replicas follow
    // waits for its wall clock (ADR-0013). Solo mode has no replica to protect and writes on, as
    // Phase 1 did.
    if (!identity) return undefined;
    const hlc = await tx.get("clock", "hlc");
    if (hlc !== undefined && Number(hlc.slice(0, 16)) > now + maxPeerSkewMs)
      return "clock-ahead" as const;
    return undefined;
  }

  async function append(tx: StoreTransaction, e: EventEnvelope, local: boolean) {
    await tx.append(e);
    await projections.apply(tx, e);
    const prior = await tx.get("clock", "hlc");
    if (!prior || e.hlc > prior) await tx.put("clock", "hlc", e.hlc);
    if (!local) return;
    const intents = domain.intents?.(e);
    const origin = {
      cause: e.id,
      stream: e.stream,
      ...(e.correlationId === undefined ? {} : { correlationId: e.correlationId }),
    };
    for (const { key, request, redeliverAfterMs, effectKey } of intents?.effects ?? []) {
      if (redeliverAfterMs !== undefined && !(redeliverAfterMs >= 0))
        throw new RangeError("invalid redelivery wait");
      if (effectKey !== undefined && (typeof effectKey !== "string" || effectKey === ""))
        throw new RangeError("invalid effect key");
      const wait = redeliverAfterMs === undefined ? {} : { redeliverAfterMs };
      const same = effectKey === undefined ? {} : { effectKey };
      const body = encode({ ...origin, key, request, ...wait, ...same });
      await tx.enqueue({ kind: "effect", key, due: 0, body });
      if (effectKey !== undefined) await link(tx, effectKey, key);
    }
    for (const { key, event, due } of intents?.timers ?? []) {
      if (!Number.isSafeInteger(due) || due < 0) throw new RangeError("invalid timer deadline");
      const preview = await makeEvent(tx, event, e.stream, component, e.correlationId, e.id);
      if (!validEnvelope(preview) || !accepted(preview)) throw new TypeError("Invalid timer event");
      await tx.enqueue({ kind: "timer", key, due, body: encode({ ...origin, event }) });
    }
    for (const key of intents?.cancelTimers ?? []) await tx.finish("timer", key);
  }
  /** Whether the domain records the outcomes of effects on this stream in its own events. */
  const owns = (stream: string) => domain.ownsOutcomes?.(stream) ?? domain.completed !== undefined;
  function accepted(e: EventEnvelope) {
    // A domain that records effect outcomes itself owns every event type, these included.
    if (owns(e.stream) || (e.type !== "effect.succeeded" && e.type !== "effect.result_invalid"))
      return domain.accepts(e);
    const payload = e.payload;
    return (
      e.typeVersion === 1 &&
      !!e.causationId &&
      typeof payload === "object" &&
      payload !== null &&
      "key" in payload &&
      typeof payload.key === "string" &&
      (e.type === "effect.result_invalid" || "result" in payload)
    );
  }
  async function makeEvent(
    tx: StoreTransaction,
    fact: Fact,
    stream: string,
    actor: Actor,
    correlationId?: string,
    cause?: EventId,
    // A decision's events carry the time the decision was made, not a later reading.
    now = clock(),
  ) {
    const role = await storedRole(tx);
    const author =
      role?.role === "coordinator" && role.authority.how !== "initial"
        ? role.authority.writer
        : node;
    const seq = ((await tx.latest(author))?.seq ?? 0) + 1;
    const { causationId: own, ...body } = fact;
    const causationId = own ?? cause;
    const event: EventEnvelope = {
      ...body,
      stream,
      actor,
      seq,
      node: author,
      id: formatEventId(author, seq),
      hlc: tick(author, now, await tx.get("clock", "hlc")),
      occurredAt: new Date(now).toISOString(),
      ...(causationId === undefined ? {} : { causationId }),
      ...(correlationId === undefined ? {} : { correlationId }),
    };
    return JSON.parse(encode(event)) as EventEnvelope;
  }
  async function emit(tx: StoreTransaction, event: EventEnvelope) {
    if (
      event.type === "node.joined" &&
      isReservedWriterId((event.payload as { node: string }).node)
    )
      throw new Error("reserved node id");
    if (!validEnvelope(event) || !accepted(event))
      throw new TypeError("Domain emitted invalid event");
    await append(tx, event, true);
    return event.id;
  }

  async function handle(
    command: Command<C>,
    worker: boolean,
    token?: Fence,
    request?: { digest: Sha256 },
    operation?: string,
  ): Promise<Handled> {
    const cmd: Command<C> = JSON.parse(encode(command));
    const fence = token && { ...token };
    if (request !== undefined && !validDigest(request.digest))
      throw new TypeError("invalid request digest");
    const digest = commandDigest(cmd);
    try {
      return await run<Handled>(async (tx, draft) => {
        const { now } = draft;
        const state = (await standing(tx, self)).state.state;
        if (
          operation !== undefined
            ? !(await draining(tx, operation))
            : state === "retired" || state === "recovering" || state === "handing_off"
        )
          return { ok: false, error: "not-authority" };
        if (worker && !fence) return { ok: false, error: "stale-fence" };
        // The lease that admits it: one on the command's own stream, or one the domain says may
        // fence it with a key of its own (a fanout branch's, P2-R3d H3). Either is read here, in
        // this transaction: its exact fence and its current expiry, never a copy of either.
        const lease =
          fence === undefined
            ? undefined
            : fence.stream === cmd.stream || domain.fencedBy?.(cmd, fence.stream) === true
              ? fence.stream
              : undefined;
        const live = async () => lease !== undefined && (await permits(tx, lease, fence, now));
        // The receipt is read before the fence (ADR-0018): an identical retry gets its first
        // answer after the lease expired or was released. Only a new decision needs a live one.
        const raw = await tx.get("receipt", cmd.key);
        if (raw !== undefined) {
          const receipt = JSON.parse(raw) as CommandReceipt;
          if (worker && receipt.worker !== fence?.holder) {
            // Decided for another worker: its key. Decided for no worker (the coordinator's own
            // command, or one from before the migration): a worker needs its lease to ask.
            if (receipt.worker !== undefined) return { ok: false, error: "key-conflict" };
            if (!(await live())) return { ok: false, error: "stale-fence" };
            if (!domain.workerCommand?.(cmd)) return { ok: false, error: "worker-command-denied" };
          }
          // A command built from a request is the same retry when the request is the same,
          // whatever it would be built into now.
          const same =
            request !== undefined && receipt.request !== undefined
              ? receipt.request === request.digest
              : receipt.digest === digest;
          return same ? { ok: true, ids: receipt.events } : { ok: false, error: "key-conflict" };
        }
        const refused = await gate(tx, now, operation);
        if (refused === "not-authority") return { ok: false, error: refused };
        if (worker && !(await live())) return { ok: false, error: "stale-fence" };
        if (worker && !domain.workerCommand?.(cmd))
          return { ok: false, error: "worker-command-denied" };
        if (refused) return { ok: false, error: refused };
        const ids = await decideAndAppend(tx, cmd, now);
        const receipt: CommandReceipt = {
          key: cmd.key,
          digest,
          ...(request ? { request: request.digest } : {}),
          actor: cmd.actor,
          ...(worker && fence ? { worker: fence.holder } : {}),
          events: ids,
        };
        await tx.put("receipt", cmd.key, JSON.stringify(receipt));
        draft.receipts.push(receipt);
        return { ok: true, ids };
      });
    } catch (error) {
      if (error instanceof CommitTooLarge) return { ok: false, error: "too-large" };
      throw error;
    }
  }
  /** Decides a command against the stream's current rows and appends its events at `now`. */
  async function decideAndAppend(
    tx: StoreTransaction,
    cmd: Command<C>,
    now: number,
    cause?: EventId,
  ) {
    const ids: EventId[] = [];
    if (allowDecision && !(await allowDecision(tx, cmd))) return ids;
    const rows = await state(tx, cmd.stream);
    const views =
      prepareRunView && rows.run ? { ...rows, run: await prepareRunView(tx, rows.run, now) } : rows;
    // The leases the decision reads (P2-R1 M7): their rows as this transaction holds them.
    const keys = domain.leasesRead?.(cmd, views) ?? [];
    const held: Record<string, Lease> = {};
    for (const key of keys) {
      const lease = await heldNow(tx, key, now);
      if (lease) held[key] = lease;
    }
    for (const fact of domain.decide(cmd, views, now, keys.length > 0 ? held : undefined))
      ids.push(
        await emit(
          tx,
          await makeEvent(
            tx,
            prepareFact ? await prepareFact(tx, fact, cmd, views, now) : fact,
            cmd.stream,
            cmd.actor,
            cmd.correlationId,
            cause,
            now,
          ),
        ),
      );
    return ids;
  }
  /**
   * An outbox row's effect. A row a Phase 1 store's migration carried was written before rows
   * said how they wait, so what its intent says now is read from the event that caused it. If it
   * must wait, it is `legacy`: Phase 1 recorded no attempts, so it may already have been
   * delivered, and its first delivery here waits like a redelivery.
   */
  async function marked(tx: StoreTransaction, row: Pending) {
    const effect = JSON.parse(row.body) as Effect;
    if (effect.redeliverAfterMs !== undefined) return { effect, legacy: false };
    if (!(await carriedRows(tx)).has(row.key)) return { effect, legacy: false };
    const cause = await tx.event(effect.cause);
    const intent = cause && domain.intents?.(cause).effects?.find((e) => e.key === row.key);
    if (intent?.redeliverAfterMs === undefined) return { effect, legacy: false };
    const { redeliverAfterMs, effectKey } = intent;
    const same = effectKey === undefined ? {} : { effectKey };
    return { effect: { ...effect, redeliverAfterMs, ...same }, legacy: true };
  }
  /**
   * The effect rows due by `now` that aren't held, in queue order. They are read a page at a
   * time from the first row on, so no query grows with the rows passed over: one that named
   * them would stop at the number of parameters a database takes. The caller changes no queue
   * row until it takes one, and then asks for no more; a row it holds back goes into `held`.
   */
  async function* dueEffects(
    tx: StoreTransaction,
    now: number,
  ): AsyncGenerator<Pending, void, undefined> {
    const due = tx.due?.bind(tx);
    if (!due) {
      // A store with no pages is asked for the next row past the ones seen.
      const seen = new Set(held.keys());
      for (;;) {
        const row = await tx.next("effect", now, [...seen]);
        // A store that can't pass a row over gives a held one again: nothing to take yet.
        if (!row || seen.has(row.key)) return;
        seen.add(row.key);
        yield row;
      }
    }
    // The first row is nearly always the one to take: ask for no more until it isn't.
    for (let offset = 0, size = 1; ; offset += size, size = Math.min(size * 16, DUE_PAGE)) {
      const rows = await due("effect", now, size, offset);
      for (const row of rows) if (!held.has(row.key)) yield row;
      if (rows.length < size) return;
    }
  }
  async function settle(tx: StoreTransaction, job: Effect, valid: Json | undefined, now: number) {
    const own = owns(job.stream);
    const reaction = own ? domain.completed?.(structuredClone(job), valid) : undefined;
    const completion: Fact =
      valid === undefined
        ? { type: "effect.result_invalid", typeVersion: 1, payload: { key: job.key } }
        : { type: "effect.succeeded", typeVersion: 1, payload: { key: job.key, result: valid } };
    if (!(await tx.finish("effect", job.key))) return false;
    if (!own) {
      const { stream, correlationId, cause } = job;
      await emit(tx, await makeEvent(tx, completion, stream, component, correlationId, cause, now));
    } else if (reaction) await decideAndAppend(tx, JSON.parse(encode(reaction)), now, job.cause);
    return true;
  }
  return {
    /** This engine instance's id: new at every start, and named by each attempt it makes. */
    incarnation,
    leases: leases(store, clock, async (tx) => {
      const { writes, bound } = await standing(tx, self);
      return { writes, solo: writes && !bound };
    }),
    /**
     * `request`: the digest of what the caller was sent, when the command was built from it (a
     * worker's report). The receipt keeps it, and a retry that gives the same one gets the first
     * answer whatever command it would be built into now.
     */
    handle: (command: Command<C>, fence?: Fence, request?: { digest: Sha256 }) =>
      handle(command, fence !== undefined, fence, request),
    /** Owner-only close operations. Every transaction rechecks the persisted handoff nonce. */
    handoffDrain(operation: string) {
      const { under, release, confirm } = leases(store, clock, async (tx) => ({
        writes: await draining(tx, operation),
        solo: false,
      }));
      return {
        under,
        release,
        confirm,
        recordRelease(command: Command<C>) {
          const body = command.body as { type?: string; leaseId?: string };
          if (
            body?.type !== "lease_released" ||
            !body.leaseId ||
            command.key !== "release:" + body.leaseId
          )
            throw Error("expected lease release");
          return handle(command, false, undefined, undefined, operation);
        },
      };
    },
    handleWorker: (command: Command<C>, fence: Fence, request?: { digest: Sha256 }) =>
      handle(command, true, fence, request),
    /** The receipt of a decided command, on any node that holds its commit. */
    receipt: (key: string) =>
      run(async (tx) => {
        const raw = await tx.get("receipt", key);
        return raw === undefined ? undefined : (JSON.parse(raw) as CommandReceipt);
      }, false),
    async ingest(input: unknown, sender: string) {
      let value: unknown;
      try {
        value = JSON.parse(encode(input));
      } catch {
        return { ok: false, error: "invalid-event" } as const;
      }
      if (!validEnvelope(value)) return { ok: false, error: "invalid-event" } as const;
      if (sender !== value.node) return { ok: false, error: "invalid-event" } as const;
      type Ingested =
        | { ok: true; inserted: boolean }
        | {
            ok: false;
            error: "id-conflict" | "invalid-event" | "sequence-gap" | "clock-regression";
          }
        | { ok: false; error: "clock-skew"; retryAt: number };
      try {
        // Recorded in a commit of this store's, so the log stays whole for replicas.
        return await run<Ingested>(async (tx, { now }) => {
          const existing = await tx.event(value.id);
          if (existing)
            return isDeepStrictEqual(existing, value)
              ? { ok: true, inserted: false }
              : { ok: false, error: "id-conflict" };
          if (
            value.node === node ||
            isReservedWriterId(value.node) ||
            (value.type === "node.joined" &&
              isReservedWriterId((value.payload as { node: string }).node)) ||
            !accepted(value) ||
            (sender !== coordinatorNode &&
              (value.actor.kind === "user" || !domain.acceptsPeer?.(value))) ||
            value.hlc.startsWith("8640000000000000-") ||
            // A replica's log holds only what its coordinator committed.
            !(await standing(tx, self)).writes
          )
            return { ok: false, error: "invalid-event" };
          const wall = Number(value.hlc.slice(0, 16));
          if (wall > now + maxPeerSkewMs)
            return { ok: false, error: "clock-skew", retryAt: wall - maxPeerSkewMs };
          const last = await tx.latest(value.node);
          if (value.seq !== (last?.seq ?? 0) + 1) return { ok: false, error: "sequence-gap" };
          if (last && value.hlc <= last.hlc) return { ok: false, error: "clock-regression" };
          await append(tx, value, false);
          return { ok: true, inserted: true };
        });
      } catch (error) {
        if (error instanceof CommitTooLarge) return { ok: false, error: "invalid-event" } as const;
        throw error;
      }
    },
    /**
     * A replica's ingest: one commit of the coordinator it follows, in one transaction. The
     * commit's writer, its chain and its place in the sequence are checked, its events go
     * through the per-event checks, its receipts are stored and its queue changes are applied to
     * queues this engine never runs. `start` binds the authority if nothing did, and its
     * baseline must be what the legacy commits before it carried. If any check fails, nothing of
     * the commit is kept. Holding the commit already is a no-op.
     */
    async ingestCommit(input: unknown, sender: NodeId): Promise<IngestResult> {
      let commit: unknown;
      try {
        commit = JSON.parse(encode(input));
      } catch {
        return { ok: false, error: "invalid-commit" };
      }
      if (!validCommit(commit)) return { ok: false, error: "invalid-commit" };
      const { chain, ...body } = commit;
      const refuse = (error: (IngestResult & { ok: false })["error"]): never => {
        throw new Refusal({ ok: false, error } satisfies IngestResult);
      };
      return run<IngestResult>(async (tx, draft) => {
        const role = await storedRole(tx);
        if (role?.role === "coordinator" || (!role && self.role !== "replica"))
          return { ok: false, error: "invalid-commit" };
        // A store with history and no authority record follows nobody, and is never made to.
        if (!role && (await populated(tx))) return { ok: false, error: "not-followed" };
        const start = commit.authority?.kind === "start" ? commit.authority.authority : undefined;
        // Nothing followed yet: only `start` can say whom to follow.
        const source = role?.source ?? role?.following ?? start;
        if (!source || sender !== source.coordinator) return { ok: false, error: "not-followed" };
        const following = role?.following ?? start ?? source;
        if (start && start.key && source.how === "initial" && !isDeepStrictEqual(source, start))
          return { ok: false, error: "not-followed" };

        if (
          source.how === "initial" &&
          (commit.writer !== source.writer || (start && start.writer !== following.writer))
        )
          return { ok: false, error: "not-followed" };
        const log = journal(tx);
        const kept = await log.find(commit.writer, commit.seq);
        if (kept) {
          // A commit held already is a no-op, when it is that commit. The chain held binds the
          // body, so a replay with the original chain string and another body is refused too.
          const previous = kept.position > 1 ? await log.body(kept.position - 1) : undefined;
          const from = previous ? JSON.parse(previous).chain : genesis(commit.writer);
          return kept.chain === chain && from && chained(from, body).commit.chain === chain
            ? { ok: true, inserted: false }
            : { ok: false, error: "chain-mismatch" };
        }
        const previous = await log.head();
        const last = await log.last(commit.writer);
        if (commit.seq !== (last?.seq ?? 0) + 1) return { ok: false, error: "sequence-gap" };
        const checked = chained(previous?.chain ?? genesis(commit.writer), body);
        if (checked.commit.chain !== chain) return { ok: false, error: "chain-mismatch" };

        const prefix = role?.lineage ?? {
          ...emptyLineage(),
          ...(previous ? { tip: previous } : {}),
          ...(role?.baseline ? { baseline: role.baseline, authority: following } : {}),
          legacy: role?.legacy ?? { events: 0, receipts: 0, rows: 0 },
        };
        const baseline = commit.authority?.kind === "start" ? commit.authority.baseline : undefined;
        if (baseline && !isDeepStrictEqual(prefix.legacy, baseline))
          return { ok: false, error: "baseline-mismatch" };
        let lineage: import("./lineage.ts").Lineage;
        try {
          lineage = extendLineage(prefix, commit);
        } catch {
          return { ok: false, error: "invalid-commit" };
        }
        if (
          lineage.authority &&
          (lineage.authority.epoch > source.epoch ||
            (lineage.authority.epoch === source.epoch &&
              source.how !== "initial" &&
              !isDeepStrictEqual(source, lineage.authority)))
        )
          return { ok: false, error: "not-followed" };
        const final = commit.events.at(-1);
        if (
          // Legacy commits come first, then `start`, once, then everything else.
          (role?.baseline ? commit.legacy || start : !commit.legacy && !start) ||
          (commit.legacy && start) ||
          commit.hlc.startsWith("8640000000000000-") ||
          // A commit's clock is its last event's, or the writer's own tick.
          (final ? final.hlc !== commit.hlc : !validClock(commit.hlc, commit.writer))
        )
          return { ok: false, error: "invalid-commit" };
        const wall = Number(commit.hlc.slice(0, 16));
        if (wall > draft.now + maxPeerSkewMs)
          return { ok: false, error: "clock-skew", retryAt: wall - maxPeerSkewMs };

        const carried: Baseline = role?.legacy ?? { events: 0, receipts: 0, rows: 0 };
        // Every check that answers with a value has passed, and a refusal from here on leaves
        // the transaction. A store with no record is taken now, before the commit's events are
        // applied: taking it clears what a version 1 store left of its projections.
        if (!role) await adopt(tx, { role: "replica", following, legacy: carried });
        for (const event of commit.events) {
          if (!validEnvelope(event) || !accepted(event)) refuse("invalid-event");
          if (await tx.event(event.id)) refuse("id-conflict");
          const prior = await tx.latest(event.node);
          if (event.seq !== (prior?.seq ?? 0) + 1) refuse("sequence-gap");
          if (prior && event.hlc <= prior.hlc) refuse("clock-regression");
          if (event.hlc > commit.hlc) refuse("invalid-commit");
          await append(tx, event, false);
        }
        for (const receipt of commit.receipts ?? [])
          await tx.put("receipt", receipt.key, JSON.stringify(receipt));
        for (const change of commit.queue ?? []) {
          let applied = true;
          try {
            if (change.op === "enqueue") {
              await tx.enqueue(change.row);
              const effectKey = change.row.kind === "effect" && effectKeyOf(change.row.body);
              if (effectKey) await link(tx, effectKey, change.row.key);
            } else if (change.op === "finish") applied = await tx.finish(change.kind, change.key);
            else if (change.op === "fail") await tx.failTimer(change.key);
            else {
              const n = (await attemptsOf(tx, change.key)).length + 1;
              applied = change.attempt.n === n;
              await recordAttempt(tx, change.key, change.attempt);
              await tx.deferEffect(change.key, change.due);
            }
          } catch {
            applied = false;
          }
          // A row enqueued twice, settled when it isn't pending, or an attempt out of turn: not
          // this log's next commit.
          if (!applied) refuse("invalid-commit");
        }
        if (commit.legacy) {
          carried.events += commit.events.length;
          carried.receipts += commit.receipts?.length ?? 0;
          carried.rows += commit.queue?.length ?? 0;
        }

        if (baseline && !isDeepStrictEqual(baseline, carried)) refuse("baseline-mismatch");
        const watermark = await tx.get("clock", "hlc");
        if (!watermark || commit.hlc > watermark) await tx.put("clock", "hlc", commit.hlc);
        await storeRole(tx, {
          role: "replica",
          following:
            lineage.authority?.how === "initial" && source.how === "initial"
              ? source
              : (lineage.authority ?? following),
          lineage,
          source,
          legacy: carried,
          ...(baseline ? { baseline } : role?.baseline ? { baseline: role.baseline } : {}),
        });
        await storeCommit(tx, commit, checked.bytes);
        draft.stored = true;
        return { ok: true, inserted: true };
      }, false);
    },
    /**
     * A replica's check of the authority a page carries (see `follow` in authority.ts). The
     * first one binds it.
     */
    async follow(input: unknown) {
      let authority: unknown;
      try {
        authority = JSON.parse(encode(input));
      } catch {
        return { ok: false, error: "invalid-authority" } as const;
      }
      if (!validAuthority(authority)) return { ok: false, error: "invalid-authority" } as const;
      return run<Awaited<ReturnType<typeof follow>>>(async (tx) => {
        const followed = await follow(tx, self, authority);
        // A refusal leaves the transaction, so nothing of a refused store changes.
        if (!followed.ok) throw new Refusal(followed);
        return followed;
      }, false);
    },
    /** This engine's place on its store. */
    authority: () => run(async (tx) => (await standing(tx, self)).state, false),
    /**
     * What the migration carried into this log, once its `start` commit is held: zeros for a
     * store that never ran Phase 1. Undefined until then, and a replica serves nothing before.
     */
    baseline: () => run(async (tx) => (await storedRole(tx))?.baseline, false),
    /**
     * What the store itself is, whatever role this engine was started under: a coordinator's, a
     * replica's, or neither yet (nothing has started it or followed anything on it). `empty`:
     * it holds nothing a log is made of (`populated`). Whoever would delete a store asks this
     * first. It only reads: unlike this engine's other calls it is not the engine's first
     * transaction, so it migrates nothing and binds nothing, on any store.
     */
    stored: () =>
      store.transaction(async (tx) => {
        const role = (await storedRole(tx))?.role;
        return { ...(role ? { role } : {}), empty: !(await populated(tx)) };
      }),
    pendingReview: () => run(pendingReview, false),
    repairMissing: (verify: (hash: Sha256) => Promise<boolean>) =>
      run(async (tx) => {
        const state = (await standing(tx, self)).state;
        if (
          (state.state !== "coordinator" && state.state !== "recovering") ||
          state.authority.how !== "recovery"
        )
          throw Error("recovery authority required");
        return repairMissing(tx, verify);
      }, false),
    async reconcileEffect(
      key: string,
      by: import("@agentrail/contracts").Principal,
      decision: { action: "hold" | "retry" } | { action: "delivered"; result: Json },
      note?: string,
    ) {
      return run(async (tx, { now }) => {
        const state = (await standing(tx, self)).state;
        if (
          (state.state !== "recovering" && state.state !== "coordinator") ||
          state.authority.how === "initial"
        )
          throw new Error("not_coordinator");
        const reviewKey = `review:${state.authority.epoch}:${key}`;
        const earlier = await tx.get("authority", reviewKey);
        if (earlier && isDeepStrictEqual(JSON.parse(earlier).decision, decision)) return;
        if (!tx.pending) throw new Error("pending queue unavailable");
        const row = (await tx.pending()).find((r) => r.kind === "effect" && r.key === key);
        if (!row) throw new Error("unknown pending effect");
        const { effect } = await marked(tx, row);
        const holds: string[] = JSON.parse((await tx.get("authority", "effect-holds")) ?? "[]");
        if (!holds.includes(key) && (!effect.effectKey || !holds.includes(effect.effectKey)))
          throw new Error("effect is not held for review");
        if (decision.action === "delivered") await settle(tx, effect, decision.result, now);
        if (decision.action !== "hold")
          await tx.put(
            "authority",
            "effect-holds",
            JSON.stringify(holds.filter((k) => k !== key && k !== effect.effectKey)),
          );
        await tx.put("authority", reviewKey, JSON.stringify({ by, decision, note, at: now }));
      });
    },
    /** Owner-local retention sweep during recovery, including verified tombstones exported by peers. */
    async reconcileTombstones(
      items: readonly (
        | { stream: string; expiry: ArtifactTombstonedV2Payload }
        | {
            stream: string;
            hash: Sha256;
            reason: "retention" | "manual" | "secret_detected";
          }
      )[],
    ) {
      return run(async (tx, { now }) => {
        const state = (await standing(tx, self)).state;
        if (state.state !== "recovering") throw new Error("recovering coordinator required");
        const dead = new Set(
          (await tx.history()).filter((e) => e.type === "artifact.tombstoned").map(tombstoneKey),
        );
        for (const item of items) {
          const versioned = "expiry" in item;
          const fact: Fact = {
            type: "artifact.tombstoned",
            typeVersion: versioned ? 2 : 1,
            payload: versioned
              ? { ...item.expiry, tombstonedAt: new Date(now).toISOString() }
              : { hash: item.hash, reason: item.reason },
          };
          const event = await makeEvent(
            tx,
            fact,
            item.stream,
            versioned ? { kind: "system", component: "retention" } : component,
            undefined,
            undefined,
            now,
          );
          if (!validate("Event", event).ok) throw Error("invalid tombstone");
          const ref = tombstoneKey(event);
          if (dead.has(ref)) continue;
          if (versioned) {
            const reference = await tx.event(item.expiry.refEvent);
            if (!reference) {
              await tx.put(
                "authority",
                `tombstone:${state.authority.epoch}:${ref}`,
                "not_applicable",
              );
              continue;
            }
            const checked = reference && validate("Event", reference);
            const original = checked?.ok ? checked.value : undefined;
            const hashes =
              original?.type === "artifact.recorded"
                ? original.typeVersion === 1
                  ? [original.payload.manifest.hash]
                  : [original.payload.blob.sha256, original.payload.manifestBlob.sha256]
                : original?.typeVersion === 2 &&
                    (original.type === "context.record_created" ||
                      original.type === "context.record_revised")
                  ? [original.payload.blob.sha256]
                  : [];
            if (original?.stream !== item.stream || !hashes.includes(item.expiry.sha256))
              throw Error("quarantined retention reference is outside the adopted prefix");
          }
          await append(tx, event, false);
          if (versioned)
            await tx.put(
              "checkpoint",
              "retention-collection/" + item.expiry.sha256,
              JSON.stringify({ hash: item.expiry.sha256 }),
            );
          dead.add(ref);
        }
      });
    },
    /** Local reference maintenance uses the same authority, clock and commit fence as commands. */
    async retentionTransaction<T>(
      work: (
        tx: StoreTransaction,
        now: number,
        append: (stream: string, fact: Fact) => Promise<void>,
      ) => Promise<T>,
    ) {
      return run(async (tx, { now }) => {
        if (await gate(tx, now)) throw Error("not_coordinator");
        return work(tx, now, async (stream, fact) => {
          if (fact.type !== "artifact.tombstoned" || fact.typeVersion !== 2)
            throw Error("expected reference tombstone");
          await emit(
            tx,
            await makeEvent(
              tx,
              fact,
              stream,
              { kind: "system", component: "retention" },
              undefined,
              undefined,
              now,
            ),
          );
        });
      });
    },
    /** The last commit in the log. */
    head: () => run((tx) => head(tx), false),
    /**
     * The commits after `after` (from the start when absent), with the log's head read in the
     * same transaction. Whole commits only: at most `limit`, stopping before the one that would
     * cross `maxBytes`. A commit larger than `maxBytes` on its own is a `CommitStub`.
     */
    commits: (after: CommitRef | undefined, limit: number, maxBytes: number) =>
      run((tx) => page(tx, after, limit, maxBytes), false),
    /** One commit as canonical JSON bytes, for a stub. Undefined when this log doesn't hold it. */
    commit: (ref: CommitRef) => run((tx) => commitBytes(tx, ref), false),
    /** Resolves once the log holds a commit after `after`, or when `signal` aborts. */
    async appended(after: CommitRef | undefined, signal: AbortSignal) {
      const beyond = () =>
        run(async (tx) => {
          const end = await journal(tx).head();
          if (!end || !after) return end !== undefined;
          const at = await locate(tx, after);
          // A commit this log doesn't hold: let the caller ask for the page and learn why.
          return "error" in at || at.position < end.position;
        }, false);
      while (!signal.aborted) {
        // Listen first, then look: a commit landing in between still wakes this.
        let wake: () => void = () => {};
        const woken = new Promise<void>((resolve) => {
          wake = resolve;
        });
        const timer = setTimeout(wake, appendPollMs);
        waiters.add(wake);
        signal.addEventListener("abort", wake, { once: true });
        try {
          if (await beyond()) return;
          await woken;
        } finally {
          clearTimeout(timer);
          waiters.delete(wake);
          signal.removeEventListener("abort", wake);
        }
      }
    },
    /** An outbox row's delivery attempts, oldest first. */
    attempts: (key: string) => run((tx) => attemptsOf(tx, key), false),
    /** Read strictly after a store position, without binding or migrating the store. */
    historyPage(after: number | string = 0, limit = 256) {
      if (
        typeof after === "number" ? !Number.isSafeInteger(after) || after < 0 : !/^\d+$/.test(after)
      )
        throw new RangeError("invalid history position");
      if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("invalid page limit");
      return store.transaction((tx) => tx.historyPage(after, limit));
    },
    /** Called after a commit lands on this store handle. Pull history from the reader's cursor. */
    subscribe(listener: () => void) {
      const wake = () => listener();
      waiters.add(wake);
      return () => {
        waiters.delete(wake);
      };
    },
    /** Local, disposable read-model state. Never part of journal replication or replay. */
    checkpoint: (name: string) =>
      store.transaction((tx) => tx.get("checkpoint", JSON.stringify(["snapshot", name]))),
    /** Store a snapshot only while authorized and only if newer than the durable one. */
    async saveCheckpoint(name: string, position: number | string, snapshot: () => string) {
      if (store.readOnly) return;
      await store.transaction(async (tx) => {
        if ((await storedRole(tx))?.role !== "coordinator" || !(await standing(tx, self)).writes)
          return;
        const marker = JSON.stringify(["position", name]);
        const previous = await tx.get("checkpoint", marker);
        if (previous !== undefined && BigInt(previous) >= BigInt(position)) return;
        await tx.put("checkpoint", JSON.stringify(["snapshot", name]), snapshot());
        await tx.put("checkpoint", marker, String(position));
      });
    },
    history: () => store.transaction((tx) => tx.history()),
    projections: (stream: string) => transaction((tx) => state(tx, stream)),
    /** One projection for `stream`: `(await projections(stream))[name]`, reading only its row. */
    projection: <K extends keyof S & string>(name: K, stream: string): Promise<S[K]> =>
      transaction((tx) => projections.row(tx, name, stream)),
    replay: () => transaction(projections.replay),
    async fireTimer() {
      let picked: string | undefined;
      try {
        return await run(async (tx, { now }) => {
          if (await gate(tx, now)) return false;
          let row = await tx.next("timer", now);
          const skipped: string[] = [];
          while (row && (await missingForStream(tx, JSON.parse(row.body).stream))) {
            skipped.push(row.key);
            row = await tx.next("timer", now, skipped);
          }
          if (!row) return false;
          picked = row.key;
          const { event, cause, stream, correlationId } = JSON.parse(row.body);
          const fact = await makeEvent(tx, event, stream, component, correlationId, cause, now);
          if (!validEnvelope(fact) || !accepted(fact)) {
            await tx.failTimer(row.key);
            return true;
          }
          await append(tx, fact, true);
          await tx.finish("timer", row.key);
          const reaction = domain.fired?.(fact);
          if (reaction) await decideAndAppend(tx, JSON.parse(encode(reaction)), now, fact.id);
          return true;
        });
      } catch (error) {
        // A timer whose commit can never be written must not block the ones behind it.
        if (!(error instanceof CommitTooLarge) || picked === undefined) throw error;
        const key = picked;
        await run(async (tx, { now }) => {
          if (!(await gate(tx, now))) await tx.failTimer(key);
        });
        return true;
      }
    },
    /**
     * Delivers the next due effect. The transaction that takes the row records the delivery
     * attempt first, in the log, and `deliver` is given it with the attempt before it.
     *
     * A row whose intent set `redeliverAfterMs` is held back from a redelivery until that long
     * has passed on this process's own monotonic clock: since its own previous attempt, or since
     * this process started when an earlier process made that attempt. No time another process
     * wrote is compared (ADR-0018). It is a redelivery when the row was attempted before, when
     * another row of the same effect was (`effectKey`: the attempt may have landed, whichever row
     * made it), or when Phase 1, which recorded no attempts at all, left the row pending or asked
     * for the row's effect in a row it finished (a retry after the upgrade is a new row).
     *
     * A held row is passed over, never slept on, and nothing about it is written: the hold is
     * this process's, so the row a replica holds is still the coordinator's.
     */
    async dispatch(deliver: (effect: Delivered) => Promise<Json>, visibilityMs = 30000) {
      type Claim = { refused: "not-authority" | "clock-ahead" } | { job: Delivered } | undefined;
      const claim = await run<Claim>(async (tx, draft) => {
        const { now } = draft;
        const refused = await gate(tx, now);
        if (refused) return { refused };
        const mono = monotonic();
        for (const [key, until] of held) if (until <= mono) held.delete(key);
        for (const [key, until] of waits) if (until <= mono) waits.delete(key);
        for await (const row of dueEffects(tx, now)) {
          const { effect, legacy } = await marked(tx, row);
          const effectHolds: string[] = JSON.parse(
            (await tx.get("authority", "effect-holds")) ?? "[]",
          );
          if (
            effectHolds.includes(row.key) ||
            (effect.effectKey && effectHolds.includes(effect.effectKey)) ||
            (await missingForStream(tx, effect.stream))
          )
            continue;
          const { redeliverAfterMs: after, effectKey } = effect;
          const attempts = await attemptsOf(tx, row.key);
          const previous =
            attempts.at(-1) ??
            (effectKey === undefined ? undefined : await earlierAttempt(tx, effectKey, row.key));
          const slot = effectKey === undefined ? `row:${row.key}` : `effect:${effectKey}`;
          // A redelivery: after a recorded attempt, or after Phase 1, which recorded none, of
          // the row it left pending or of the effect it asked for in a row it finished.
          const again =
            after !== undefined &&
            (previous !== undefined ||
              legacy ||
              (effectKey !== undefined && (await askedBefore(tx)).has(effectKey)));
          if (again) {
            const wait = (waits.get(slot) ?? started + after) - mono;
            if (wait > 0) {
              held.set(row.key, mono + wait);
              continue;
            }
          }
          const attempt: EffectAttempt = { n: attempts.length + 1, incarnation, at: now };
          const due = deadline(now, visibilityMs);
          await recordAttempt(tx, row.key, attempt);
          // A carried row's body names no effect: its attempt is filed under the derived key.
          if (legacy && effectKey !== undefined) await link(tx, effectKey, row.key);
          await tx.deferEffect(row.key, due);
          draft.queue.push({ op: "attempt", kind: "effect", key: row.key, attempt, due });
          if (after !== undefined) waits.set(slot, monotonic() + after);
          return { job: { ...effect, attempt, ...(previous ? { previous } : {}) } };
        }
        return undefined;
      });
      if (!claim) return { status: "idle" } as const;
      if ("refused" in claim) return { status: "idle", refused: claim.refused } as const;
      const { attempt: _attempt, previous: _previous, ...job } = claim.job;
      let result: Json;
      try {
        result = await deliver(structuredClone(claim.job));
      } catch {
        return { status: "retry", key: job.key } as const;
      }
      let valid: Json | undefined;
      try {
        const text = encode(result);
        // A result too large for any commit is one the log can't carry.
        valid = Buffer.byteLength(text, "utf8") > maxCommitBytes ? undefined : JSON.parse(text);
      } catch {
        valid = undefined;
      }
      return run(async (tx, { now }) => {
        const refused = await gate(tx, now);
        if (refused) {
          const state = await standing(tx, self);
          const attempt = (await attemptsOf(tx, job.key)).at(-1);
          if (
            refused !== "not-authority" ||
            state.state.state !== "handing_off" ||
            attempt?.incarnation !== incarnation ||
            attempt.n !== _attempt.n
          )
            return { status: "retry", key: job.key, refused } as const;
        }
        if (!(await settle(tx, job, valid, now))) return { status: "already-recorded" } as const;
        const status = valid === undefined ? "invalid-result" : "recorded";
        return { status, key: job.key } as const;
      });
    },
  };
}
