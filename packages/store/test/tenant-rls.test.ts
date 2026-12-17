import { engine, verifyJournal } from "@agentrail/core";
import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { credentialDigest, PreScopeLookup } from "../src/pre-scope.ts";
import { verifyRlsCatalog } from "../src/tenant-catalog.ts";
import {
  hostedCatalogScope,
  hostedSchemaDdl,
  hostedSessionIndexDdl,
  hostedSessionRowsSql,
  teamTables,
} from "../src/tenant-schema.ts";
import { deriveTeamLockKey, provisionHostedTeam, TenantScopedStore } from "../src/tenant-store.ts";
import { pgUrl, withHosted } from "./tenant-fixture.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { resolve, promise };
}

const a = { tenantId: "00000000-0000-0000-0000-000000000001", teamId: "blue" };
const b = { ...a, teamId: "yellow" };
const c = { ...a, tenantId: "00000000-0000-0000-0000-000000000002" };

it("declares forced, fail-closed RLS for the whole hosted inventory", () => {
  expect(teamTables).toEqual(expect.arrayContaining(["meter_rows", "meter_billing_outbox"]));
  for (const table of [...teamTables, "org_config", "tenant_placements"]) {
    expect(hostedSchemaDdl).toContain(`ALTER TABLE hosted.${table} ENABLE ROW LEVEL SECURITY`);
    expect(hostedSchemaDdl).toContain(`ALTER TABLE hosted.${table} FORCE ROW LEVEL SECURITY`);
    const policy = hostedSchemaDdl
      .split(";")
      .find(
        (statement) =>
          statement.trimStart().startsWith("CREATE POLICY") &&
          statement.includes(`ON hosted.${table} `),
      );
    expect(policy).toContain("NULLIF(current_setting('app.tenant_id', true),'')::uuid");
    if (teamTables.includes(table))
      expect(policy).toContain("NULLIF(current_setting('app.team_id', true),'')");
  }
});

