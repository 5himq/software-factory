import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostedApp } from "@agentrail/hosted";
import { afterEach, describe, expect, it } from "vitest";
import { connectionConfig } from "../src/config.ts";
import { parseDeepLink } from "../src/deep-link.ts";
import {
  clearHostedSession,
  createMacDeviceId,
  type HostedSession,
  hostedLogin,
  hostedLogout,
  hostedTransport,
  hostedWebLogin,
  hostedWebLogout,
  hostedWindowPath,
  hostedWorkspaces,
  normalizeHostedOrigin,
  probeHostedServer,
  readHostedSession,
  writeHostedSession,
} from "../src/hosted.ts";
import { type InboxUpdate, type WatchState, watchInbox } from "../src/inbox.ts";
import { safePath } from "../src/notifications.ts";
import { connectionLine } from "../src/present.ts";

async function until(check: () => boolean, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function startHosted() {
  const dir = await mkdtemp(join(tmpdir(), "sf-mac-hosted-"));
  const app = await createHostedApp({ dataDir: dir, delayMs: 5 });
  const serve = process.versions.bun
    ? (await import("@agentrail/server/serve-bun")).serveBun
    : (await import("@agentrail/server/serve-node")).serveNode;
  const server = await serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
  const origin = `http://127.0.0.1:${server.port}`;

  const jar = new Map<string, string>();
  async function webJson<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    expectedStatus = 200,
  ): Promise<T> {
    const res = await fetch(origin + path, {
      method,
      headers: {
        origin,
        "content-type": "application/json",
        ...(jar.size > 0 ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) jar.set(k!, v);
      else jar.delete(k!);
    }
    const data = await res.json();
    expect(res.status, JSON.stringify(data)).toBe(expectedStatus);
    return data as T;
  }

  return {
    dir,
    origin,
    webJson,
    async close() {
      await server.close();
      await app.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("Mac hosted connection", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("parses hosted connection config and rejects unsafe HTTP origins", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sf-mac-cfg-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const httpsCfg = connectionConfig(
      ["--hosted-url", "https://app.agentrail.co/", "--workspace", "ws_123"],
      dir,
    );
    expect(httpsCfg.mode).toBe("hosted");
    expect(httpsCfg.origin).toBe("https://app.agentrail.co");
    expect(httpsCfg.workspaceId).toBe("ws_123");
    expect(httpsCfg.ownerSocket).toBeUndefined();

    const localCfg = connectionConfig(["--hosted-url", "http://127.0.0.1:8787"], dir);
    expect(localCfg.mode).toBe("hosted");
    expect(localCfg.origin).toBe("http://127.0.0.1:8787");

    expect(() => normalizeHostedOrigin("http://app.agentrail.co")).toThrow(/HTTPS/);
    expect(() => normalizeHostedOrigin("https://app.agentrail.co/path")).toThrow(/origin/);
    expect(() => connectionConfig(["--mode", "hosted"], dir)).toThrow(/hosted URL/);
    expect(() =>
      connectionConfig(["--hosted-url", "https://app.agentrail.co", "--demo"], dir),
    ).toThrow(/Conflicting/);
  });

  it("maps hosted run paths and validates workspace-scoped deep links and notification targets", () => {
    expect(hostedWindowPath("/runs/r_abc123?tab=gates", "ws_team1")).toBe(
      "/web/workspaces/ws_team1/runs/r_abc123?tab=gates",
    );
    expect(hostedWindowPath("/", "ws_team1")).toBe("/");
    expect(hostedWindowPath("/runs/r_abc123", undefined)).toBe("/runs/r_abc123");

    expect(parseDeepLink("agentrail://workspaces/ws_team1/runs/r_abc123?tab=approvals")).toEqual({
      kind: "run",
      workspaceId: "ws_team1",
      runId: "r_abc123",
      path: "/web/workspaces/ws_team1/runs/r_abc123?tab=approvals",
    });
    expect(safePath("/web/workspaces/ws_team1/runs/r_abc123?tab=gates")).toBe(
      "/web/workspaces/ws_team1/runs/r_abc123?tab=gates",
    );
    expect(safePath("/web/workspaces/../runs/r_abc123")).toBeUndefined();

    expect(connectionLine("hosted", "auth-required")).toContain("Sign in to Hosted");
    expect(connectionLine("hosted", "no-workspace")).toContain("No workspace selected");
    expect(connectionLine("hosted", "live", undefined, Date.now(), "Acme")).toBe(
      "hosted · Acme · live",
    );
  });

  it("persists hosted sessions with mode 0600 and validates expected origin", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sf-mac-sess-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "hosted-session.json");
    const session: HostedSession = {
      origin: "https://app.agentrail.co",
      deviceId: createMacDeviceId(),
      deviceSessionId: "ds_1",
      accessToken: "test-token-access-1234567890",
      refreshToken: "test-token-refresh-1234567890",
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      user: {
        id: "u_1",
        email: "owner@example.test",
        name: "Owner",
        createdAt: new Date().toISOString(),
      },
      workspaceId: "ws_1",
      workspaces: [{ id: "ws_1", name: "Acme", slug: "acme", role: "owner" }],
    };
    writeHostedSession(file, session);
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);
    expect(readHostedSession(file, "https://app.agentrail.co")).toEqual(session);
    expect(readHostedSession(file, "https://other.example.test")).toBeNull();
    clearHostedSession(file);
    expect(readHostedSession(file)).toBeNull();
  });

  it("connects end-to-end against real apps/hosted: probe, macOS login, live inbox + SSE, refresh, and logout", async () => {
    const hosted = await startHosted();
    cleanups.push(() => hosted.close());

    // 1. Probe hosted server
    const probe = await probeHostedServer(hosted.origin);
    expect(probe.ok).toBe(true);
    if (!probe.ok) throw new Error(probe.error);
    expect(probe.origin).toBe(hosted.origin);

    // 2. Register a hosted account with NO workspace first -> login succeeds, watchInbox reports no-workspace
    await hosted.webJson(
      "POST",
      "/api/hosted/auth/register",
      { email: "mac@example.test", name: "Mac Owner", password: "test-password-123" },
      201,
    );

    const loginRes = await hostedLogin({
      origin: hosted.origin,
      email: "mac@example.test",
      password: "test-password-123",
      deviceId: createMacDeviceId(),
      deviceName: "MacBook Pro",
    });
    expect(loginRes.ok).toBe(true);
    if (!loginRes.ok) throw new Error(loginRes.error);
    let session: HostedSession | null = loginRes.session;
    expect(session.workspaceId).toBeUndefined();
    expect(session.workspaces).toEqual([]);

    let expired = false;
    const transport = hostedTransport({
      getSession: () => session,
      onSessionChange: (updated) => {
        session = updated;
      },
      onSessionExpired: () => {
        expired = true;
        session = null;
      },
    });

    const states: WatchState[] = [];
    const noWsWatch = watchInbox({
      baseUrl: hosted.origin,
      transport,
      minBackoffMs: 20,
      maxBackoffMs: 50,
      onUpdate: () => {},
      onState: (s) => states.push(s),
    });
    await until(() => states.includes("no-workspace"));
    noWsWatch.stop();

    // 3. Create a workspace, add model + repo, refresh workspace list on Mac, and connect watchInbox
    const { workspace } = await hosted.webJson<{ workspace: { id: string; name: string } }>(
      "POST",
      "/api/hosted/workspaces",
      { name: "Acme" },
      201,
    );
    await hosted.webJson(
      "PUT",
      `/api/hosted/workspaces/${workspace.id}/model-keys`,
      {
        provider: "anthropic",
        authKind: "api_key",
        label: "Work",
        secret: "sk-ant-test-hosted-credential",
      },
      200,
    );
    await hosted.webJson(
      "POST",
      `/api/hosted/workspaces/${workspace.id}/repos`,
      {
        forge: "github",
        fullName: "acme/service",
        authMode: "pat",
        token: "test-token-hosted-forge",
      },
      201,
    );

    const workspaces = await hostedWorkspaces(hosted.origin, transport);
    expect(workspaces?.map((w) => w.id)).toEqual([workspace.id]);
    session = { ...session!, workspaceId: workspace.id, workspaces: workspaces! };

    // 4. Force an immediate proactive token refresh by setting expiresAt in the past, then start watchInbox
    const previousAccess = session.accessToken;
    session = { ...session, expiresAt: new Date(Date.now() - 1_000).toISOString() };

    const updates: InboxUpdate[] = [];
    const liveStates: WatchState[] = [];
    const liveWatch = watchInbox({
      baseUrl: hosted.origin,
      transport,
      coalesceMs: 10,
      minBackoffMs: 20,
      onHealth: () => {},
      onUpdate: (u) => updates.push(u),
      onState: (s) => liveStates.push(s),
    });
    cleanups.push(async () => liveWatch.stop());

    await until(() => liveStates.includes("live"));
    expect(session?.accessToken).not.toBe(previousAccess);
    expect(expired).toBe(false);

    // 4b. Hosted workspace serves Benchmarks, Config Studio, Resources, and Quick Commands (200, never 405).
    expect(await hosted.webJson("GET", "/api/v0/benchmarks")).toEqual({ suites: [] });
    expect(await hosted.webJson("GET", "/api/v0/config/tree")).toMatchObject({
      writable: false,
      entries: [],
    });
    expect(await hosted.webJson("GET", "/api/v0/quick-commands")).toEqual({ commands: [] });
    expect(await hosted.webJson("GET", "/api/v0/resources")).toMatchObject({
      totalWorktrees: 0,
      worktrees: [],
    });

    // 5. Trigger a work item in hosted -> simulated executor reaches approval gate -> Mac watcher receives it live!
    await hosted.webJson(
      "POST",
      "/api/v0/work-items",
      {
        title: "Add health check endpoint",
        workflow: "dev.issue-to-pr",
        repo: "acme/service",
      },
      202,
    );

    await until(() => updates.some((u) => u.count > 0 && u.added.length > 0), 8000);
    const withItem = updates.find((u) => u.added.length > 0)!;
    expect(withItem.count).toBeGreaterThanOrEqual(1);
    expect(withItem.added[0]?.title).toContain("Add health check endpoint");

    liveWatch.stop();

    // 6. Logout revokes the hosted device session; subsequent requests fail with 401 -> auth-required
    const revokedSession = session!;
    await hostedLogout(revokedSession);
    const afterLogoutStates: WatchState[] = [];
    session = revokedSession;
    const deadWatch = watchInbox({
      baseUrl: hosted.origin,
      transport,
      minBackoffMs: 20,
      maxBackoffMs: 50,
      onUpdate: () => {},
      onState: (s) => afterLogoutStates.push(s),
    });
    await until(() => afterLogoutStates.includes("auth-required"));
    deadWatch.stop();
    expect(expired).toBe(true);
  }, 20_000);

  it("never leaks a newly signed-in server's bearer token when an earlier server returns 401", async () => {
    const sessionA: HostedSession = {
      origin: "https://server-a.example.test",
      deviceId: "mac-1",
      deviceSessionId: "ds_a",
      accessToken: "token-a",
      refreshToken: "refresh-a",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      user: {
        id: "u_a",
        email: "alice@a.test",
        name: "Alice",
        createdAt: "2026-12-16T00:00:00.000Z",
      },
      workspaces: [],
    };
    const sessionB: HostedSession = {
      origin: "https://server-b.example.test",
      deviceId: "mac-1",
      deviceSessionId: "ds_b",
      accessToken: "token-b",
      refreshToken: "refresh-b",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      user: {
        id: "u_b",
        email: "alice@b.test",
        name: "Alice",
        createdAt: "2026-12-16T00:00:00.000Z",
      },
      workspaces: [],
    };
    let active: HostedSession | null = sessionA;
    const seen: Array<{ url: string; auth: string | null }> = [];
    const transport = hostedTransport({
      getSession: () => active,
      onSessionChange: (next) => {
        active = next;
      },
      fetch: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const auth = new Headers(init?.headers).get("authorization");
        seen.push({ url, auth });
        // Simulate the user switching to server B while server A's request is in flight.
        active = sessionB;
        return new Response("unauthorized", { status: 401 });
      },
    });
    const res = await transport(new URL("https://server-a.example.test/api/v0/inbox"), {
      method: "GET",
    });
    expect(res.status).toBe(401);
    expect(seen).toEqual([
      { url: "https://server-a.example.test/api/v0/inbox", auth: "Bearer token-a" },
    ]);
    expect(active).toEqual(sessionB);
  });

  it("establishes and revokes the browser cookie session against real apps/hosted", async () => {
    const hosted = await startHosted();
    cleanups.push(() => hosted.close());
    const email = "web-cookie@example.test";
    const password = "correct-horse-battery-staple";
    await hosted.webJson(
      "POST",
      "/api/hosted/auth/register",
      {
        email,
        password,
        name: "Cookie Tester",
      },
      201,
    );

    // Simulate Chromium's defaultSession cookie jar independently of the registration jar.
    const browserCookies = new Map<string, string>();
    const cookieFetch = async (input: URL | string, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      if (browserCookies.size > 0) {
        headers.set(
          "cookie",
          [...browserCookies.entries()].map(([k, v]) => `${k}=${v}`).join("; "),
        );
      }
      const res = await fetch(input, { ...init, headers });
      for (const sc of res.headers.getSetCookie()) {
        const [pair = ""] = sc.split(";");
        const eq = pair.indexOf("=");
        if (eq > 0) {
          const name = pair.slice(0, eq).trim();
          const val = pair.slice(eq + 1).trim();
          if (val) browserCookies.set(name, val);
          else browserCookies.delete(name);
        }
      }
      return res;
    };

    const bad = await hostedWebLogin(
      { origin: hosted.origin, email, password: "wrong-password" },
      cookieFetch,
    );
    expect(bad.ok).toBe(false);
    expect(browserCookies.size).toBe(0);

    const login = await hostedWebLogin({ origin: hosted.origin, email, password }, cookieFetch);
    expect(login).toEqual({ ok: true });
    const savedCookieHeader = [...browserCookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    expect(savedCookieHeader.length).toBeGreaterThan(0);

    const sessionBefore = (await (
      await cookieFetch(new URL("/api/hosted/session", hosted.origin))
    ).json()) as { user: { email: string } | null };
    expect(sessionBefore.user?.email).toBe(email);

    // Logout must send a JSON {} body so apps/hosted accepts it and revokes the session server-side.
    const logout = await hostedWebLogout(hosted.origin, cookieFetch);
    expect(logout).toEqual({ ok: true });
    expect(browserCookies.size).toBe(0);

    // Replaying the revoked cookie must NOT authenticate.
    const replay = (await (
      await fetch(new URL("/api/hosted/session", hosted.origin), {
        headers: { cookie: savedCookieHeader },
      })
    ).json()) as { user: unknown };
    expect(replay.user).toBeNull();
  }, 20_000);
});
