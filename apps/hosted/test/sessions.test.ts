/**
 * Web session hardening (#122): `__Host-` cookie prefix in production, and a list/revoke API
 * paralleling the mobile device-family controls at `apps/hosted/src/mobile-auth.ts`.
 *
 * In dev (HTTP origin, no `NODE_ENV=production`) the cookie keeps its bare name because
 * `Secure` cannot be set and `__Host-` requires it. The reader accepts either form so a
 * browser still holding a pre-deploy cookie stays signed in until its next refresh.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as guardModule from "../src/security.ts";
import { sessionLifetime } from "../src/sessions.ts";
import { digest, openStorage } from "../src/storage.ts";
import { type Fixture, fixture } from "./fixture.ts";

let f: Fixture;
const previous: Record<string, string | undefined> = {};

function setEnv(name: string, value: string | undefined): void {
  if (!(name in previous)) previous[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => {
  for (const k of Object.keys(previous)) delete previous[k];
});

afterEach(async () => {
  await f?.close();
  for (const [k, v] of Object.entries(previous)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("__Host- cookie prefix on the emitter and reader", () => {
  // Probe security() directly: the dev fixture serves over HTTP, where a browser would ignore a
  // `Secure` cookie. The emitter's contract is about the string it returns, which is purely
  // computed from the origin it is given and NODE_ENV. security() reads process.env on each call.
  function makeGuard() {
    setEnv("HOSTED_SESSION_SECRET", "test-token-session-unit-0001");
    return guardModule.security();
  }

  it("writes an __Host- prefixed cookie over https with Secure, Path=/ and no Domain", () => {
    const guard = makeGuard();
    const cookies = guard.cookie("sf_hosted_session", "host-abc123", "https://hosted.test.invalid");
    expect(cookies).toHaveLength(2);
    const rollbackCookie = cookies[1]!.split(";")[0]!;
    expect(rollbackCookie.startsWith("sf_hosted_session=host-abc123.")).toBe(true);
    const req = new Request("https://hosted.test.invalid", { headers: { cookie: rollbackCookie } });
    expect(guard.read(req, "sf_hosted_session", true)).toBeUndefined();
    const line = cookies[0] as string;
    expect(line.startsWith("__Host-sf_hosted_session=")).toBe(true);
    expect(line).toMatch(/; Secure/);
    expect(line).toMatch(/; Path=\//);
    expect(line).toMatch(/; HttpOnly/);
    expect(line).toMatch(/; SameSite=Lax/);
    // `__Host-` forbids a Domain attribute on the cookie.
    expect(line.toLowerCase()).not.toContain("; domain=");
  });

  it("keeps the bare name in dev where Secure cannot be set", () => {
    const guard = makeGuard();
    const cookies = guard.cookie("sf_hosted_session", "abc123", "http://127.0.0.1:3000");
    expect(cookies).toHaveLength(1);
    const line = cookies[0] as string;
    expect(line.startsWith("sf_hosted_session=")).toBe(true);
    expect(line).not.toContain("__Host-");
    expect(line).not.toMatch(/; Secure/);
  });

  it("clears both forms at logout so a stale pre-deploy cookie cannot hold the session alive", () => {
    const guard = makeGuard();
    const cleared = guard.cookie("sf_hosted_session", "", "https://hosted.test.invalid");
    expect(cleared.map((v) => v.split("=")[0])).toEqual([
      "__Host-sf_hosted_session",
      "sf_hosted_session",
    ]);
    for (const line of cleared) expect(line).toMatch(/; Max-Age=0/);
  });

  it("reads a legacy (bare) cookie when no __Host- form is sent", () => {
    const guard = makeGuard();
    const [legacyLine] = guard.cookie("sf_hosted_session", "token-0001", "http://127.0.0.1:3000");
    const req = new Request("http://127.0.0.1/", { headers: { cookie: legacyLine as string } });
    expect(guard.read(req, "sf_hosted_session")).toBe("token-0001");
  });

  it("verifies each cookie separately when old and new servers have written different values", () => {
    const guard = makeGuard();
    const legacy = (
      guard.cookie("sf_hosted_session", "legacy-val", "http://127.0.0.1:3000")[0] as string
    ).split(";")[0];
    const prefixed = (
      guard.cookie("sf_hosted_session", "fresh-val", "https://hosted.test.invalid")[0] as string
    ).split(";")[0];
    const req = new Request("http://127.0.0.1/", {
      headers: { cookie: `${legacy}; ${prefixed}` },
    });
    expect(guard.read(req, "sf_hosted_session", true)).toBe("fresh-val");
    expect(guard.read(req, "sf_hosted_session")).toBe("legacy-val");
  });

  it("refuses a tampered signature on either form", () => {
    const guard = makeGuard();
    const req = new Request("http://127.0.0.1/", {
      headers: {
        cookie: "sf_hosted_session=token.not-a-real-signature",
      },
    });
    expect(guard.read(req, "sf_hosted_session")).toBeUndefined();
  });
});

describe("web session list and revoke", () => {
  beforeEach(async () => {
    setEnv("HOSTED_SESSION_SECRET", "test-token-session-fixture");
    f = await fixture();
  });

  it("lists the signed-in session and marks the current one", async () => {
    const client = f.client();
    await client.register();
    const list = await client.json<{
      sessions: Array<{ id: string; current: boolean; createdAt: number; userAgent?: string }>;
    }>("GET", "/api/hosted/sessions");
    expect(list.sessions).toHaveLength(1);
    const only = list.sessions[0];
    expect(only?.current).toBe(true);
    expect(only?.id).toMatch(/^[a-f0-9]{32}$/);
    expect(only?.createdAt).toBeGreaterThan(0);
  });

  it("uses a live legacy login behind a revoked prefixed cookie and revokes it on logout", async () => {
    setEnv("TRUST_PROXY", "1");
    const secureHeaders = {
      origin: f.origin.replace("http:", "https:"),
      "x-forwarded-proto": "https",
    };
    const client = f.client();
    const account = { name: "Owner", email: "owner@example.test", password: "test-password" };
    expect(
      (await client.request("POST", "/api/hosted/auth/register", account, secureHeaders)).status,
    ).toBe(201);
    const prefix = client.jar.get("__Host-sf_hosted_session");
    if (!prefix) throw Error("Missing secure cookie");
    const bareOnly = { cookie: `sf_hosted_session=${prefix}` };
    expect((await client.request("GET", "/api/hosted/sessions", undefined, bareOnly)).status).toBe(
      401,
    );
    await client.json("POST", "/api/hosted/auth/logout", {});
    await client.json("POST", "/api/hosted/auth/login", account);
    const legacy = client.jar.get("sf_hosted_session");
    client.jar.set("__Host-sf_hosted_session", prefix);
    const inventory = await client.json<{ sessions: { current: boolean }[] }>(
      "GET",
      "/api/hosted/sessions",
    );
    expect(inventory.sessions.map((s) => s.current)).toEqual([true]);
    await client.json("POST", "/api/hosted/auth/logout", {});
    expect(
      (
        await client.request("GET", "/api/hosted/sessions", undefined, {
          cookie: `sf_hosted_session=${legacy}`,
        })
      ).status,
    ).toBe(401);
  });

  it("prefers the newest live login when the two cookie names disagree", async () => {
    setEnv("TRUST_PROXY", "1");
    const secure = { origin: f.origin.replace("http:", "https:"), "x-forwarded-proto": "https" };
    const first = f.client();
    const second = f.client();
    const account = { name: "First", email: "first@example.test", password: "test-password" };
    expect((await first.request("POST", "/api/hosted/auth/register", account, secure)).status).toBe(
      201,
    );
    await second.register("second@example.test");
    const prefixed = first.jar.get("__Host-sf_hosted_session");
    const legacy = second.jar.get("sf_hosted_session");
    if (!prefixed || !legacy) throw Error("Missing test cookies");
    const mixed = { cookie: `sf_hosted_session=${legacy}; __Host-sf_hosted_session=${prefixed}` };
    // The bare name was written last, by the sign-in an older server served. That server reads
    // only the bare name, so this version has to resolve the same account or the two disagree
    // about who is signed in for as long as the deployment serves both.
    const response = await first.request("GET", "/api/hosted/session", undefined, mixed);
    expect(await response.json()).toMatchObject({ user: { email: "second@example.test" } });
    expect((await first.request("POST", "/api/hosted/auth/logout", {}, mixed)).status).toBe(200);
    for (const cookie of [`__Host-sf_hosted_session=${prefixed}`, `sf_hosted_session=${legacy}`])
      expect(
        (await first.request("GET", "/api/hosted/sessions", undefined, { cookie })).status,
      ).toBe(401);
  });

  it("prefers the prefixed login when it is the newer of the two", async () => {
    setEnv("TRUST_PROXY", "1");
    const secure = { origin: f.origin.replace("http:", "https:"), "x-forwarded-proto": "https" };
    const older = f.client();
    const newer = f.client();
    await older.register("older@example.test");
    const legacy = older.jar.get("sf_hosted_session");
    expect(
      (
        await newer.request(
          "POST",
          "/api/hosted/auth/register",
          { name: "Newer", email: "newer@example.test", password: "test-password" },
          secure,
        )
      ).status,
    ).toBe(201);
    const prefixed = newer.jar.get("__Host-sf_hosted_session");
    if (!prefixed || !legacy) throw Error("Missing test cookies");
    // Recency decides, not the cookie name: here the prefixed sign-in is the later one.
    const mixed = { cookie: `sf_hosted_session=${legacy}; __Host-sf_hosted_session=${prefixed}` };
    const response = await older.request("GET", "/api/hosted/session", undefined, mixed);
    expect(await response.json()).toMatchObject({ user: { email: "newer@example.test" } });
  });

  it("revokes the other presented credential when clearing the caller's own cookies", async () => {
    setEnv("TRUST_PROXY", "1");
    const secure = { origin: f.origin.replace("http:", "https:"), "x-forwarded-proto": "https" };
    const client = f.client();
    const account = { name: "Owner", email: "owner@example.test", password: "test-password" };
    expect(
      (await client.request("POST", "/api/hosted/auth/register", account, secure)).status,
    ).toBe(201);
    const first = client.jar.get("__Host-sf_hosted_session");
    // A concurrent sign-in for the same account that presented no cookie of its own, as an older
    // server would serve it. Its nonce reaches the browser under the bare name only, leaving the
    // earlier prefixed credential live alongside it.
    const concurrent = f.client();
    await concurrent.json("POST", "/api/hosted/auth/login", account);
    const second = concurrent.jar.get("sf_hosted_session");
    if (!first || !second) throw Error("Missing test cookies");
    client.jar.set("__Host-sf_hosted_session", first);
    client.jar.set("sf_hosted_session", second);
    // Both are live before the revoke.
    for (const cookie of [`__Host-sf_hosted_session=${first}`, `sf_hosted_session=${second}`])
      expect(
        (await client.request("GET", "/api/hosted/sessions", undefined, { cookie })).status,
      ).toBe(200);
    const list = await client.json<{ sessions: Array<{ id: string; current: boolean }> }>(
      "GET",
      "/api/hosted/sessions",
    );
    expect(list.sessions).toHaveLength(2);
    const current = list.sessions.find((entry) => entry.current);
    if (!current) throw Error("Missing current session");
    expect((await client.request("DELETE", `/api/hosted/sessions/${current.id}`)).status).toBe(204);
    // Both cookies were cleared, so neither nonce behind them may still authenticate.
    for (const cookie of [`__Host-sf_hosted_session=${first}`, `sf_hosted_session=${second}`])
      expect(
        (await client.request("GET", "/api/hosted/sessions", undefined, { cookie })).status,
      ).toBe(401);
  });

  it("honors a workspace switch written only to the bare cookie", async () => {
    setEnv("TRUST_PROXY", "1");
    const client = f.client();
    await client.register();
    const first = await client.workspace("First");
    const second = await client.workspace("Second");
    const secure = { origin: f.origin.replace("http:", "https:"), "x-forwarded-proto": "https" };
    expect(
      (await client.request("POST", `/api/hosted/workspaces/${first.id}/select`, {}, secure))
        .status,
    ).toBe(200);
    expect(client.jar.has("__Host-sf_hosted_workspace")).toBe(true);
    await client.json("POST", `/api/hosted/workspaces/${second.id}/select`, {});
    const session = await client.json<{ activeWorkspace: { id: string } }>(
      "GET",
      "/api/hosted/session",
    );
    expect(session.activeWorkspace.id).toBe(second.id);
  });

  it("lists legacy records, updates activity and invalidates the oldest token at capacity", async () => {
    const first = f.client();
    const { user } = await first.json<{ user: { id: string } }>(
      "POST",
      "/api/hosted/auth/register",
      { name: "Owner", email: "owner@example.test", password: "test-password" },
      201,
    );
    const signed = first.jar.get("sf_hosted_session");
    if (!signed) throw Error("Missing session cookie");
    const firstKey = digest(signed.slice(0, signed.indexOf(".")));
    const createdAt = Date.now() - 600_000;
    await f.stop();
    const storage = await openStorage(f.dir);
    try {
      await storage.catalog.transaction(async (tx) => {
        for (let i = 0; i < 32; i++) {
          const key = i === 0 ? firstKey : digest(`test-token-legacy-${i}`);
          await tx.put(
            "checkpoint",
            `session/${key}`,
            JSON.stringify({
              userId: user.id,
              until: createdAt + i + sessionLifetime,
            }),
          );
        }
      });
    } finally {
      await storage.catalog.close();
      await storage.close();
    }
    const restarted = await fixture({ dataDir: f.dir });
    try {
      const legacyClient = restarted.client();
      legacyClient.jar.set("sf_hosted_session", signed);
      type Listing = {
        sessions: { id: string; createdAt: number; lastSeenAt: number; current: boolean }[];
      };
      const before = await legacyClient.json<Listing>("GET", "/api/hosted/sessions");
      expect(before.sessions).toHaveLength(32);
      const current = before.sessions.find((entry) => entry.current);
      expect(current?.createdAt).toBe(createdAt);
      expect(current?.lastSeenAt).toBeGreaterThan(createdAt);
      const second = restarted.client();
      await second.json("POST", "/api/hosted/auth/login", {
        email: "owner@example.test",
        password: "test-password",
      });
      expect((await legacyClient.request("GET", "/api/hosted/sessions")).status).toBe(401);
      const after = await second.json<Listing>("GET", "/api/hosted/sessions");
      expect(after.sessions).toHaveLength(32);
      const legacy = after.sessions.find((entry) => !entry.current)!;
      expect((await second.request("DELETE", `/api/hosted/sessions/${legacy.id}`)).status).toBe(
        204,
      );
      expect((await second.json<Listing>("GET", "/api/hosted/sessions")).sessions).toHaveLength(31);
    } finally {
      await restarted.close();
    }
  });

  it("removes the previous account's session when switching users", async () => {
    const first = f.client();
    await first.register();
    const otherDevice = f.client();
    await otherDevice.json("POST", "/api/hosted/auth/login", {
      email: "owner@example.test",
      password: "test-password",
    });
    await first.register("other@example.test");
    const list = await otherDevice.json<{ sessions: { current: boolean }[] }>(
      "GET",
      "/api/hosted/sessions",
    );
    expect(list.sessions).toHaveLength(1);
    expect(list.sessions[0]?.current).toBe(true);
  });

  it("revoking another session invalidates its token, keeping the caller's own alive", async () => {
    const first = f.client();
    const second = f.client();
    const params = { email: "owner@example.test", name: "Owner", password: "test-password-0004" };
    await first.json("POST", "/api/hosted/auth/register", params, 201);
    await second.json("POST", "/api/hosted/auth/login", params, 200);
    // Both clients have their own session now. The caller is `first`; revoke `second`.
    const list = await first.json<{
      sessions: Array<{ id: string; current: boolean }>;
    }>("GET", "/api/hosted/sessions");
    expect(list.sessions).toHaveLength(2);
    const other = list.sessions.find((s) => !s.current);
    expect(other).toBeDefined();
    const revoked = await first.request("DELETE", `/api/hosted/sessions/${other!.id}`);
    expect(revoked.status).toBe(204);
    // The caller's session still works.
    expect(
      (await first.json<{ user: { id: string } }>("GET", "/api/hosted/session")).user,
    ).toBeTruthy();
    // The revoked session no longer identifies anyone, so /session returns user: null.
    expect((await second.json<{ user: unknown }>("GET", "/api/hosted/session")).user).toBeNull();
  });

  it("revoking the caller's own session clears its cookies", async () => {
    const client = f.client();
    await client.register();
    const list = await client.json<{ sessions: Array<{ id: string; current: boolean }> }>(
      "GET",
      "/api/hosted/sessions",
    );
    const active = list.sessions.find((s) => s.current);
    expect(active).toBeDefined();
    const res = await client.request("DELETE", `/api/hosted/sessions/${active!.id}`);
    expect(res.status).toBe(204);
    const cleared = res.headers.getSetCookie().map((v) => v.split("=")[0]);
    expect(cleared).toContain("sf_hosted_session");
    // The follow-up probe is unauthenticated: user is null.
    expect((await client.json<{ user: unknown }>("GET", "/api/hosted/session")).user).toBeNull();
  });

  it("answers 404 for an id the caller does not own, or an unknown id", async () => {
    const owner = f.client();
    const other = f.client();
    await owner.json(
      "POST",
      "/api/hosted/auth/register",
      { email: "owner@example.test", name: "Owner", password: "test-password-0005" },
      201,
    );
    await other.json(
      "POST",
      "/api/hosted/auth/register",
      { email: "other@example.test", name: "Other", password: "test-password-0006" },
      201,
    );
    const otherList = await other.json<{ sessions: Array<{ id: string }> }>(
      "GET",
      "/api/hosted/sessions",
    );
    const victimId = otherList.sessions[0]!.id;
    // The owner cannot see or revoke another user's session.
    const ownerList = await owner.json<{ sessions: Array<{ id: string }> }>(
      "GET",
      "/api/hosted/sessions",
    );
    expect(ownerList.sessions.find((s) => s.id === victimId)).toBeUndefined();
    const forbidden = await owner.request("DELETE", `/api/hosted/sessions/${victimId}`);
    expect(forbidden.status).toBe(404);
    const unknown = await owner.request("DELETE", `/api/hosted/sessions/${"0".repeat(32)}`);
    expect(unknown.status).toBe(404);
    // The victim's session is unaffected.
    expect(
      (await other.json<{ user: { id: string } }>("GET", "/api/hosted/session")).user,
    ).toBeTruthy();
  });

  it("requires sign-in", async () => {
    const client = f.client();
    const res = await client.request("GET", "/api/hosted/sessions");
    expect(res.status).toBe(401);
  });

  it("records the User-Agent on a new session", async () => {
    const client = f.client();
    await client.request(
      "POST",
      "/api/hosted/auth/register",
      { email: "ua@example.test", name: "UA", password: "test-password-0007" },
      {
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 TestClient/1.0",
      },
    );
    const list = await client.json<{ sessions: Array<{ userAgent?: string }> }>(
      "GET",
      "/api/hosted/sessions",
    );
    expect(list.sessions[0]?.userAgent).toContain("TestClient/1.0");
  });
});
