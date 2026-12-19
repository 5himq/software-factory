import { describe, expect, it } from "vitest";
import {
  buildMobileWebHandoffUrl,
  HOSTED_MOBILE_ROUTES,
  MOBILE_PUSH_ALERT_TEXT,
  MOBILE_RUN_ID_PATTERN,
  MOBILE_URL_SCHEME,
  MOBILE_WEB_HANDOFF_PREFIX,
  MOBILE_WORKSPACE_HEADER,
  type OpaqueMobilePushPayload,
  parseDiffLineComments,
  parseMobileAccountDeleteRequest,
  parseMobileDeepLink,
  parseMobileLiveActivityRegistrationRequest,
  parseMobileLoginRequest,
  parseMobilePushDeviceRegistrationRequest,
  parseMobileRefreshRequest,
  parseMobileRunLink,
  parseMobileSsoExchangeRequest,
  parseMobileSsoStartRequest,
  parseOpaqueMobilePushPayload,
} from "../src/index.ts";

const payload = {
  v: 1,
  workspaceId: "ws-1",
  runId: "r_test123",
  kind: "approval",
} satisfies OpaqueMobilePushPayload;

describe("hosted mobile contract", () => {
  it("publishes the auth, session and push registration routes and constants", () => {
    expect(HOSTED_MOBILE_ROUTES).toEqual({
      login: "/api/hosted/mobile/auth/login",
      ssoStart: "/api/hosted/mobile/auth/sso/start",
      ssoExchange: "/api/hosted/mobile/auth/sso/exchange",
      refresh: "/api/hosted/mobile/auth/refresh",
      logout: "/api/hosted/mobile/auth/logout",
      sessions: "/api/hosted/mobile/sessions",
      session: "/api/hosted/mobile/sessions/:id",
      pushDevices: "/api/hosted/mobile/push/devices",
      pushDevice: "/api/hosted/mobile/push/devices/:deviceId",
      widgetSnapshot: "/api/hosted/mobile/widget-snapshot",
      widgetToken: "/api/hosted/mobile/widget-token",
      liveActivities: "/api/hosted/mobile/live-activities",
      liveActivity: "/api/hosted/mobile/live-activities/:id",
      accountDelete: "/api/hosted/mobile/account",
    });
    expect(MOBILE_WORKSPACE_HEADER).toBe("x-factory-workspace");
    expect(MOBILE_URL_SCHEME).toBe("dev.agentrail.factory");
    expect(MOBILE_WEB_HANDOFF_PREFIX).toBe("/web");
    expect(MOBILE_RUN_ID_PATTERN.test("r_0123456789abcdef0123456789abcdef")).toBe(true);
    expect(MOBILE_RUN_ID_PATTERN.test("bad-run-id")).toBe(false);
    expect(MOBILE_PUSH_ALERT_TEXT.approval.body).toBe("Approval requested");
    expect(MOBILE_PUSH_ALERT_TEXT.blocked.body).not.toBe("Approval requested");
  });

  it("accepts decoded notifications with and without an approval ID", () => {
    for (const kind of [
      "approval",
      "stale_approval",
      "question",
      "override_request",
      "inconclusive",
      "blocked",
      "returned",
    ] as const) {
      const data = { ...payload, kind };
      expect(parseOpaqueMobilePushPayload(data)).toStrictEqual(data);
    }
    const withApproval = { ...payload, approvalId: "r_test123-review-1" };
    expect(parseOpaqueMobilePushPayload(withApproval)).toStrictEqual(withApproval);
  });

  it("requires a flat, closed object of the supported version and kind", () => {
    for (const value of [
      null,
      undefined,
      [],
      false,
      1,
      JSON.stringify(payload),
      {},
      Object.create(payload),
      { ...payload, v: "1" },
      { ...payload, v: 2 },
      { ...payload, kind: "failed" },
      { ...payload, kind: "constructor" },
      { ...payload, filename: "example.txt" },
      { ...payload, approvalId: undefined },
    ])
      expect(parseOpaqueMobilePushPayload(value)).toBeUndefined();
    for (const key of Object.keys(payload)) {
      const partial: Record<string, unknown> = { ...payload };
      delete partial[key];
      expect(parseOpaqueMobilePushPayload(partial)).toBeUndefined();
    }
  });

  it("rejects malformed and oversized identifiers in every ID field", () => {
    for (const key of ["workspaceId", "runId", "approvalId"]) {
      for (const id of ["", " ", "\n", "../r_test", "a".repeat(129), 123, null, {}]) {
        expect(parseOpaqueMobilePushPayload({ ...payload, [key]: id })).toBeUndefined();
      }
    }
    expect(parseOpaqueMobilePushPayload({ ...payload, runId: "not_a_run_id" })).toBeUndefined();
  });

  it("validates mobile auth and push registration DTOs at the edge", () => {
    expect(
      parseMobileLoginRequest({
        email: " Reviewer@Example.com ",
        password: "test-password-123",
        deviceId: "dev-iphone-1",
        deviceName: " iPhone 16 ",
        platform: "ios",
      }),
    ).toEqual({
      email: "reviewer@example.com",
      password: "test-password-123",
      deviceId: "dev-iphone-1",
      deviceName: "iPhone 16",
      platform: "ios",
    });
    expect(
      parseMobileLoginRequest({
        email: "mac@example.com",
        password: "test-password-123",
        deviceId: "dev-mac-1",
        deviceName: "MacBook Pro",
        platform: "macos",
      }),
    ).toEqual({
      email: "mac@example.com",
      password: "test-password-123",
      deviceId: "dev-mac-1",
      deviceName: "MacBook Pro",
      platform: "macos",
    });
    expect(
      parseMobileLoginRequest({
        email: "not-an-email",
        password: "test-password-123",
        deviceId: "dev-1",
        deviceName: "Phone",
        platform: "ios",
      }),
    ).toBeUndefined();
    expect(
      parseMobileLoginRequest({
        email: "a@b.com",
        password: "test-password-123",
        deviceId: "dev-1",
        deviceName: "Phone",
        platform: "ios",
        extra: true,
      }),
    ).toBeUndefined();

    expect(parseMobileRefreshRequest({ refreshToken: "test-token-1234567890" })).toEqual({
      refreshToken: "test-token-1234567890",
    });
    expect(parseMobileRefreshRequest({ refreshToken: "short" })).toBeUndefined();

    expect(
      parseMobilePushDeviceRegistrationRequest({
        deviceId: "dev-android-1",
        platform: "android",
        environment: "production",
        token: "fcm:test-token-0123456789abcdef",
      }),
    ).toEqual({
      deviceId: "dev-android-1",
      platform: "android",
      environment: "production",
      token: "fcm:test-token-0123456789abcdef",
    });
    expect(
      parseMobilePushDeviceRegistrationRequest({
        deviceId: "dev-1",
        platform: "web",
        environment: "production",
        token: "test-token-0123456789abcdef",
      }),
    ).toBeUndefined();
  });

  it("parses strict mobile run links and constructs non-looping web handoff URLs", () => {
    const origin = "https://factory.example.com";
    expect(
      parseMobileRunLink("dev.agentrail.factory://workspaces/ws-1/runs/r_abc123", origin),
    ).toEqual({
      workspaceId: "ws-1",
      runId: "r_abc123",
    });
    expect(parseMobileRunLink("dev.agentrail.factory://runs/r_abc123", origin)).toEqual({
      runId: "r_abc123",
    });
    expect(parseMobileRunLink(`${origin}/workspaces/ws-1/runs/r_abc123`, origin)).toEqual({
      workspaceId: "ws-1",
      runId: "r_abc123",
    });
    expect(parseMobileRunLink(`${origin}/runs/r_abc123`, origin)).toEqual({
      runId: "r_abc123",
    });

    for (const bad of [
      "dev.agentrail.factory:///runs/r_abc123",
      "dev.agentrail.factory://RUNS/r_abc123",
      "dev.agentrail.factory://user@runs/r_abc123",
      "dev.agentrail.factory://runs/r_abc123?foo=bar",
      "dev.agentrail.factory://runs/r_abc123#frag",
      "dev.agentrail.factory://runs/r_abc123%2Fextra",
      "dev.agentrail.factory://workspaces/../runs/r_abc123",
      "https://evil.example.com/runs/r_abc123",
      "https://factory.example.com:8443/runs/r_abc123",
      "https://factory.example.com/web/runs/r_abc123",
      "https://factory.example.com/runs/not_valid",
      "http://factory.example.com/runs/r_abc123",
    ]) {
      expect(parseMobileRunLink(bad, origin)).toBeUndefined();
    }

    expect(buildMobileWebHandoffUrl(origin, { workspaceId: "ws-1", runId: "r_abc123" })).toBe(
      "https://factory.example.com/web/workspaces/ws-1/runs/r_abc123",
    );
    expect(buildMobileWebHandoffUrl(origin, { runId: "r_abc123" })).toBe(
      "https://factory.example.com/web/runs/r_abc123",
    );
  });
});

