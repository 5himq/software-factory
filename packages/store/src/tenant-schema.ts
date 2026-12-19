// Installed once in a dedicated hosted database by its DDL owner. No legacy store migration
// or application connection runs this script. Provision the cluster roles separately.
export const hostedRoles = ["sf_app", "sf_lookup", "sf_org_writer", "sf_provision"] as const;
export function createHostedRole(role: (typeof hostedRoles)[number]) {
  if (!hostedRoles.includes(role)) throw new Error("unknown hosted role");
  return `CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`;
}
export const hostedRoleDdl = hostedRoles.map((role) => `${createHostedRole(role)};`).join("\n");

export const sideStateTables = Object.freeze([
  "people_outbox",
  "slack_links",
  "push_subscriptions",
  "check_publications",
  "broker_runs",
  "broker_replays",
  "intake_cursors",
  "accepted_heads",
  "mcp_session_holds",
  "node_join_tokens",
  "effector_locks",
] as const);

const tenant = "NULLIF(current_setting('app.tenant_id', true),'')::uuid";
const team = "NULLIF(current_setting('app.team_id', true),'')";
const tenantPredicate = `tenant_id = ${tenant}`;
const teamPredicate = `${tenantPredicate} AND team_id = ${team}`;
const scope = `tenant_id uuid NOT NULL DEFAULT ${tenant}, team_id text NOT NULL DEFAULT ${team}`;
const prefix = "tenant_id,team_id";
const dataTables = {
  sf_state: `bucket text NOT NULL, key text NOT NULL, value text NOT NULL, PRIMARY KEY (${prefix},bucket,key)`,
  sf_event: `position bigint NOT NULL, id text NOT NULL, node text NOT NULL, seq bigint NOT NULL,
    body text NOT NULL, PRIMARY KEY (${prefix},position), UNIQUE (${prefix},id), UNIQUE (${prefix},node,seq)`,
  sf_queue: `kind text NOT NULL, key text NOT NULL, due double precision NOT NULL, ordinal bigint NOT NULL,
    done integer NOT NULL, body text NOT NULL, PRIMARY KEY (${prefix},kind,key)`,
  ...Object.fromEntries(
    sideStateTables.map((name) => [
      name,
      `id text NOT NULL, value text NOT NULL, holder text, epoch bigint, expires_at bigint,
      CHECK ((holder IS NULL AND epoch IS NULL AND expires_at IS NULL) OR
             (holder IS NOT NULL AND epoch IS NOT NULL AND expires_at IS NOT NULL)),
      PRIMARY KEY (${prefix},id)`,
    ]),
  ),
};

export const teamTables = Object.freeze([
  ...Object.keys(dataTables),
  "team_versions",
  "meter_rows",
  "meter_billing_outbox",
]);
const force = (name: string) => `ALTER TABLE hosted.${name} ENABLE ROW LEVEL SECURITY;
  ALTER TABLE hosted.${name} FORCE ROW LEVEL SECURITY;`;

export const hostedCatalogScope = {
  tenantId: "00000000-0000-0000-0000-000000000001",
  teamId: "catalog",
} as const;
const sessionRow = `tenant_id='${hostedCatalogScope.tenantId}' AND team_id='${hostedCatalogScope.teamId}'
  AND bucket='checkpoint' AND key LIKE 'session/sha256:%'`;
// Stored columns let the restricted app role use ordinary indexed comparisons under RLS.
export const hostedSessionRowsSql = `SELECT key,value FROM hosted.sf_state
  WHERE web_session_owner=$1 AND web_session_until>$2`;

/** Run as the DDL owner when upgrading an existing hosted catalog. */
export const hostedSessionIndexDdl = `ALTER TABLE hosted.sf_state
  ADD COLUMN IF NOT EXISTS web_session_owner text GENERATED ALWAYS AS
    (CASE WHEN ${sessionRow} THEN value::json->>'userId' END) STORED,
  ADD COLUMN IF NOT EXISTS web_session_until bigint GENERATED ALWAYS AS
    (CASE WHEN ${sessionRow} THEN (value::json->>'until')::bigint END) STORED;
CREATE INDEX IF NOT EXISTS sf_web_sessions ON hosted.sf_state
  (web_session_owner,web_session_until) WHERE web_session_owner IS NOT NULL;`;

