import {
  API_ROUTES,
  MOBILE_WORKSPACE_HEADER,
  type MobileAuthResponse,
  type MobileAuthTokens,
  HOSTED_MOBILE_ROUTES as routes,
} from "@agentrail/contracts";
import { expect, it, vi } from "vitest";
import { type ClientOptions, HostedMobileClient } from "../src/index.ts";

const baseUrl = "https://factory.test";
const auth: MobileAuthResponse = {
  accessToken: "test-token-access",
  refreshToken: "test-token-refresh",
  expiresAt: "2099-01-01T00:00:00Z",
  deviceSessionId: "ds_test",
  user: {
    id: "u_test",
    email: "test@example.test",
    name: "Test",
    createdAt: "2026-12-04T00:00:00Z",
  },
  workspaces: [],
  activeWorkspace: null,
};
const rotated = { ...auth, accessToken: "test-token-rotated", refreshToken: "test-token-next" };
const login = {
  email: auth.user.email,
  password: "test-password",
  deviceId: "device_test",
  deviceName: "Test phone",
  platform: "ios",
} as const;

function fixture(fetch: NonNullable<ClientOptions["fetch"]>, initial?: MobileAuthTokens) {
  let tokens = initial;
  const setTokens = vi.fn((value: MobileAuthTokens) => {
    tokens = value;
  });
  const clearTokens = vi.fn(() => {
    tokens = undefined;
  });
  const onSessionRevoked = vi.fn();
  const getTokens = () => tokens;
  const client = new HostedMobileClient({
    baseUrl,
    fetch,
    setTokens,
    clearTokens,
    onSessionRevoked,
    getTokens,
  });
  return { client, setTokens, clearTokens, onSessionRevoked, getTokens };
}

it("logs in without ambient credentials and persists the token pair", async () => {
  const { client, setTokens } = fixture(async (url, init) => {
    expect(url).toBe(baseUrl + routes.login);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("omit");
    expect(new Headers(init.headers).get("origin")).toBeNull();
    expect(JSON.parse(String(init.body))).toEqual(login);
    return Response.json(auth);
  });
  expect(await client.login(login)).toEqual({ ok: true, value: auth });
  expect(setTokens).toHaveBeenCalledTimes(1);
  expect(setTokens).toHaveBeenCalledWith(
    expect.objectContaining({
      accessToken: auth.accessToken,
      refreshToken: auth.refreshToken,
    }),
  );
});

it("shares refresh across workspace requests and preserves each action's idempotency key", async () => {
  const refreshing = Promise.withResolvers<void>();
  const bothUnauthorized = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: { workspace: string | null; key: string | null; token: string | null }[] = [];
  let refreshes = 0;
  const { client, setTokens } = fixture(async (url, init) => {
    const headers = new Headers(init.headers);
    if (url === baseUrl + routes.refresh) {
      refreshes++;
      expect(headers.get("authorization")).toBeNull();
      expect(JSON.parse(String(init.body))).toEqual({ refreshToken: auth.refreshToken });
      refreshing.resolve();
      await release.promise;
      return Response.json(rotated);
    }
    expect(url).toBe(baseUrl + API_ROUTES.runActions.replace(":id", "r_demo"));
    expect(headers.get("origin")).toBeNull();
    expect(init.credentials).toBe("omit");
    const token = headers.get("authorization");
    calls.push({
      workspace: headers.get(MOBILE_WORKSPACE_HEADER),
      key: headers.get("idempotency-key"),
      token,
    });
    if (calls.length === 2) bothUnauthorized.resolve();
    return token === `Bearer ${rotated.accessToken}`
      ? Response.json({ ok: true })
      : new Response(null, { status: 401 });
  }, auth);
  const first = client
    .forWorkspace("ws_one")
    .actOnRun("r_demo", { kind: "retry" }, { idempotencyKey: "test-key" });
  const second = client.forWorkspace("ws_two").actOnRun("r_demo", { kind: "retry" }, {});
  await bothUnauthorized.promise;
  await refreshing.promise;
  const proactive = client.refresh();
  release.resolve();

  expect((await Promise.all([first, second, proactive])).every((result) => result.ok)).toBe(true);
  expect(refreshes).toBe(1);
  expect(setTokens).toHaveBeenCalledTimes(1);
  for (const [workspace, key] of [
    ["ws_one", "test-key"],
    ["ws_two", expect.stringMatching(/^[a-f0-9-]{36}$/)],
  ] as const) {
    expect(calls.filter((call) => call.workspace === workspace)).toEqual([
      { workspace, key, token: `Bearer ${auth.accessToken}` },
      { workspace, key, token: `Bearer ${rotated.accessToken}` },
    ]);
  }
});

