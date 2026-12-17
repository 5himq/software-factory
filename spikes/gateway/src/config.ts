/**
 * One place for every name, port and identifier in the spike. The services,
 * the tests and `gateway/config.yaml` must agree on these; the tests check the
 * YAML against this file.
 *
 * Identifiers (issuers, audiences, resource URIs) use the Docker network's
 * service names, because that is what the services see. The tests reach the
 * same services through ports published on 127.0.0.1.
 */
export const PORTS = {
  /** The agent-facing MCP gateway. */
  gateway: 59000,
  /**
   * The negative-control gateway: a separate container that is wrong on
   * purpose. It is not part of the default stack and nothing may listen here
   * unless the overlay in negative-controls/ is on.
   */
  misconfigured: 59002,
  coordinator: 59010,
  broker: 59020,
  upstreamAs: 59030,
  tracker: 59040,
  wiki: 59041,
} as const;

export const RUN_ISSUER = `http://coordinator:${PORTS.coordinator}`;
export const GATEWAY_AUDIENCE = `http://gateway:${PORTS.gateway}/mcp`;
export const BROKER_ISSUER = `http://broker:${PORTS.broker}`;
export const UPSTREAM_AS_ISSUER = `http://upstream-as:${PORTS.upstreamAs}`;
export const TRACKER_RESOURCE = `http://upstream-tracker:${PORTS.tracker}/mcp`;
export const WIKI_RESOURCE = `http://upstream-wiki:${PORTS.wiki}/mcp`;

/** The gateway's client id at the broker, and the broker's at the upstream AS. */
export const GATEWAY_CLIENT_ID = "sf-gateway";
export const BROKER_CLIENT_ID = "sf-broker";

/**
 * The negative-control gateway's identity. The broker registers it only when
 * the overlay hands it this client's public key. Its run-token audience is its
 * own, so a run token for the agent gateway is useless there and the reverse.
 */
export const NEGATIVE_GATEWAY_CLIENT_ID = "sf-gateway-negative";
export const NEGATIVE_GATEWAY_AUDIENCE = `http://gateway-negative:${PORTS.misconfigured}/mcp`;

/**
 * The mock MCP servers as OAuth resource servers: each has a client id at the
 * upstream authorization server so it can introspect (RFC 7662) the tokens it
 * is shown, and publishes the key it signs those requests with.
 */
export const RESOURCE_SERVERS = [
  {
    name: "tracker",
    clientId: "sf-rs-tracker",
    resource: TRACKER_RESOURCE,
    jwksUrl: `http://upstream-tracker:${PORTS.tracker}/.well-known/jwks.json`,
  },
  {
    name: "wiki",
    clientId: "sf-rs-wiki",
    resource: WIKI_RESOURCE,
    jwksUrl: `http://upstream-wiki:${PORTS.wiki}/.well-known/jwks.json`,
  },
] as const;

export const TEAM = "acme";
export const BOT = `bot:${TEAM}`;

/** Lifetime of upstream access tokens in the simulated authorization server. */
export const UPSTREAM_TOKEN_TTL_SECONDS = 120;

/** The connections "an admin made once": what the bot was granted upstream. */
export const CONNECTIONS = [
  {
    subject: BOT,
    resource: TRACKER_RESOURCE,
    scopes: ["issues:read", "issues:write", "repo:admin"],
  },
  { subject: BOT, resource: WIKI_RESOURCE, scopes: ["pages:read", "pages:write"] },
] as const;

/** Where the tests, running on the host, reach each service. */
export const HOST = {
  gateway: `http://127.0.0.1:${PORTS.gateway}/mcp`,
  /** Published on a free loopback port; run.sh exports it as SF_NEGATIVE_GATEWAY_PORT. */
  misconfigured: `http://127.0.0.1:${process.env.SF_NEGATIVE_GATEWAY_PORT ?? PORTS.misconfigured}`,
  coordinator: `http://127.0.0.1:${PORTS.coordinator}`,
  broker: `http://127.0.0.1:${PORTS.broker}`,
  upstreamAs: `http://127.0.0.1:${PORTS.upstreamAs}`,
  tracker: `http://127.0.0.1:${PORTS.tracker}`,
  wiki: `http://127.0.0.1:${PORTS.wiki}`,
} as const;

/** Runtime-generated key material lives here. The directory is git-ignored. */
export const RUN_DIR = new URL("../.run/", import.meta.url);
export const KEY_FILES = {
  /** Private: read only by the coordinator stand-in (the tests and the mint script). */
  coordinatorPrivateJwk: new URL("keys/coordinator.private.jwk.json", RUN_DIR),
  coordinatorJwks: new URL("keys/coordinator.jwks.json", RUN_DIR),
  /** Private: mounted read-only into the gateway container, nowhere else. */
  gatewayClientPem: new URL("keys/gateway-client.pem", RUN_DIR),
  gatewayClientJwks: new URL("keys/gateway-client.jwks.json", RUN_DIR),
  /** Secret: the gateway's session-encryption key, as an env file for compose. */
  gatewayEnv: new URL("keys/gateway.env", RUN_DIR),
  /** The negative-control gateway's own key, public half and session key. Overlay only. */
  negativeGatewayClientPem: new URL("keys/gateway-negative-client.pem", RUN_DIR),
  negativeGatewayClientJwks: new URL("keys/gateway-negative-client.jwks.json", RUN_DIR),
  negativeGatewayEnv: new URL("keys/gateway-negative.env", RUN_DIR),
} as const;

export function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") throw new Error(`missing environment variable ${name}`);
  return value;
}

/** One JSON object per line on stdout. Never pass token material to this. */
export function log(service: string, event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), service, event, ...fields }));
}
