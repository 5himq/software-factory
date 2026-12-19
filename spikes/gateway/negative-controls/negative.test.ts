/**
 * Negative controls: a gateway that is wrong on purpose, to prove that the
 * upstream servers and the broker hold on their own.
 *
 * These need the overlay in this directory on top of the default stack
 * (../run.sh starts it). The misconfigured gateway is a separate container
 * with its own client identity and its own run-token audience, so the runs
 * here are minted for it and are useless at the agent gateway.
 */
import { readFile } from "node:fs/promises";
import type { SigningKey } from "@agentrail/broker";
import { beforeEach, describe, expect, it } from "vitest";
import {
  GATEWAY_AUDIENCE,
  GATEWAY_CLIENT_ID,
  HOST,
  KEY_FILES,
  NEGATIVE_GATEWAY_AUDIENCE,
  NEGATIVE_GATEWAY_CLIENT_ID,
  PORTS,
  RUN_ISSUER,
  TRACKER_RESOURCE,
} from "../src/config.ts";
import { loadCoordinatorKey, startRun } from "../src/coordinator.ts";
import {
  callTool,
  exchangeAsGateway,
  INITIALIZE,
  listTools,
  loadGatewayClientKey,
  openSession,
  request,
  resetUpstreamAudits,
  rpc,
  TOKEN_SHAPED,
  toolText,
  transcript,
  upstreamAudit,
} from "../test/support.ts";

let coordinator: SigningKey;
beforeEach(async () => {
  coordinator ??= await loadCoordinatorKey();
  await resetUpstreamAudits();
});

/** A run minted for the negative-control gateway, as its tests need. */
function startNegativeRun(profile: string) {
  return startRun(coordinator, { profile, audience: NEGATIVE_GATEWAY_AUDIENCE });
}

describe("a misconfigured gateway is still stopped upstream", () => {
  it("a gateway that passes the run token through gets it refused upstream", async () => {
    // Route /passthrough forwards the agent's token as is: the "token
    // passthrough" the MCP authorization spec forbids.
    const run = await startNegativeRun("repo-admin");
    const url = `${HOST.misconfigured}/passthrough/mcp`;
    const init = await rpc(url, run.token, request("initialize", INITIALIZE));
    expect(init.status).not.toBe(200);
    expect(init.sessionId).toBeUndefined();

    const tracker = await upstreamAudit("tracker");
    expect(tracker.tokens.length).toBeGreaterThan(0);
    for (const token of tracker.tokens) {
      expect(token.accepted).toBe(false);
      expect(token.aud).toBe(NEGATIVE_GATEWAY_AUDIENCE);
    }
    expect(tracker.methods).toEqual([]);
    expect(tracker.calls).toEqual([]);
  });

  it("a gateway that sends one server's token to another gets it refused upstream", async () => {
    // Route /wrong-audience sends the wiki a token exchanged for the tracker.
    const run = await startNegativeRun("bugfix-small");
    const url = `${HOST.misconfigured}/wrong-audience/mcp`;
    const init = await rpc(url, run.token, request("initialize", INITIALIZE));
    expect(init.status).not.toBe(200);

    const wiki = await upstreamAudit("wiki");
    expect(wiki.tokens.length).toBeGreaterThan(0);
    for (const token of wiki.tokens) {
      // A real upstream token, validly signed and unexpired, for the wrong server.
      expect(token.accepted).toBe(false);
      expect(token.aud).toBe(TRACKER_RESOURCE);
      expect(token.reason).toBe("bad aud");
      expect(token.expiresIn).toBeGreaterThan(0);
    }
    expect(wiki.methods).toEqual([]);
  });
});

describe("a gateway with no authorization rules (documented failure mode)", () => {
  it("lists every tool, and the token's scope is then the only thing left", async () => {
    // agentgateway allows everything when a route has no mcpAuthorization rules.
    // This test pins that behaviour down, so nobody assumes default-deny.
    const run = await startNegativeRun("triage-readonly");
    const url = `${HOST.misconfigured}/no-rules/mcp`;
    const session = await openSession(run.token, url);
    expect(await listTools(run.token, session, url)).toEqual([
      "tracker_comment_issue",
      "tracker_delete_repo",
      "tracker_read_issue",
    ]);
    // The broker still only gave this run `issues:read`, so the upstream server
    // itself refuses the destructive call.
    const reply = await callTool(run.token, session, "tracker_delete_repo", { repo: "web" }, url);
    expect(toolText(reply)).toBeUndefined();
    expect(reply.text).toContain("insufficient_scope");
    expect((await upstreamAudit("tracker")).calls.map((call) => call.outcome)).toEqual([
      "insufficient_scope",
    ]);
  });
});