it.each([401, 403])(
  "clears revoked tokens and notifies once on refresh HTTP %i",
  async (status) => {
    const { client, clearTokens, onSessionRevoked, getTokens } = fixture(
      async () => new Response(null, { status }),
      auth,
    );
    const result = client.refresh();
    expect(client.refresh()).toBe(result);
    expect(await result).toMatchObject({ ok: false, error: { status } });
    expect(clearTokens).toHaveBeenCalledTimes(1);
    expect(onSessionRevoked).toHaveBeenCalledTimes(1);
    expect(getTokens()).toBeUndefined();
  },
);

it("refreshes an expired access token before revoking on logout, then clears local tokens", async () => {
  const calls: [string, string | null][] = [];
  const { client, clearTokens, getTokens } = fixture(
    async (url, init) => {
      const headers = new Headers(init.headers);
      calls.push([url.slice(baseUrl.length), headers.get("authorization")]);
      if (url.endsWith(routes.refresh)) return Response.json(rotated);
      expect(url).toBe(baseUrl + routes.logout);
      return new Response(null, { status: 204 });
    },
    { ...auth, expiresAt: "2020-01-01T00:00:00Z" },
  );
  expect(await client.logout()).toEqual({ ok: true, value: { ok: true } });
  expect(calls).toEqual([
    [routes.refresh, null],
    [routes.logout, `Bearer ${rotated.accessToken}`],
  ]);
  expect(clearTokens).toHaveBeenCalledTimes(1);
  expect(getTokens()).toBeUndefined();
});

it.each([401, 500])("clears tokens on logout HTTP %i even if revocation fails", async (status) => {
  const { client, clearTokens, getTokens } = fixture(async (url, init) => {
    expect(init.method).toBe("POST");
    if (url.endsWith(routes.refresh)) return new Response(null, { status: 401 });
    expect(url).toBe(baseUrl + routes.logout);
    return new Response(null, { status });
  }, auth);
  expect(await client.logout()).toMatchObject({ ok: false, error: { status } });
  expect(clearTokens).toHaveBeenCalledTimes(1);
  expect(getTokens()).toBeUndefined();
});

