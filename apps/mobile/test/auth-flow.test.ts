import {
  MOBILE_URL_SCHEME,
  MOBILE_WORKSPACE_HEADER,
  HOSTED_MOBILE_ROUTES as routes,
} from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { createMobileAuthController, normalizeServerOrigin } from "../src/auth/controller.ts";
import { createMemorySessionStorage } from "../src/model/session-store.ts";

const serverOrigin = "https://factory.example";
const timestamp = "2026-12-04T12:30:00Z";
const workspaces = [
  { id: "one", name: "One", slug: "one", role: "reviewer" },
  { id: "two", name: "Two", slug: "two", role: "owner" },
] as const;
const user = { id: "user", email: "person@example.com", name: "Person", createdAt: timestamp };
const tokens = {
  deviceSessionId: "current",
  accessToken: "test-token-access",
  refreshToken: "test-token-refresh",
  expiresAt: timestamp,
};
const rotated = {
  ...tokens,
  accessToken: "test-token-next-access",
  refreshToken: "test-token-next-refresh",
};
const login = {
  serverOrigin,
  email: user.email,
  password: "test-password",
  deviceName: "Test phone",
  platform: "ios",
} as const;

function setup(ssoStartStatus = 200) {
  const storage = createMemorySessionStorage();
  const requests: { path: string; init: RequestInit }[] = [];
  const revoked = new Set<string>();
  let logoutFails = false;
  let expired = false;
  let deleteAccountStatus = 204;
  let nextId = 0;
  let signedOut = 0;
  const options: Parameters<typeof createMobileAuthController>[0] = {
    storage,
    generateDeviceId: () => `test-device-${++nextId}`,
    onSignedOut: () => {
      signedOut++;
    },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      requests.push({ path, init });
      if (path === "/api/hosted/session") {
        return Response.json({
          ssoProviders: [{ id: "workspace-sso", label: "Workspace SSO", kind: "oidc" }],
        });
      }
      if (path === "/api/hosted/mobile/auth/sso/start") {
        if (ssoStartStatus !== 200) return new Response(null, { status: ssoStartStatus });
        return Response.json({
          authorizeUrl: "https://idp.example/authorize",
          transactionId: "test-sso-transaction",
          expiresAt: timestamp,
        });
      }
      if (
        path === routes.login ||
        path === routes.refresh ||
        path === "/api/hosted/mobile/auth/sso/exchange"
      ) {
        if (expired) return Response.json({ error: "Expired" }, { status: 401 });
        return Response.json({
          ...(path === routes.refresh ? rotated : tokens),
          user,
          workspaces,
          activeWorkspace: workspaces[0],
        });
      }
      if (path === routes.logout) {
        if (logoutFails) throw new Error("Offline");
        return Response.json({ ok: true });
      }
      if (path === routes.sessions) {
        if (expired) return Response.json({ error: "Expired" }, { status: 401 });
        return Response.json({
          sessions: ["current", "remote"]
            .filter((id) => !revoked.has(id))
            .map((id) => ({
              deviceSessionId: id,
              deviceId: `test-device-${id}`,
              deviceName: id,
              platform: "ios",
              createdAt: timestamp,
              lastUsedAt: timestamp,
            })),
        });
      }
      if (path === routes.accountDelete && init.method === "DELETE") {
        if (deleteAccountStatus === 204) return new Response(null, { status: 204 });
        if (deleteAccountStatus === 409) {
          return Response.json(
            {
              error: "Transfer or delete sole-owned workspaces first.",
              code: "sole_owner",
            },
            { status: 409 },
          );
        }
        return new Response(null, { status: deleteAccountStatus });
      }
      if (init.method === "DELETE") {
        revoked.add(path.slice(path.lastIndexOf("/") + 1));
        return Response.json({ ok: true });
      }
      return Response.json([]);
    },
  };
  return {
    storage,
    requests,
    controller: createMobileAuthController(options),
    restart: () => createMobileAuthController(options),
    offlineLogout: () => {
      logoutFails = true;
    },
    expire: () => {
      expired = true;
    },
    setDeleteAccountStatus: (status: number) => {
      deleteAccountStatus = status;
    },
    signOutCount: () => signedOut,
  };
}

