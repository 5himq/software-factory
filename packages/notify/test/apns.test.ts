import { generateKeyPairSync, verify } from "node:crypto";
import { expect, it } from "vitest";
import {
  createApnsDriver,
  createApnsLiveActivityDriver,
  createHttp2NotificationTransport,
  type NotificationTransport,
} from "../src/index.ts";

const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const options = {
  privateKey: keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  keyId: "test-key",
  teamId: "test-team",
  bundleId: "test.bundle",
};
const device = {
  token: "test-token-device",
  platform: "ios",
  environment: "sandbox",
  userId: "u",
  workspaceId: "w",
  deviceId: "d",
  deviceSessionId: "s",
  registeredAt: "",
  registrationId: "reg",
} as const;
const payload = {
  v: 1,
  workspaceId: "w",
  runId: "r_123",
  approvalId: "a",
  kind: "approval",
} as const;

it("signs and caches an ES256 provider JWT and posts the exact opaque alert to each environment", async () => {
  let time = 100_000;
  const requests: Request[] = [];
  const transport: NotificationTransport = async (url, init) => {
    requests.push(new Request(url.href, init));
    return new Response(null);
  };
  const driver = createApnsDriver({ ...options, transport, now: () => time });
  for (const environment of ["sandbox", "production", "production"] as const) {
    expect(await driver.send({ ...device, environment }, payload)).toEqual({ ok: true });
    time += 25 * 60_000;
  }
  const request = requests[0];
  if (!request) throw new Error("Missing APNs request");
  expect(request.url).toBe("https://api.sandbox.push.apple.com/3/device/test-token-device");
  expect(requests[1]?.url).toBe("https://api.push.apple.com/3/device/test-token-device");
  expect(request.method).toBe("POST");
  expect(request.headers.get("apns-topic")).toBe("test.bundle");
  expect(request.headers.get("apns-priority")).toBe("10");
  expect(request.headers.get("apns-push-type")).toBe("alert");
  expect(await request.json()).toEqual({
    aps: { alert: { title: "Factory", body: "Approval requested" }, sound: "default" },
    payload,
  });
  const auth = request.headers.get("authorization") ?? "";
  expect(auth.startsWith("bearer ")).toBe(true);
  const [header = "", claims = "", signature = ""] = auth.slice(7).split(".");
  expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
    alg: "ES256",
    kid: "test-key",
  });
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
    iss: "test-team",
    iat: 100,
  });
  expect(
    verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      { key: keys.publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true);
  expect(requests[1]?.headers.get("authorization")).toBe(auth);
  expect(requests[2]?.headers.get("authorization")).not.toBe(auth);
});

it("prunes permanent bounces and retries transient errors", async () => {
  for (const [status, reason, pruneToken, retryable] of [
    [400, "BadDeviceToken", true, false],
    [410, "Unregistered", true, false],
    [410, "ExpiredToken", true, false],
    [410, "", false, false],
    [400, "BadTopic", false, false],
    [429, "", false, true],
    [500, "", false, true],
  ] as const) {
    const driver = createApnsDriver({
      ...options,
      transport: async () => Response.json({ reason }, { status }),
    });
    expect(await driver.send(device, payload)).toMatchObject({ ok: false, pruneToken, retryable });
  }
});

it("refuses private or mixed DNS answers before opening an HTTP/2 session", async () => {
  for (const address of ["127.0.0.1", "::ffff:127.0.0.1", "169.254.169.254", "2001:db8::1"]) {
    const transport = createHttp2NotificationTransport({
      lookup: async () => [{ address: "8.8.8.8" }, { address }],
    });
    await expect(transport(new URL("https://example.test"), {})).rejects.toThrow("refused");
  }
});

it("cancels an oversized response without using a partial bounce reason", async () => {
  let cancelled = false;
  const transport = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(JSON.stringify({ reason: "BadDeviceToken" }).padEnd(4096)),
          );
          controller.enqueue(new Uint8Array(1));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 400 },
    );
  expect(await createApnsDriver({ ...options, transport }).send(device, payload)).toMatchObject({
    ok: false,
    pruneToken: false,
    retryable: false,
  });
  expect(cancelled).toBe(true);
});

it("dials the validated IP with TLS bound to the provider name", async () => {
  let peer: unknown;
  const transport = createHttp2NotificationTransport({
    lookup: async () => [{ address: "8.8.8.8" }],
    connect(origin, tls) {
      peer = [origin, tls.servername];
      throw new Error("test dial");
    },
  });
  await expect(transport(new URL("https://provider.example:444/path"), {})).rejects.toThrow(
    "test dial",
  );
  expect(peer).toEqual(["https://8.8.8.8:444", "provider.example"]);
});

it("uses the activity token and topic, reuses the JWT and reports only permanent bounces", async () => {
  const requests: Request[] = [];
  const driver = createApnsLiveActivityDriver({
    ...options,
    now: () => 123456,
    transport: async (url, init) => {
      requests.push(new Request(url.href, init));
      return Response.json(
        { reason: requests.length === 1 ? "ExpiredProviderToken" : "ExpiredToken" },
        { status: 410 },
      );
    },
  });
  const activity = { environment: device.environment, pushToken: "test-token-activity" };
  const state = { stage: "running", passed: 2 };
  expect(await driver.send(activity, { event: "update", state })).toMatchObject({
    ok: false,
    pruneToken: false,
  });
  expect(await driver.send(activity, { event: "end", state, dismissalDate: 200 })).toMatchObject({
    ok: false,
    pruneToken: true,
  });
  const request = requests[0]!;
  expect(request.url).toBe("https://api.sandbox.push.apple.com/3/device/test-token-activity");
  expect(request.headers.get("apns-topic")).toBe("test.bundle.push-type.liveactivity");
  expect(request.headers.get("apns-push-type")).toBe("liveactivity");
  expect(request.headers.get("apns-priority")).toBe("10");
  expect(request.headers.get("authorization")).toBe(requests[1]!.headers.get("authorization"));
  expect(await request.json()).toEqual({
    aps: { timestamp: 123, event: "update", "content-state": state },
  });
  expect(await requests[1]!.json()).toEqual({
    aps: { timestamp: 123, event: "end", "content-state": state, "dismissal-date": 200 },
  });
  expect(
    await driver.send(activity, { event: "update", state: { stage: "字".repeat(1500) } }),
  ).toMatchObject({ ok: false, retryable: false });
  expect(requests).toHaveLength(2);
});