describe("the negative controls cannot be reached with an agent's run token", () => {
  const routes = ["passthrough", "wrong-audience", "no-rules"] as const;

  it("a run token minted for the agent gateway is refused on every negative-control route", async () => {
    // This is the hole the controls used to leave open: the same token, a
    // second listener, and a route with no tool filter.
    const run = await startRun(coordinator, { profile: "triage-readonly" });
    expect(run.claims.aud).toBe(GATEWAY_AUDIENCE);
    for (const route of routes) {
      const url = `${HOST.misconfigured}/${route}/mcp`;
      const init = await rpc(url, run.token, request("initialize", INITIALIZE));
      expect(init.status).toBe(401);
      expect(init.sessionId).toBeUndefined();
      const list = await rpc(url, run.token, request("tools/list"));
      expect(list.status).toBe(401);
      expect(list.text.includes("delete_repo")).toBe(false);
      const call = await callTool(run.token, undefined, "tracker_delete_repo", { repo: "x" }, url);
      expect(call.status).toBe(401);
    }
    // Refused at the door: nothing was forwarded, not even the token.
    for (const server of ["tracker", "wiki"] as const) {
      const seen = await upstreamAudit(server);
      expect(seen.tokens).toEqual([]);
      expect(seen.calls).toEqual([]);
    }
  });

  it("the broker ties each gateway identity to its own run-token audience", async () => {
    const agentRun = await startRun(coordinator, { profile: "triage-readonly" });
    const negativeRun = await startNegativeRun("triage-readonly");
    const agentGateway = await loadGatewayClientKey();
    const negativeGateway = await loadGatewayClientKey({
      pem: KEY_FILES.negativeGatewayClientPem,
      jwks: KEY_FILES.negativeGatewayClientJwks,
    });
    const attempt = async (key: SigningKey, clientId: string, token: string) =>
      (await exchangeAsGateway(key, token, TRACKER_RESOURCE, clientId)).status;

    // Each identity can exchange the tokens minted for it...
    expect(await attempt(agentGateway, GATEWAY_CLIENT_ID, agentRun.token)).toBe(200);
    expect(await attempt(negativeGateway, NEGATIVE_GATEWAY_CLIENT_ID, negativeRun.token)).toBe(200);
    // ...and neither can exchange the other's, or use the other's name.
    expect(await attempt(negativeGateway, NEGATIVE_GATEWAY_CLIENT_ID, agentRun.token)).toBe(400);
    expect(await attempt(agentGateway, GATEWAY_CLIENT_ID, negativeRun.token)).toBe(400);
    expect(await attempt(negativeGateway, GATEWAY_CLIENT_ID, agentRun.token)).toBe(401);
    expect(await attempt(agentGateway, NEGATIVE_GATEWAY_CLIENT_ID, negativeRun.token)).toBe(401);
  });

  it("a run token minted for the negative controls is refused by the agent gateway", async () => {
    const run = await startNegativeRun("repo-admin");
    const init = await rpc(HOST.gateway, run.token, request("initialize", INITIALIZE));
    expect(init.status).toBe(401);
    expect((await upstreamAudit("tracker")).tokens).toEqual([]);
  });

  it("nothing token-shaped comes back from the negative-control routes either", async () => {
    const run = await startNegativeRun("bugfix-small");
    const before = transcript.length;
    for (const route of routes) {
      await rpc(`${HOST.misconfigured}/${route}/mcp`, run.token, request("initialize", INITIALIZE));
      await rpc(`${HOST.misconfigured}/${route}/mcp`, run.token, request("tools/list"));
    }
    expect(transcript.length - before).toBe(6);
    for (const entry of transcript.slice(before)) {
      expect(entry.includes(run.token)).toBe(false);
      expect(TOKEN_SHAPED.test(entry)).toBe(false);
    }
  });
});

describe("the negative-control config matches the spike's constants", () => {
  it("uses its own port, audience and client identity, and only in the overlay", async () => {
    const yaml = await readFile(new URL("./gateway-config.yaml", import.meta.url), "utf8");
    for (const expected of [
      `- port: ${PORTS.misconfigured}`,
      `issuer: ${RUN_ISSUER}`,
      `- ${NEGATIVE_GATEWAY_AUDIENCE}`,
      `clientId: ${NEGATIVE_GATEWAY_CLIENT_ID}`,
      "file: /run/sf/gateway-negative-client.pem",
    ]) {
      expect(yaml.includes(expected)).toBe(true);
    }
    // It never accepts the agent gateway's audience or borrows its identity.
    expect(yaml).not.toContain(`- ${GATEWAY_AUDIENCE}`);
    expect(yaml).not.toMatch(new RegExp(`clientId: ${GATEWAY_CLIENT_ID}\\s*$`, "m"));
    expect(yaml).not.toContain("gateway-client.pem\n");

    const overlay = await readFile(new URL("./docker-compose.yaml", import.meta.url), "utf8");
    // Loopback only, on whatever host port is free (run.sh reads it back).
    expect(overlay).toContain(`"127.0.0.1::${PORTS.misconfigured}"`);
    expect(overlay).toContain("container_name: sf-p0-08-gateway-negative");
    expect(overlay).toContain("NEGATIVE_CONTROL_GATEWAY_JWKS_FILE");
  });
});