describe("mobile auth", () => {
  it("exchanges a validated SSO callback and saves the device session for refresh", async () => {
    const { storage, requests, controller, restart } = setup();
    await controller.hydrate();
    expect(await controller.listSsoProviders(serverOrigin)).toEqual({
      ok: true,
      value: [{ id: "workspace-sso", label: "Workspace SSO" }],
    });
    const redirectUri = `${MOBILE_URL_SCHEME}://auth/callback`;
    const result = await controller.signInWithSso({
      serverOrigin,
      providerId: "workspace-sso",
      deviceName: login.deviceName,
      platform: login.platform,
      openAuthSession: async (authorizeUrl, redirect) => {
        expect(authorizeUrl).toBe("https://idp.example/authorize");
        expect(redirect).toBe(redirectUri);
        const start = JSON.parse(String(requests.at(-1)?.init.body));
        return `${redirect}?code=test-sso-code&state=${start.state}`;
      },
    });
    expect(result).toMatchObject({ ok: true });
    expect(controller.getSnapshot()).toMatchObject({
      status: "signed_in",
      deviceId: "test-device-1",
      activeWorkspace: workspaces[0],
    });
    expect(await storage.load()).toEqual({
      serverOrigin,
      deviceId: "test-device-1",
      activeWorkspaceId: "one",
      tokens,
    });
    const start = JSON.parse(String(requests[1]?.init.body));
    const exchange = JSON.parse(String(requests[2]?.init.body));
    expect(requests.map(({ path }) => path)).toEqual([
      "/api/hosted/session",
      "/api/hosted/mobile/auth/sso/start",
      "/api/hosted/mobile/auth/sso/exchange",
    ]);
    expect(start).toEqual({
      providerId: "workspace-sso",
      codeChallenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      codeChallengeMethod: "S256",
      state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      redirectUri,
      deviceId: "test-device-1",
      deviceName: login.deviceName,
      platform: login.platform,
    });
    expect(exchange).toEqual({
      code: "test-sso-code",
      codeVerifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      state: start.state,
      deviceId: start.deviceId,
    });
    const restored = restart();
    await restored.hydrate();
    expect(restored.getSnapshot()).toMatchObject({ status: "signed_in" });
    expect((await storage.load())?.tokens).toEqual(rotated);
  });

  it("leaves the user signed out and skips exchange on a mismatched SSO callback", async () => {
    const { storage, requests, controller } = setup();
    await controller.hydrate();
    expect(
      await controller.signInWithSso({
        serverOrigin,
        providerId: "workspace-sso",
        deviceName: login.deviceName,
        platform: login.platform,
        openAuthSession: async (_url, redirect) => `${redirect}?code=test-sso-code&state=wrong`,
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid_sso_callback" } });
    expect(requests.map(({ path }) => path)).toEqual(["/api/hosted/mobile/auth/sso/start"]);
    expect(controller.getSnapshot()).toMatchObject({ status: "signed_out" });
    expect(await storage.load()).toBeNull();
  });

  it.each([404, 501])(
    "handles an unavailable SSO start (%s) without opening the browser",
    async (status) => {
      const { storage, requests, controller } = setup(status);
      await controller.hydrate();
      expect(
        await controller.signInWithSso({
          serverOrigin,
          providerId: "workspace-sso",
          deviceName: login.deviceName,
          platform: login.platform,
          openAuthSession: async () => {
            throw new Error("Unexpected browser session");
          },
        }),
      ).toMatchObject({ ok: false, error: { code: "sso_unavailable" } });
      expect(requests.map(({ path }) => path)).toEqual(["/api/hosted/mobile/auth/sso/start"]);
      expect(controller.getSnapshot()).toMatchObject({ status: "signed_out" });
      expect(await storage.load()).toBeNull();
    },
  );
  it("accepts only HTTPS origins or explicitly enabled HTTP loopback", () => {
    expect(normalizeServerOrigin(" https://factory.example/ ")).toBe(serverOrigin);
    expect(normalizeServerOrigin("http://127.0.0.1:7347", true)).toBe("http://127.0.0.1:7347");
    for (const url of [
      "http://127.0.0.1:7347",
      "http://factory.example",
      "https://a@factory.example",
      "https://factory.example/path",
      "https://factory.example/?",
      "https://factory.example/../",
      "https://factory.example/#",
    ])
      expect(normalizeServerOrigin(url)).toBeUndefined();
    expect(normalizeServerOrigin("http://127.1", true)).toBeUndefined();
  });

  it("signs in and reuses the installation ID after sign-out", async () => {
    const { controller, storage, requests } = setup();
    await controller.hydrate();
    expect((await controller.signIn(login)).ok).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({
      status: "signed_in",
      user,
      activeWorkspace: workspaces[0],
    });
    expect(await storage.load()).toEqual({
      serverOrigin,
      tokens,
      activeWorkspaceId: "one",
      deviceId: "test-device-1",
    });
    await controller.signOut();
    await controller.signIn(login);
    const logins = requests.filter(({ path }) => path === routes.login);
    expect(logins.map(({ init }) => JSON.parse(String(init.body)).deviceId)).toEqual([
      "test-device-1",
      "test-device-1",
    ]);
  });

  it("hydrates saved sessions, rotates the tokens and restores a member workspace", async () => {
    const { controller, restart, storage, requests } = setup();
    await controller.hydrate();
    await controller.signIn(login);
    expect((await controller.selectWorkspace("two")).ok).toBe(true);
    expect((await controller.selectWorkspace("unknown")).ok).toBe(false);
    const restored = restart();
    await restored.hydrate();
    const state = restored.getSnapshot();
    expect(state).toMatchObject({ status: "signed_in", activeWorkspace: workspaces[1] });
    expect(await storage.load()).toMatchObject({ tokens: rotated, activeWorkspaceId: "two" });
    if (state.status !== "signed_in") throw new Error("Expected a signed-in state");
    await state.workspaceClient?.listInbox();
    const headers = new Headers(requests.at(-1)?.init.headers);
    expect(headers.get(MOBILE_WORKSPACE_HEADER)).toBe("two");
    expect(headers.get("authorization")).toBe(`Bearer ${rotated.accessToken}`);
  });

  it("clears an invalid saved origin before sending any token", async () => {
    const { controller, storage, requests } = setup();
    await storage.save({
      serverOrigin: "http://factory.example",
      tokens,
      activeWorkspaceId: null,
      deviceId: "test-device",
    });
    await controller.hydrate();
    expect(controller.getSnapshot().status).toBe("signed_out");
    expect(await storage.load()).toBeNull();
    expect(requests).toEqual([]);
  });

  it("clears locally and invokes the sign-out hook when server logout fails", async () => {
    const { controller, storage, offlineLogout, signOutCount } = setup();
    await controller.hydrate();
    await controller.signIn(login);
    offlineLogout();
    expect((await controller.signOut()).ok).toBe(false);
    expect(await storage.load()).toBeNull();
    expect(controller.getSnapshot().status).toBe("signed_out");
    expect(signOutCount()).toBe(1);
  });

  it("removes a remotely revoked session and signs out after self-revocation", async () => {
    const { controller, storage } = setup();
    await controller.hydrate();
    await controller.signIn(login);
    await controller.listSessions();
    expect(controller.getSnapshot()).toMatchObject({
      sessions: [{ deviceSessionId: "current" }, { deviceSessionId: "remote" }],
    });
    expect((await controller.revokeSession("remote")).ok).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ sessions: [{ deviceSessionId: "current" }] });
    expect((await controller.revokeSession("current")).ok).toBe(true);
    expect(await storage.load()).toBeNull();
    expect(controller.getSnapshot().status).toBe("signed_out");
  });

  it("shows a session expired message when the SDK reports revocation", async () => {
    const { controller, storage, expire } = setup();
    await controller.hydrate();
    await controller.signIn(login);
    expire();
    expect((await controller.listSessions()).ok).toBe(false);
    expect(await storage.load()).toBeNull();
    expect(controller.getSnapshot()).toEqual({
      status: "signed_out",
      message: "Session expired — please sign in again",
    });
  });

  it("permanently deletes an account on 204 and clears local credentials", async () => {
    const { controller, storage, requests, signOutCount } = setup();
    await controller.hydrate();
    await controller.signIn(login);
    const result = await controller.deleteAccount({
      confirmEmail: user.email,
      password: login.password,
    });
    expect(result).toEqual({ ok: true, value: { ok: true } });
    expect(await storage.load()).toBeNull();
    expect(signOutCount()).toBe(1);
    expect(controller.getSnapshot()).toEqual({
      status: "signed_out",
      message: "Your account has been permanently deleted.",
    });
    const del = requests.find(({ path }) => path === routes.accountDelete);
    expect(del?.init.method).toBe("DELETE");
    expect(new Headers(del?.init.headers).get("authorization")).toBe(
      `Bearer ${tokens.accessToken}`,
    );
  });

  it("keeps the session signed in and surfaces sole-owner 409 or unavailable 404 on account deletion", async () => {
    const { controller, storage, setDeleteAccountStatus } = setup();
    await controller.hydrate();
    await controller.signIn(login);

    setDeleteAccountStatus(409);
    const conflict = await controller.deleteAccount({ confirmEmail: user.email });
    expect(conflict).toMatchObject({ ok: false, error: { status: 409, code: "sole_owner" } });
    expect(controller.getSnapshot().status).toBe("signed_in");
    expect(await storage.load()).not.toBeNull();

    setDeleteAccountStatus(404);
    const missing = await controller.deleteAccount({ confirmEmail: user.email });
    expect(missing).toMatchObject({
      ok: false,
      error: { status: 404, code: "account_deletion_unavailable" },
    });
    expect(controller.getSnapshot().status).toBe("signed_in");
  });
});