it("uses the hosted session, workspace and push routes", async () => {
  const requests: unknown[] = [];
  const { client } = fixture(async (url, init) => {
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${auth.accessToken}`);
    requests.push([
      url.slice(baseUrl.length),
      init.method,
      headers.get(MOBILE_WORKSPACE_HEADER),
      init.body,
    ]);
    if (url.endsWith(routes.sessions)) return Response.json({ sessions: [] });
    if (url.endsWith("/workspaces"))
      return Response.json({ workspaces: [], activeWorkspaceId: null });
    if (url.endsWith(routes.pushDevices)) return Response.json({ deviceId: login.deviceId });
    return Response.json({ ok: true });
  }, auth);
  const registration = {
    deviceId: login.deviceId,
    platform: "ios",
    environment: "sandbox",
    token: "test-token-push",
  } as const;
  expect(await client.listSessions()).toEqual({ ok: true, value: { sessions: [] } });
  expect((await client.revokeSession("ds/test")).ok).toBe(true);
  expect(await client.listWorkspaces()).toEqual({
    ok: true,
    value: { workspaces: [], activeWorkspaceId: null },
  });
  expect(await client.registerPushDevice("ws_one", registration)).toEqual({
    ok: true,
    value: { deviceId: login.deviceId },
  });
  expect((await client.unregisterPushDevice("ws_one", "device/test")).ok).toBe(true);
  expect(requests).toEqual([
    [routes.sessions, "GET", null, undefined],
    [routes.session.replace(":id", "ds%2Ftest"), "DELETE", null, undefined],
    ["/api/hosted/workspaces", "GET", null, undefined],
    [routes.pushDevices, "POST", "ws_one", JSON.stringify(registration)],
    [routes.pushDevice.replace(":deviceId", "device%2Ftest"), "DELETE", "ws_one", undefined],
  ]);
});

it("reuses rotated tokens when another workspace's stale 401 arrives after refresh", async () => {
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let refreshes = 0;
  const { client } = fixture(async (url, init) => {
    if (url.endsWith(routes.refresh)) {
      refreshes++;
      return Response.json(rotated);
    }
    const headers = new Headers(init.headers);
    if (headers.get("authorization") === `Bearer ${rotated.accessToken}`) {
      return Response.json([]);
    }
    if (headers.get(MOBILE_WORKSPACE_HEADER) === "ws_slow") {
      held.resolve();
      await release.promise;
    }
    return new Response(null, { status: 401 });
  }, auth);
  const slow = client.forWorkspace("ws_slow").listRuns();
  await held.promise;
  expect((await client.forWorkspace("ws_fast").listRuns()).ok).toBe(true);
  release.resolve();
  expect((await slow).ok).toBe(true);
  expect(refreshes).toBe(1);
});

it("exchanges an SSO code without cookies and persists both tokens together", async () => {
  const input = {
    code: "test-code",
    state: "test-state-123456",
    codeVerifier: "x".repeat(43),
    deviceId: "phone",
  };
  const { client, setTokens } = fixture(async (url, init) => {
    expect(url).toBe(baseUrl + routes.ssoExchange);
    expect(init.credentials).toBe("omit");
    expect(JSON.parse(String(init.body))).toEqual(input);
    return Response.json(auth);
  });
  expect(await client.exchangeSsoCode(input)).toEqual({ ok: true, value: auth });
  expect(setTokens).toHaveBeenCalledTimes(1);
  expect(setTokens).toHaveBeenCalledWith(
    expect.objectContaining({ accessToken: auth.accessToken, refreshToken: auth.refreshToken }),
  );
});

it("never falls back to app credentials when a widget token is supplied", async () => {
  const getTokens = vi.fn(() => auth);
  const calls: string[] = [];
  const client = new HostedMobileClient({
    baseUrl,
    getTokens,
    fetch: async (url, init) => {
      calls.push(url);
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-token-widget");
      expect(new Headers(init.headers).get(MOBILE_WORKSPACE_HEADER)).toBe("ws");
      return new Response(null, { status: 401 });
    },
  });
  expect(
    await client.getWidgetSnapshot("ws", { widgetToken: "test-token-widget", redacted: true }),
  ).toMatchObject({ ok: false, error: { status: 401 } });
  expect(calls).toEqual([baseUrl + routes.widgetSnapshot + "?redacted=1"]);
  expect(getTokens).toHaveBeenCalledTimes(0);
});

it("uses the scoped mobile endpoints, validates snapshots and clears tokens only on deletion", async () => {
  const calls: unknown[] = [];
  const snapshot = {
    v: 1,
    workspaceId: "ws",
    sourceLabel: "Test",
    updatedAt: "2026-01-01T00:00:00Z",
    privacyRedacted: false,
    counts: { needsApproval: 0, runningSessions: 0, blocked: 0 },
    approvals: [],
    sessions: [],
  };
  let wrong = true;
  const { client, clearTokens } = fixture(async (url, init) => {
    const path = url.slice(baseUrl.length);
    const headers = new Headers(init.headers);
    expect(init.credentials).toBe("omit");
    expect(headers.get("authorization")).toBe("Bearer " + auth.accessToken);
    calls.push([
      path,
      init.method,
      headers.get(MOBILE_WORKSPACE_HEADER),
      init.body ? JSON.parse(String(init.body)) : null,
    ]);
    if (path === routes.widgetToken)
      return Response.json({ token: "test-token-widget", expiresAt: auth.expiresAt });
    if (path.startsWith(routes.widgetSnapshot)) return Response.json(snapshot);
    if (path === routes.liveActivities) return Response.json({ activityId: "a" });
    if (path === routes.accountDelete && wrong) return new Response(null, { status: 401 });
    return new Response(null, { status: 204 });
  }, auth);
  const activity = {
    activityId: "a",
    workspaceId: "ws",
    runId: "r_demo",
    pushToken: "test-token-activity",
    environment: "sandbox" as const,
  };
  expect(await client.requestWidgetToken("ws")).toMatchObject({
    ok: true,
    value: { token: "test-token-widget" },
  });
  expect(await client.getWidgetSnapshot("ws")).toEqual({ ok: true, value: snapshot });
  expect((await client.getWidgetSnapshot("ws", { redacted: true })).ok).toBe(false);
  expect((await client.registerLiveActivity(activity)).ok).toBe(true);
  expect((await client.unregisterLiveActivity("a")).ok).toBe(true);
  const input = { confirmEmail: auth.user.email, password: "test-password" };
  expect((await client.deleteAccount(input)).ok).toBe(false);
  expect(clearTokens).toHaveBeenCalledTimes(0);
  wrong = false;
  expect((await client.deleteAccount(input)).ok).toBe(true);
  expect(clearTokens).toHaveBeenCalledTimes(1);
  expect(calls).toEqual([
    [routes.widgetToken, "POST", "ws", null],
    [routes.widgetSnapshot, "GET", "ws", null],
    [routes.widgetSnapshot + "?redacted=1", "GET", "ws", null],
    [routes.liveActivities, "POST", "ws", activity],
    [routes.liveActivities + "/a", "DELETE", null, null],
    [routes.accountDelete, "DELETE", null, input],
    [routes.accountDelete, "DELETE", null, input],
  ]);
});