export const hostedSchemaDdl = `
BEGIN;
DO $$ BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC',current_database());
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA hosted;
COMMENT ON SCHEMA hosted IS 'agentrail hosted schema version 4';
CREATE SCHEMA sf_routing;
REVOKE ALL ON SCHEMA hosted, sf_routing FROM PUBLIC;
GRANT USAGE ON SCHEMA hosted TO sf_app,sf_org_writer,sf_provision;
GRANT USAGE ON SCHEMA sf_routing TO sf_lookup,sf_provision;
CREATE TABLE hosted.team_versions (${scope}, version integer NOT NULL CHECK (version=4), PRIMARY KEY (${prefix}));
${force("team_versions")}
CREATE POLICY team_read ON hosted.team_versions FOR SELECT TO sf_app USING (${teamPredicate});
CREATE POLICY team_birth ON hosted.team_versions FOR INSERT TO sf_provision WITH CHECK (${teamPredicate});
GRANT SELECT ON hosted.team_versions TO sf_app;
GRANT INSERT ON hosted.team_versions TO sf_provision;
${Object.entries(dataTables)
  .map(
    ([name, columns]) => `
CREATE TABLE hosted.${name} (${scope}, ${columns},
 FOREIGN KEY (${prefix}) REFERENCES hosted.team_versions (${prefix}));
