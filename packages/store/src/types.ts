import type { EventEnvelope } from "@agentrail/contracts";

/**
 * `commit` holds the commit journal (journal.ts), `authority` the store's role (a coordinator's
 * store or a replica's), `attempt` each outbox row's delivery attempts, and `effect` the rows that
 * deliver one effect (by the effect's stable key). The last three are never part of a commit as
 * such: the engine derives `attempt` and `effect` from the queue changes a commit carries.
 */
export type Bucket =
  | "clock"
  | "receipt"
  | "checkpoint"
  | "projection"
  | "lease"
  | "commit"
  | "authority"
  | "attempt"
  | "effect"
  | "orphan";
export type Queue = "effect" | "timer";
export interface Pending {
  kind: Queue;
  key: string;
  due: number;
  body: string;
}

/** Every callback sees a single serializable cut of this factory's history. */
export interface StoreTransaction {
  get(bucket: Bucket, key: string): Promise<string | undefined>;
  put(bucket: Bucket, key: string, value: string): Promise<void>;
  event(id: string): Promise<EventEnvelope | undefined>;
  latest(node: string): Promise<EventEnvelope | undefined>;
  append(event: EventEnvelope): Promise<void>;
  historyPage(
    after: number | string,
    limit: number,
  ): Promise<{ position: number | string; event: EventEnvelope }[]>;
  projectionRows(): Promise<{ key: string; value: string }[]>;
  removeProjection(key: string): Promise<void>;
  history(): Promise<EventEnvelope[]>;
  enqueue(row: Pending): Promise<void>;
  /**
   * The first row due by `through`, in queue order. `except`: keys to pass over, for rows the
   * caller is holding back without changing them. A caller that may hold many rows back reads
   * the queue with `due` instead, where the store has it.
   */
  next(kind: Queue, through: number, except?: readonly string[]): Promise<Pending | undefined>;
  /**
   * A page of the rows due by `through`, in queue order: at most `limit` of them, after the
   * first `offset`. Pages line up as long as the caller changes no queue row between them, in
   * one transaction. The SQL stores have it: however many rows a caller passes over, no query
   * grows with them.
   */
  due?(kind: Queue, through: number, limit: number, offset: number): Promise<Pending[]>;
  deferEffect(key: string, due: number): Promise<void>;
  failTimer(key: string): Promise<void>;
  finish(kind: Queue, key: string): Promise<boolean>;
  /**
   * Every queue row not yet finished or failed, in queue order. The SQL stores have it; the
   * engine needs it only to import a Phase 1 store's pending rows into the commit journal.
   */
  pending?(): Promise<Pending[]>;
  /** Indexed session records in a hosted catalog, including records issued by older binaries. */
  webSessions?(userId: string, now: number): Promise<{ key: string; value: string }[]>;
  /** Every row of a bucket, by key. As `pending`: for importing a Phase 1 store's receipts. */
  entries?(bucket: Bucket): Promise<{ key: string; value: string }[]>;
  /**
   * The SQL stores' schema version. `PHASE1_SCHEMA` (2) is a store as Phase 1 left it: history
   * with no commit journal, which a Phase 1 binary can still open.
   */
  schema?(): Promise<number>;
  /**
   * Makes a Phase 1 store a version 3 store, in this transaction. The engine calls it in the
   * transaction that imports the Phase 1 history as commits (ADR-0018), so a store is either
   * Phase 1's, untouched, or fully migrated: opening it changes nothing by itself. A Phase 1
   * binary refuses a version 3 store, so it can never append events without commits.
   */
  resetReplica?(): Promise<void>;
  activatePromotion?(): Promise<void>;
  activateJournal?(): Promise<void>;
}

export interface EventStore {
  /** True when the underlying connection was opened read-only. */
  snapshotSqlite?(path: string): Promise<void>;
  readonly readOnly?: boolean;
  transaction<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