it("requires S256 and an exact configured callback URI", () => {
  const httpsCallback = "https://factory.test/auth/callback";
  const body = {
    codeChallenge: "x".repeat(43),
    codeChallengeMethod: "S256",
    providerId: "idp",
    state: "s".repeat(16),
    deviceId: "phone",
    deviceName: "Phone",
    platform: "android",
    redirectUri: httpsCallback,
  };
  expect(parseMobileSsoStartRequest(body, httpsCallback)).toEqual(body);
  for (const wrong of [
    { redirectUri: httpsCallback + "?next=x" },
    { redirectUri: httpsCallback + "/.." },
    { codeChallengeMethod: "plain" },
    { codeChallenge: "x".repeat(42) },
    { codeChallenge: "x".repeat(44) },
    { state: "too-short" },
  ])
    expect(parseMobileSsoStartRequest({ ...body, ...wrong }, httpsCallback)).toBeUndefined();
  const input = {
    code: "opaque",
    codeVerifier: "~".repeat(128),
    state: body.state,
    deviceId: "phone",
  };
  expect(parseMobileSsoExchangeRequest(input)).toEqual(input);
  expect(
    parseMobileSsoExchangeRequest({ ...input, codeVerifier: "x".repeat(129) }),
  ).toBeUndefined();
});