${force(name)}
CREATE POLICY team_rows ON hosted.${name} FOR ALL TO sf_app USING (${teamPredicate}) WITH CHECK (${teamPredicate});
GRANT SELECT,INSERT,UPDATE,DELETE ON hosted.${name} TO sf_app;`,
  )
  .join("\n")}
${hostedSessionIndexDdl}
CREATE INDEX sf_due ON hosted.sf_queue (${prefix},kind,done,due,ordinal,key);
CREATE INDEX sf_ordinal ON hosted.sf_queue (${prefix},ordinal);
CREATE TABLE hosted.org_config (tenant_id uuid NOT NULL DEFAULT ${tenant}, id text NOT NULL,
 value text NOT NULL, PRIMARY KEY (tenant_id,id));
${force("org_config")}
CREATE POLICY org_read ON hosted.org_config FOR SELECT TO sf_app USING (${tenantPredicate});
CREATE POLICY org_write ON hosted.org_config FOR ALL TO sf_org_writer USING (${tenantPredicate}) WITH CHECK (${tenantPredicate});
GRANT SELECT ON hosted.org_config TO sf_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON hosted.org_config TO sf_org_writer;

CREATE TABLE hosted.tenant_placements (tenant_id uuid NOT NULL DEFAULT ${tenant},
 id text NOT NULL, value text NOT NULL, PRIMARY KEY (tenant_id,id));
${force("tenant_placements")}
CREATE POLICY tenant_rows ON hosted.tenant_placements FOR ALL TO sf_app USING (${tenantPredicate}) WITH CHECK (${tenantPredicate});
GRANT SELECT,INSERT,UPDATE,DELETE ON hosted.tenant_placements TO sf_app;

-- Keep in sync with the ledger's METERING_SCHEMA_SQL.
CREATE TABLE hosted.meter_rows (
  tenant_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true),'')::uuid,
  team_id text NOT NULL DEFAULT NULLIF(current_setting('app.team_id', true),''),
  id text NOT NULL,
  org_id text NOT NULL,
  project_id text NOT NULL,
  at timestamptz NOT NULL,
  source_ref text NOT NULL,
  imported boolean NOT NULL DEFAULT false,
  source_tenant_id text,
  source_team_id text,
  source_id text,
  kind text NOT NULL CHECK (kind IN ('model', 'compute_hosted', 'compute_byo', 'storage', 'adjustment')),
  provider text NOT NULL,
  account_ref text NOT NULL,
  provider_cost_usd numeric,
  platform_fee_usd numeric,
  billed_usd numeric,
  source text,
  key_origin text,
  model text,
  input_tokens bigint,
  output_tokens bigint,
  cache_read_tokens bigint,
  cache_write_tokens bigint,
  price_table_version text,
  compute_origin text,
  duration_seconds numeric,
  bucket_origin text,
  bucket_ref text,
  object_sha256 text,
  object_version text,
  delta_bytes numeric,
  storage_event text,
  byte_milliseconds numeric,
  corrects text,
  upstream_adjustment_id text,
  reason text,
  product text,
  period_start timestamptz,
  period_end timestamptz,
  adjustable boolean GENERATED ALWAYS AS (COALESCE(
    (kind IN ('model', 'storage') AND billed_usd > 0)
    OR (kind = 'compute_hosted' AND provider_cost_usd > 0), false
  )) STORED,
  target_adjustable boolean GENERATED ALWAYS AS (CASE WHEN kind = 'adjustment' THEN true END) STORED,
  PRIMARY KEY (tenant_id, team_id, id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES hosted.team_versions (tenant_id, team_id),
  UNIQUE (tenant_id, team_id, id, imported),
  UNIQUE (tenant_id, team_id, id, adjustable),
  CHECK (
    (imported AND source_tenant_id IS NOT NULL AND source_team_id IS NOT NULL AND source_id IS NOT NULL)
    OR (NOT imported AND source_tenant_id IS NULL AND source_team_id IS NULL AND source_id IS NULL)
  ),
  CHECK (billed_usd IS NULL OR billed_usd::text NOT IN ('NaN', 'Infinity', '-Infinity')),
  CHECK (provider_cost_usd IS NULL OR (provider_cost_usd >= 0 AND provider_cost_usd < 'Infinity'::numeric)),
  CHECK (platform_fee_usd IS NULL OR (platform_fee_usd >= 0 AND platform_fee_usd < 'Infinity'::numeric)),
  CHECK (kind <> 'compute_byo' OR (
    compute_origin IS NOT NULL AND compute_origin IN ('byo_worker', 'byo_account')
    AND provider_cost_usd IS NULL AND platform_fee_usd IS NULL AND billed_usd IS NULL
  )),
  CHECK (kind <> 'compute_hosted' OR (
    compute_origin IS NOT NULL AND compute_origin = 'hosted'
    AND provider_cost_usd IS NOT NULL AND platform_fee_usd IS NOT NULL
    AND billed_usd IS NOT NULL AND billed_usd >= 0
    AND billed_usd = provider_cost_usd + platform_fee_usd
  )),
  CHECK (kind = 'compute_hosted' OR platform_fee_usd IS NULL),
  CHECK (kind <> 'model' OR (
    source IS NOT NULL AND source = 'model_proxy'
    AND key_origin IS NOT NULL AND provider_cost_usd IS NOT NULL AND billed_usd IS NOT NULL
    AND ((key_origin = 'platform' AND billed_usd = provider_cost_usd)
      OR (key_origin = 'byo' AND billed_usd = 0))
  )),
  CHECK (kind <> 'storage' OR (
    bucket_origin IS NOT NULL AND billed_usd IS NOT NULL AND storage_event IS NOT NULL
    AND ((storage_event IN ('created', 'deleted') AND billed_usd = 0) OR storage_event = 'period_charge')
    AND ((bucket_origin = 'platform' AND billed_usd >= 0)
      OR (bucket_origin = 'customer' AND billed_usd = 0))
  )),
  CHECK (kind <> 'adjustment' OR (
    corrects IS NOT NULL AND upstream_adjustment_id IS NOT NULL AND billed_usd IS NOT NULL AND billed_usd < 0
  )),
  FOREIGN KEY (tenant_id, team_id, corrects, target_adjustable)
    REFERENCES hosted.meter_rows (tenant_id, team_id, id, adjustable)
);

CREATE TABLE hosted.meter_billing_outbox (
  tenant_id uuid NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true),'')::uuid,
  team_id text NOT NULL DEFAULT NULLIF(current_setting('app.team_id', true),''),
  id text NOT NULL,
  imported boolean NOT NULL DEFAULT false CHECK (NOT imported),
  attempted boolean NOT NULL DEFAULT false,
  receipt text CHECK (receipt IS NULL OR (attempted AND length(btrim(receipt)) > 0)),
  PRIMARY KEY (tenant_id, team_id, id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES hosted.team_versions (tenant_id, team_id),
  FOREIGN KEY (tenant_id, team_id, id, imported) REFERENCES hosted.meter_rows (tenant_id, team_id, id, imported)
);

ALTER TABLE hosted.meter_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosted.meter_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY team_rows ON hosted.meter_rows FOR ALL TO sf_app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true),'')::uuid AND team_id = NULLIF(current_setting('app.team_id', true),''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true),'')::uuid AND team_id = NULLIF(current_setting('app.team_id', true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON hosted.meter_rows TO sf_app;

ALTER TABLE hosted.meter_billing_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE hosted.meter_billing_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY team_rows ON hosted.meter_billing_outbox FOR ALL TO sf_app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true),'')::uuid AND team_id = NULLIF(current_setting('app.team_id', true),''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true),'')::uuid AND team_id = NULLIF(current_setting('app.team_id', true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON hosted.meter_billing_outbox TO sf_app;

CREATE TABLE sf_routing.credentials (kind text NOT NULL CHECK (kind IN
 ('session','device_key','relay_endpoint','sso_connection','enrollment_token')),
 digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'), tenant_id uuid NOT NULL, team_id text NOT NULL,
 active boolean NOT NULL DEFAULT true, PRIMARY KEY (kind,digest),
 FOREIGN KEY (${prefix}) REFERENCES hosted.team_versions (${prefix}));
GRANT INSERT, UPDATE(active), SELECT(kind,digest) ON sf_routing.credentials TO sf_provision;
CREATE FUNCTION sf_routing.resolve(text,text)
 RETURNS TABLE (tenant_id uuid,team_id text,kind text,active boolean)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
 AS 'SELECT c.tenant_id,c.team_id,c.kind,c.active FROM sf_routing.credentials c WHERE c.kind=$1 AND c.digest=$2';
REVOKE ALL ON FUNCTION sf_routing.resolve(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sf_routing.resolve(text,text) TO sf_lookup;
COMMIT;`;