it("validates both components and pins the signed big-endian lock vector", () => {
  expect(deriveTeamLockKey(a.tenantId, a.teamId).toString()).toBe("-6866749942545217355");
  for (const team of ["", "\0", "x\n", "two words"])
    expect(() => deriveTeamLockKey(a.tenantId, team)).toThrow();
  for (const tenant of ["", "BAD", "\n"])
    expect(() => deriveTeamLockKey(tenant, a.teamId)).toThrow();
});
describe.skipIf(!pgUrl)("deployed Postgres policies", () => {
  it("looks up current catalog sessions by owner and expiry using the session index", async () => {
    await withHosted(async ({ admin, app, provision, store }) => {
      // Roll back the session DDL to model a catalog that already has records at deployment.
      await admin.query(
        "ALTER TABLE hosted.sf_state DROP COLUMN web_session_owner, DROP COLUMN web_session_until",
      );
      await provisionHostedTeam(provision, hostedCatalogScope);
      await provisionHostedTeam(provision, a);
      await store.transaction(a, (tx) =>
        tx.put("checkpoint", "session/sha256:other", "unrelated text"),
      );
      const { tenantId, teamId } = hostedCatalogScope;
      await admin.query(
        `INSERT INTO hosted.sf_state (tenant_id,team_id,bucket,key,value)
        SELECT $1,$2,'checkpoint','session/sha256:' || n,json_build_object('userId',n::text,'until',100)::text
        FROM generate_series(1,2048) n`,
        [tenantId, teamId],
      );
      await admin.query(hostedSessionIndexDdl);
      await admin.query(hostedSessionIndexDdl);
      await admin.query("ANALYZE hosted.sf_state");
      await store.transaction(hostedCatalogScope, async (tx) => {
        await tx.put("checkpoint", "unrelated", "plain text");
        await tx.put(
          "checkpoint",
          "session/sha256:expired",
          JSON.stringify({ userId: "42", until: 10 }),
        );
        expect((await tx.webSessions!("42", 10)).map((row) => row.key)).toEqual([
          "session/sha256:42",
        ]);
      });
      const client = await app.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT set_config('app.tenant_id',$1,true), set_config('app.team_id',$2,true)",
          [tenantId, teamId],
        );
        const plan = await client.query("EXPLAIN " + hostedSessionRowsSql, ["42", 10]);
        expect(JSON.stringify(plan.rows)).toContain("sf_web_sessions");
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  }, 30_000);
  it(
    "publishes a verified version-4 engine baseline atomically",
    () =>
      withHosted(async ({ provision, store }) => {
        await provisionHostedTeam(provision, a);
        const bad = store.bind(a, async () => ({ baseline: { events: 1 } }));
        const start = (db: typeof bad) =>
          engine(db, "writer", { projections: {}, accepts: () => true, decide: () => [] }).handle({
            stream: "same",
            key: "same",
            body: null,
            actor: { kind: "system", component: "test" },
          });
        await expect(start(bad)).rejects.toThrow("baseline mismatch");
        expect(await store.transaction(a, (tx) => tx.get("authority", "role"))).toBeUndefined();
        const db = store.bind(a, verifyJournal);
        expect((await start(db)).ok).toBe(true);
        expect((await db.transaction(verifyJournal)).baseline).toEqual({
          events: 0,
          receipts: 0,
          rows: 0,
        });
      }),
    30000,
  );
  it(
    "fences claims by team, holder, epoch and expiry across reopening and one-use redemption",
    () =>
      withHosted(async ({ provision, store, concurrent }) => {
        for (const scope of [a, b, c]) await provisionHostedTeam(provision, scope);
        const key = credentialDigest("enrollment_token", "test-token-one-use-enrollment");
        const owner = { holder: "enroll:device", epoch: 1 };
        for (const scope of [a, b, c])
          await store.transaction(scope, async (tx) => {
            expect(
              await tx.fenced("node_join_tokens", owner, 10).reserve(key, scope.teamId, 20),
            ).toBe(true);
            expect(await tx.fenced("broker_replays", owner, 10).reserve("nonce", "seen", 20)).toBe(
              true,
            );
          });
        const reopened = await TenantScopedStore.open(concurrent);
        for (const scope of [a, b, c])
          await reopened.transaction(scope, async (tx) => {
            expect(await tx.state("node_join_tokens").get(key)).toBeUndefined();
            for (const other of [
              { ...owner, epoch: 2 },
              { ...owner, holder: "other" },
            ]) {
              expect(await tx.fenced("node_join_tokens", other, 11).redeem(key)).toBeUndefined();
            }
            expect(await tx.fenced("node_join_tokens", owner, 11).redeem(key)).toBe(scope.teamId);
            expect(await tx.fenced("node_join_tokens", owner, 11).redeem(key)).toBeUndefined();
            expect(await tx.fenced("broker_replays", owner, 19).reserve("nonce", "again", 30)).toBe(
              false,
            );
            expect(await tx.fenced("broker_replays", owner, 20).read("nonce")).toBeUndefined();
            expect(await tx.fenced("broker_replays", owner, 20).reserve("nonce", "again", 30)).toBe(
              true,
            );
          });
      }),
    30000,
  );
  it(
    "enforces role separation, exact-match routing, rollback, local settings and catalog refusal",
    () =>
      withHosted(async ({ app, admin, provision, lookup, org, store }) => {
        for (const scope of [a, b, c]) await provisionHostedTeam(provision, scope);
        await expect(provisionHostedTeam(provision, a)).rejects.toThrow();
        const probe = async (sql: string, args?: unknown[]) => {
          const conn = await app.connect();
          try {
            await conn.query("BEGIN");
            await conn.query(
              "SELECT set_config('app.tenant_id',$1,true),set_config('app.team_id',$2,true)",
              [a.tenantId, a.teamId],
            );
            return await conn.query(sql, args);
          } finally {
            await conn.query("ROLLBACK");
            conn.release();
          }
        };
        for (const scope of [b, c]) {
          await store.transaction(scope, (tx) => tx.put("projection", "same", scope.teamId));
          await expect(
            probe("INSERT INTO hosted.sf_state VALUES ($1,$2,'projection','other','value')", [
              scope.tenantId,
              scope.teamId,
            ]),
          ).rejects.toThrow(/row-level security/);
        }
        expect((await probe("SELECT * FROM hosted.sf_state")).rows).toEqual([]);
        expect((await app.query("SELECT * FROM hosted.sf_state")).rows).toEqual([]);
        await expect(
          probe("INSERT INTO hosted.org_config(id,value) VALUES ('org','changed')"),
        ).rejects.toThrow(/permission denied/);
        await org.query("BEGIN");
        try {
          await org.query("SELECT set_config('app.tenant_id',$1,true)", [a.tenantId]);
          await org.query("INSERT INTO hosted.org_config(id,value) VALUES ('org','config')");
          await org.query("COMMIT");
        } finally {
          await org.query("ROLLBACK");
        }
        expect((await probe("SELECT value FROM hosted.org_config")).rows).toEqual([
          { value: "config" },
        ]);
        await expect(
          store.transaction(a, async (tx) => {
            await tx.put("projection", "same", "rolled back");
            throw new Error("interrupt");
          }),
        ).rejects.toThrow("interrupt");
        expect(await store.transaction(a, (tx) => tx.get("projection", "same"))).toBeUndefined();
        const escaped = await store.transaction(b, async (tx) => tx.state("accepted_heads"));
        await expect(escaped.get("same")).rejects.toThrow("ended");

        const digest = credentialDigest("device_key", "test-token-device-fingerprint");
        const register = (scope: typeof a) =>
          provision.query(
            "INSERT INTO sf_routing.credentials(kind,digest,tenant_id,team_id) VALUES ('device_key',$1,$2,$3)",
            [digest, scope.tenantId, scope.teamId],
          );
        await register(a);
        await expect(register(b)).rejects.toThrow(/duplicate/);
        const routing = new PreScopeLookup(lookup);
        expect(await routing.resolve("device_key", digest)).toEqual({
          ...a,
          kind: "device_key",
          active: true,
        });
        expect(await routing.resolve("session", digest)).toBeUndefined();
        await expect(lookup.query("SELECT * FROM sf_routing.credentials")).rejects.toThrow();
        await expect(lookup.query("SELECT * FROM hosted.sf_state")).rejects.toThrow();
        await provision.query(
          "UPDATE sf_routing.credentials SET active=false WHERE kind='device_key' AND digest=$1",
          [digest],
        );
        expect((await routing.resolve("device_key", digest))?.active).toBe(false);
        await expect(
          provision.query("UPDATE sf_routing.credentials SET team_id='other'"),
        ).rejects.toThrow();
        for (const [ddl, repair] of [
          [
            "ALTER TABLE hosted.sf_event DISABLE ROW LEVEL SECURITY",
            "ALTER TABLE hosted.sf_event ENABLE ROW LEVEL SECURITY",
          ],
          ["CREATE VIEW hosted.unsafe AS SELECT * FROM hosted.sf_event", "DROP VIEW hosted.unsafe"],
          [
            "CREATE TABLE hosted.stray(id int) PARTITION BY LIST (id); CREATE TABLE public.unprotected PARTITION OF hosted.stray DEFAULT",
            "DROP TABLE hosted.stray CASCADE",
          ],
          [
            "DROP POLICY team_rows ON hosted.sf_event",
            hostedSchemaDdl.match(/CREATE POLICY team_rows ON hosted\.sf_event[^;]+;/)?.[0] ?? "",
          ],
          [
            "CREATE POLICY extra ON hosted.sf_state USING (true)",
            "DROP POLICY extra ON hosted.sf_state",
          ],
          ["ALTER POLICY team_rows ON hosted.sf_state USING (true)", ""],
        ] as const) {
          await admin.query(ddl);
          await expect(verifyRlsCatalog(app)).rejects.toThrow();
          if (repair) await admin.query(repair);
        }
      }),
    30000,
  );

  it(
    "isolates team metering and shares placements only across teams of the same tenant",
    () =>
      withHosted(async ({ admin, app, provision }) => {
        for (const scope of [a, b, c]) await provisionHostedTeam(provision, scope);
        const scoped = async (scope: typeof a, work: (conn: PoolClient) => Promise<void>) => {
          const conn = await app.connect();
          try {
            await conn.query("BEGIN");
            await conn.query(
              "SELECT set_config('app.tenant_id',$1,true),set_config('app.team_id',$2,true)",
              [scope.tenantId, scope.teamId],
            );
            await work(conn);
            await conn.query("COMMIT");
          } finally {
            await conn.query("ROLLBACK");
            conn.release();
          }
        };
        for (const [index, scope] of [a, b, c].entries()) {
          await scoped(scope, async (conn) => {
            await conn.query(
              `INSERT INTO hosted.meter_rows
            (id,org_id,project_id,at,source_ref,kind,provider,account_ref,compute_origin)
            VALUES ($1,'org','project',now(),'source','compute_byo','worker','customer','byo_worker')`,
              [String(index)],
            );
            await conn.query("INSERT INTO hosted.meter_billing_outbox(id) VALUES ($1)", [
              String(index),
            ]);
            await conn.query("INSERT INTO hosted.tenant_placements(id,value) VALUES ($1,'held')", [
              String(index),
            ]);
          });
        }
        for (const [index, scope] of [a, b, c].entries()) {
          await scoped(scope, async (conn) => {
            for (const table of ["meter_rows", "meter_billing_outbox"]) {
              expect((await conn.query(`SELECT id FROM hosted.${table}`)).rows).toEqual([
                { id: String(index) },
              ]);
            }
            expect(
              (await conn.query("SELECT id FROM hosted.tenant_placements ORDER BY id")).rows,
            ).toEqual(index === 2 ? [{ id: "2" }] : [{ id: "0" }, { id: "1" }]);
          });
        }
        for (const table of ["meter_rows", "meter_billing_outbox", "tenant_placements"]) {
          expect((await app.query(`SELECT id FROM hosted.${table}`)).rows).toEqual([]);
        }
        await expect(
          scoped(a, async (conn) => {
            await conn.query(
              "INSERT INTO hosted.meter_billing_outbox(team_id,id) VALUES ($1,'1')",
              [b.teamId],
            );
          }),
        ).rejects.toThrow(/row-level security/);
        await expect(
          scoped(a, async (conn) => {
            await conn.query(
              "INSERT INTO hosted.tenant_placements(tenant_id,id,value) VALUES ($1,'x','held')",
              [c.tenantId],
            );
          }),
        ).rejects.toThrow(/row-level security/);
        await scoped(a, async (conn) => {
          await conn.query(`INSERT INTO hosted.meter_rows
            (id,org_id,project_id,at,source_ref,kind,provider,account_ref,compute_origin,
             imported,source_tenant_id,source_team_id,source_id)
            VALUES ('imported','org','project',now(),'source','compute_byo','worker','customer',
             'byo_worker',true,'source-tenant','source-team','source-row')`);
        });
        for (const sql of [
          "UPDATE hosted.meter_rows SET platform_fee_usd=1 WHERE id='0'",
          "UPDATE hosted.meter_rows SET kind='model', source='model_proxy', key_origin='byo', provider_cost_usd=1, billed_usd=1 WHERE id='0'",
          "UPDATE hosted.meter_rows SET kind='storage', bucket_origin='customer', storage_event='period_charge', billed_usd=1 WHERE id='0'",
          "INSERT INTO hosted.meter_billing_outbox(id,imported) VALUES ('imported',true)",
        ]) {
          await expect(
            scoped(a, async (conn) => {
              await conn.query(sql);
            }),
          ).rejects.toThrow(/check constraint/);
        }
        await expect(
          scoped(a, async (conn) => {
            await conn.query("INSERT INTO hosted.meter_billing_outbox(id) VALUES ('imported')");
          }),
        ).rejects.toThrow(/foreign key constraint/);
        await admin.query("ALTER TABLE hosted.meter_rows ALTER COLUMN team_id SET DEFAULT 'blue'");
        await expect(verifyRlsCatalog(app)).rejects.toThrow(/scope column: meter_rows.team_id/);
        await admin.query(
          "ALTER TABLE hosted.meter_rows ALTER COLUMN team_id SET DEFAULT NULLIF(current_setting('app.team_id', true),'')",
        );
        await admin.query(
          "ALTER TABLE hosted.tenant_placements ALTER COLUMN tenant_id DROP DEFAULT",
        );
        await expect(verifyRlsCatalog(app)).rejects.toThrow(/scope column/);
      }),
    30000,
  );

  it(
    "takes a fresh snapshot after a waiting writer and lets sibling teams commit independently",
    () =>
      withHosted(async ({ concurrent, provision }) => {
        for (const s of [a, b]) await provisionHostedTeam(provision, s);
        const store = await TenantScopedStore.open(concurrent);
        const held = deferred(),
          release = deferred();
        const first = store.transaction(a, async (tx) => {
          await tx.put("clock", "x", "first");
          held.resolve();
          await release.promise;
        });
        await held.promise;
        const second = store.transaction(a, (tx) => tx.get("clock", "x"));
        try {
          await store.transaction(b, (tx) => tx.put("clock", "x", "sibling"));
        } finally {
          release.resolve();
          await first;
        }
        expect(await second).toBe("first");
      }),
    30000,
  );
});
