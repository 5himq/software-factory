import { createPrivateKey, sign } from "node:crypto";
import { lookup } from "node:dns/promises";
import { connect, type SecureClientSessionOptions } from "node:http2";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import {
  MOBILE_PUSH_ALERT_TEXT,
  type MobilePushEnvironment,
  parseOpaqueMobilePushPayload,
} from "@agentrail/contracts";
import { allowedOutboundUrl } from "@agentrail/net/outbound";
import type { NotificationTransport } from "./contract.ts";
import { postWithBody, record, successful } from "./http.ts";
import type { LiveActivityDriver, MobilePushDriver, MobilePushResult } from "./mobile-push.ts";

type Resolver = (name: string) => Promise<readonly { address: string }[]>;

/** Pin the dial target, retaining the provider hostname for TLS and :authority. */
export function createHttp2NotificationTransport(
  options: {
    lookup?: Resolver;
    connect?: (origin: string, tls: SecureClientSessionOptions) => ReturnType<typeof connect>;
    idleTimeoutMs?: number;
  } = {},
): NotificationTransport {
  const resolve = options.lookup ?? ((name) => lookup(name, { all: true }));
  const dial = options.connect ?? connect;
  const idleTimeoutMs = options.idleTimeoutMs ?? 30_000;
  type PoolEntry = {
    session: ReturnType<typeof connect>;
    active: number;
    timer?: ReturnType<typeof setTimeout> | undefined;
  };
  const pool = new Map<string, PoolEntry>();

  function getSession(peerOrigin: string, servername: string): PoolEntry {
    const key = `${peerOrigin}|${servername}`;
    const existing = pool.get(key);
    if (existing && !existing.session.closed && !existing.session.destroyed) {
      if (existing.timer) {
        clearTimeout(existing.timer);
        existing.timer = undefined;
      }
      return existing;
    }
    const session = dial(peerOrigin, { servername });
    const entry: PoolEntry = { session, active: 0 };
    const drop = () => {
      if (entry.timer) clearTimeout(entry.timer);
      if (pool.get(key) === entry) pool.delete(key);
    };
    session.once("close", drop);
    session.once("goaway", drop);
    session.on("error", drop);
    pool.set(key, entry);
    return entry;
  }

  function releaseSession(key: string, entry: PoolEntry) {
    entry.active = Math.max(0, entry.active - 1);
    if (entry.active > 0 || entry.session.closed || entry.session.destroyed) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (pool.get(key) === entry) pool.delete(key);
      if (!entry.session.closed && !entry.session.destroyed) entry.session.close();
    }, idleTimeoutMs);
    entry.timer.unref?.();
  }

  return async (input, init) => {
    const url = new URL(input);
    if (!allowedOutboundUrl(url)) throw new Error("Outbound destination refused");
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const signal = init.signal ?? AbortSignal.timeout(10_000);
    signal.throwIfAborted();
    const answers = isIP(hostname) ? [{ address: hostname }] : await resolve(hostname);
    signal.throwIfAborted();
    const address = answers[0]?.address;
    if (
      !address ||
      answers.some(
        ({ address }) =>
          !isIP(address) ||
          address.includes("%") ||
          !allowedOutboundUrl(new URL(`https://${isIP(address) === 6 ? `[${address}]` : address}`)),
      )
    )
      throw new Error("Outbound destination refused");
    const peer = new URL(url.origin);
    peer.hostname = isIP(address) === 6 ? `[${address}]` : address;
    const servername = isIP(hostname) ? "" : hostname;
    const key = `${peer.origin}|${servername}`;
    const outgoing = new Request(url.href, { ...init, duplex: "half" } as RequestInit);
    return new Promise<Response>((accept, reject) => {
      const entry = getSession(peer.origin, servername);
      const { session } = entry;
      entry.active++;
      let settled = false;
      let released = false;
      const done = () => {
        if (released) return;
        released = true;
        signal.removeEventListener("abort", abort);
        session.removeListener("error", onSessionError);
        releaseSession(key, entry);
      };
      const fail = (error: unknown) => {
        done();
        if (!settled) {
          settled = true;
          reject(error);
        }
      };
      const onSessionError = (error: unknown) => fail(error);
      let stream: ReturnType<typeof session.request> | undefined;
      const abort = () => {
        stream?.close();
        fail(new Error("HTTP/2 request aborted"));
      };
      signal.addEventListener("abort", abort, { once: true });
      session.once("error", onSessionError);
      try {
        stream = session.request({
          ...Object.fromEntries(outgoing.headers),
          ":method": outgoing.method,
          ":path": url.pathname + url.search,
          ":authority": url.host,
        });
        stream.on("error", fail);
        stream.once("close", () => {
          done();
          if (!settled) {
            settled = true;
            reject(new Error("HTTP/2 stream closed"));
          }
        });
        stream.once("response", (headers) => {
          try {
            const status = Number(headers[":status"]);
            const empty = outgoing.method === "HEAD" || [204, 205, 304].includes(status);
            if (empty) stream?.resume();
            settled = true;
            accept(
              new Response(empty ? null : (Readable.toWeb(stream!) as ReadableStream<Uint8Array>), {
                status,
              }),
            );
          } catch (error) {
            stream?.destroy();
            fail(error);
          }
        });
        if (outgoing.body) {
          const body = Readable.fromWeb(outgoing.body);
          body.on("error", (error) => stream?.destroy(error));
          stream.once("close", () => body.destroy());
          body.pipe(stream);
        } else stream.end();
      } catch (error) {
        fail(error);
      }
    });
  };
}

