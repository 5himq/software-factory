import type { EventEnvelope } from "@agentrail/contracts";
import type pg from "pg";
import { hostedSessionRowsSql } from "./tenant-schema.ts";
import { fencedState, tenantState } from "./tenant-state.ts";
import type { Pending, Queue, StoreTransaction } from "./types.ts";

export type TenantQuery = <Row extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params?: unknown[],
) => Promise<pg.QueryResult<Row>>;
export type TenantTransaction = StoreTransaction & {
  queueInventory(): Promise<(Pending & { ordinal: number; done: number })[]>;
  fenced: ReturnType<typeof fencedState>;
  state: ReturnType<typeof tenantState>;
};

const ordinal = "(SELECT coalesce(max(ordinal),0)+1 FROM hosted.sf_queue)";
const body = (row: { body: string }): EventEnvelope => JSON.parse(row.body);

export function hostedOperations(query: TenantQuery): TenantTransaction {
  async function schema() {
    const version = (await query("SELECT version FROM hosted.team_versions")).rows[0]?.version;
    if (version !== 4) throw new Error("team is not provisioned");
    return version;
  }
  const due = async (kind: Queue, through: number, limit: number, offset: number) =>
    (
      await query<Pending>(
        `SELECT kind,key,due,body FROM hosted.sf_queue
       WHERE kind=$1 AND done=0 AND due<=$2 ORDER BY CASE WHEN kind='timer' THEN due END,ordinal,key
       LIMIT $3 OFFSET $4`,
        [kind, through, limit, offset],
      )
    ).rows;

  return {
    state: tenantState(query),
    fenced: fencedState(query),
    async get(bucket, key) {
      return (
        await query("SELECT value FROM hosted.sf_state WHERE bucket=$1 AND key=$2", [bucket, key])
      ).rows[0]?.value;
    },
    async put(bucket, key, value) {
      await query(
        `INSERT INTO hosted.sf_state (bucket,key,value) VALUES ($1,$2,$3)
        ON CONFLICT (tenant_id,team_id,bucket,key) DO UPDATE SET value=excluded.value`,
        [bucket, key, value],
      );
    },
    async event(id) {
      const row = (
        await query<{ body: string }>("SELECT body FROM hosted.sf_event WHERE id=$1", [id])
      ).rows[0];
      return row && body(row);
    },
    async latest(node) {
      const row = (
        await query<{ body: string }>(
          "SELECT body FROM hosted.sf_event WHERE node=$1 ORDER BY seq DESC LIMIT 1",
          [node],
        )
      ).rows[0];
      return row && body(row);
    },
    async append(event) {
      await query(
        `INSERT INTO hosted.sf_event (position,id,node,seq,body)
        SELECT coalesce(max(position),0)+1,$1,$2,$3,$4 FROM hosted.sf_event`,
        [event.id, event.node, event.seq, JSON.stringify(event)],
      );
    },
    async historyPage(after, limit) {
      return (
        await query<{ position: string; body: string }>(
          "SELECT position,body FROM hosted.sf_event WHERE position>$1 ORDER BY position LIMIT $2",
          [after, limit],
        )
      ).rows.map((row) => ({ position: row.position, event: body(row) }));
    },
    async history() {
      return (
        await query<{ body: string }>("SELECT body FROM hosted.sf_event ORDER BY position")
      ).rows.map(body);
    },
    async webSessions(userId, now) {
      return (await query<{ key: string; value: string }>(hostedSessionRowsSql, [userId, now]))
        .rows;
    },
    async entries(bucket) {
      return (
        await query<{ key: string; value: string }>(
          "SELECT key,value FROM hosted.sf_state WHERE bucket=$1 ORDER BY key",
          [bucket],
        )
      ).rows;
    },
    async projectionRows() {
      return (
        await query<{ key: string; value: string }>(
          "SELECT key,value FROM hosted.sf_state WHERE bucket='projection'",
        )
      ).rows;
    },
    async removeProjection(key) {
      await query("DELETE FROM hosted.sf_state WHERE bucket='projection' AND key=$1", [key]);
    },
    async enqueue(row) {
      await query(
        `INSERT INTO hosted.sf_queue(kind,key,due,body,ordinal,done) VALUES ($1,$2,$3,$4,${ordinal},0)`,
        [row.kind, row.key, row.due, row.body],
      );
    },
    due,
    async next(kind, through, except = []) {
      return (
        await query<Pending>(
          `SELECT kind,key,due,body FROM hosted.sf_queue
        WHERE kind=$1 AND done=0 AND due<=$2 AND key <> ALL ($3::text[])
        ORDER BY CASE WHEN kind='timer' THEN due END,ordinal,key LIMIT 1`,
          [kind, through, except],
        )
      ).rows[0];
    },
    async deferEffect(key, at) {
      await query(
        `UPDATE hosted.sf_queue SET due=$1,ordinal=${ordinal} WHERE kind='effect' AND key=$2`,
        [at, key],
      );
    },
    async failTimer(key) {
      await query("UPDATE hosted.sf_queue SET done=2 WHERE kind='timer' AND key=$1", [key]);
    },
    async finish(kind, key) {
      return (
        (
          await query("UPDATE hosted.sf_queue SET done=1 WHERE kind=$1 AND key=$2 AND done=0", [
            kind,
            key,
          ])
        ).rowCount === 1
      );
    },
    async queueInventory() {
      const { rows } = await query<Pending & { ordinal: string; done: number }>(
        "SELECT kind,key,due,body,ordinal,done FROM hosted.sf_queue ORDER BY ordinal,kind,key",
      );
      return rows.map((row) => {
        const ordinal = Number(row.ordinal);
        if (!Number.isSafeInteger(ordinal)) throw new Error("unsafe hosted queue ordinal");
        return { ...row, ordinal };
      });
    },
    async pending() {
      return (
        await query<Pending>(
          "SELECT kind,key,due,body FROM hosted.sf_queue WHERE done=0 ORDER BY ordinal,kind,key",
        )
      ).rows;
    },
    schema,
    async activatePromotion() {
      await schema();
    },
    async resetReplica() {
      const role = (
        await query("SELECT value FROM hosted.sf_state WHERE bucket='authority' AND key='role'")
      ).rows[0];
      if (!role || JSON.parse(role.value).role !== "replica")
        throw new Error("only a replica may replay");
      await query("DELETE FROM hosted.sf_event");
      await query("DELETE FROM hosted.sf_queue");
      await query("DELETE FROM hosted.sf_state WHERE bucket <> 'orphan'");
    },
  };
}