it("accepts only closed live activity registrations", () => {
  const request = {
    activityId: "activity-1",
    runId: payload.runId,
    workspaceId: payload.workspaceId,
    pushToken: "test-token-1234567890",
    environment: "production",
  };
  expect(parseMobileLiveActivityRegistrationRequest(request)).toEqual(request);
  for (const redacted of [true, false]) {
    const body = { ...request, redacted };
    expect(parseMobileLiveActivityRegistrationRequest(body)).toEqual(body);
  }
  for (const change of [
    { activityId: "../x" },
    { workspaceId: "" },
    { runId: "bad" },
    { environment: "test" },
    { pushToken: "short" },
    { pushToken: "test-token-1234567890 " },
    { redacted: undefined },
    { redacted: 1 },
    { extra: true },
  ])
    expect(parseMobileLiveActivityRegistrationRequest({ ...request, ...change })).toBeUndefined();
});

it("normalizes the confirmation email and preserves the password exactly", () => {
  const body = { confirmEmail: " Owner@Example.com " };
  const expected = { confirmEmail: "owner@example.com" };
  expect(parseMobileAccountDeleteRequest(body)).toEqual(expected);
  const extra = { password: " test-password ", reason: "Closing account" };
  expect(parseMobileAccountDeleteRequest({ ...body, ...extra })).toEqual({ ...expected, ...extra });
  for (const change of [
    { confirmEmail: "bad" },
    { password: " " },
    { password: undefined },
    { reason: null },
    { reason: "x".repeat(4001) },
    { force: true },
  ])
    expect(parseMobileAccountDeleteRequest({ ...body, ...change })).toBeUndefined();
});

it("limits non-run destinations to exact custom scheme paths and run links to trusted origins", () => {
  const origin = "https://factory.test";
  const prefix = `${MOBILE_URL_SCHEME}://`;
  for (const [path, target] of [
    ["inbox", { kind: "inbox" }],
    ["sessions", { kind: "sessions" }],
    ["sessions/pty-1", { kind: "session", sessionId: "pty-1" }],
    ["new-task", { kind: "new_task" }],
  ] as const) {
    expect(parseMobileDeepLink(prefix + path, origin)).toEqual(target);
    expect(parseMobileRunLink(prefix + path, origin)).toBeUndefined();
    expect(parseMobileDeepLink(`${origin}/${path}`, origin)).toBeUndefined();
  }
  for (const base of [prefix, `${origin}/`]) {
    expect(parseMobileDeepLink(`${base}runs/r_1`, origin)).toEqual({ kind: "run", runId: "r_1" });
    expect(parseMobileDeepLink(`${base}workspaces/ws/runs/r_1`, origin)).toEqual({
      kind: "run",
      workspaceId: "ws",
      runId: "r_1",
    });
  }
  for (const path of [
    "sessions/",
    "sessions/..",
    "sessions/%2f",
    "sessions/a/b",
    "sessions/a?x",
    "inbox#x",
    "/new-task",
    "runs/r_1?x",
  ])
    expect(parseMobileDeepLink(prefix + path, origin)).toBeUndefined();
  expect(parseMobileDeepLink("https://other.test/runs/r_1", origin)).toBeUndefined();
  expect(parseMobileDeepLink("http://localhost/runs/r_1", "http://localhost")).toBeUndefined();
});

it("validates diff anchors, hashes and limits without accepting partial comment lists", () => {
  const comment = { path: "src/index.ts", side: "new", line: 1, body: "Check this" };
  const range = {
    ...comment,
    side: "old",
    endLine: 2,
    artifactHash: `sha256:${"a".repeat(64)}`,
    body: "a".repeat(4000),
  };
  expect(parseDiffLineComments([comment, range])).toEqual([comment, range]);
  expect(parseDiffLineComments([])).toEqual([]);
  expect(parseDiffLineComments(Array(100).fill(comment))).toHaveLength(100);
  for (const value of [
    null,
    comment,
    Array(101).fill(comment),
    Array(1),
    [Object.create(comment)],
    [
      Object.defineProperty({ ...comment }, "body", {
        get() {
          throw new Error("unexpected read");
        },
      }),
    ],
  ])
    expect(parseDiffLineComments(value)).toBeUndefined();
  for (const path of ["", "..", "../a", "a/../b", "/x", "C:/x", "a\\b", "a\0b", "./a", "a//b"])
    expect(parseDiffLineComments([{ ...comment, path }])).toBeUndefined();
  for (const change of [
    { side: "left" },
    { line: 0 },
    { line: 1.5 },
    { line: 2, endLine: 1 },
    { endLine: undefined },
    { endLine: 1.2 },
    { artifactHash: "bad" },
    { body: " " },
    { body: "a".repeat(4001) },
    { extra: true },
  ])
    expect(parseDiffLineComments([comment, { ...comment, ...change }])).toBeUndefined();
});