const origins = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};

type ApnsOptions = {
  privateKey: string;
  keyId: string;
  teamId: string;
  bundleId: string;
  transport?: NotificationTransport;
  testOrigins?: Partial<Record<MobilePushEnvironment, string>>;
  now?: () => number;
};

function apnsSender(options: ApnsOptions) {
  const key = createPrivateKey(options.privateKey);
  if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    throw new TypeError("Expected P-256 APNs key");
  const transport = options.transport ?? createHttp2NotificationTransport();
  let cache: { issued: number; jwt: string } | undefined;
  function jwt() {
    const issued = Math.floor((options.now ?? Date.now)() / 1000);
    if (cache && issued >= cache.issued && issued - cache.issued < 50 * 60) return cache.jwt;
    const input = [
      { alg: "ES256", kid: options.keyId },
      { iss: options.teamId, iat: issued },
    ]
      .map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"))
      .join(".");
    const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
    cache = { issued, jwt: `${input}.${signature.toString("base64url")}` };
    return cache.jwt;
  }
  return async (
    environment: MobilePushEnvironment,
    token: string,
    type: "alert" | "liveactivity",
    body: string,
    signal?: AbortSignal,
  ): Promise<MobilePushResult> => {
    const endpoint = new URL(
      `/3/device/${encodeURIComponent(token)}`,
      options.testOrigins?.[environment] ?? origins[environment],
    );
    try {
      const { status, json } = await postWithBody(
        transport,
        endpoint,
        {
          authorization: `bearer ${jwt()}`,
          "apns-topic":
            type === "alert" ? options.bundleId : `${options.bundleId}.push-type.liveactivity`,
          "apns-push-type": type,
          "apns-priority": "10",
          "content-type": "application/json",
        },
        body,
        signal,
      );
      if (successful(status)) return { ok: true };
      const retryable = status === 429 || status >= 500;
      const reason = record(json).reason;
      const pruneToken =
        (status === 410 && (reason === "Unregistered" || reason === "ExpiredToken")) ||
        (status >= 400 &&
          status < 500 &&
          !retryable &&
          (reason === "BadDeviceToken" || reason === "Unregistered"));
      return { ok: false, error: { code: "apns_http", status }, retryable, pruneToken };
    } catch {
      return { ok: false, error: { code: "apns_transport" }, retryable: !signal?.aborted };
    }
  };
}

export function createApnsDriver(options: ApnsOptions): MobilePushDriver {
  const send = apnsSender(options);
  return {
    async send(device, input, signal) {
      const payload = parseOpaqueMobilePushPayload(input);
      if (!payload)
        return { ok: false, error: { code: "invalid_mobile_payload" }, retryable: false };
      return send(
        device.environment,
        device.token,
        "alert",
        JSON.stringify({
          aps: { alert: MOBILE_PUSH_ALERT_TEXT[payload.kind], sound: "default" },
          payload,
        }),
        signal,
      );
    },
  };
}

export function createApnsLiveActivityDriver(options: ApnsOptions): LiveActivityDriver {
  const send = apnsSender(options);
  return {
    async send({ environment, pushToken }, { event, state, timestamp, dismissalDate }, signal) {
      const body = JSON.stringify({
        aps: {
          timestamp: timestamp ?? Math.floor((options.now ?? Date.now)() / 1000),
          event,
          "content-state": state,
          ...(dismissalDate !== undefined && { "dismissal-date": dismissalDate }),
        },
      });
      if (Buffer.byteLength(body) > 4096 || (event !== "update" && event !== "end"))
        return { ok: false, error: { code: "invalid_mobile_payload" }, retryable: false };
      return send(environment, pushToken, "liveactivity", body, signal);
    },
  };
}
