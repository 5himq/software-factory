/**
 * End-to-end encryption between a paired phone and a desktop daemon (ADR-0031, section 4), and a
 * broker that forwards only the resulting ciphertext.
 *
 * X25519, HKDF-SHA256 and AES-256-GCM, all through WebCrypto, so this module imports nothing from
 * Node and runs unchanged on Node, Bun and a mobile runtime that provides `crypto.subtle`. Only the
 * two endpoints ever hold keys. This construction is not a published Noise pattern and has not had
 * an independent protocol review (ADR-0031, condition 2).
 */
import {
  type DaemonPtySessionView,
  type EncryptedEnvelopeV1,
  isBoundedText,
  isId,
  isPlainClosedRecord,
  type PtyClientFrame,
  type PtyServerFrame,
  parseEncryptedEnvelopeV1,
  parsePtyClientFrame,
} from "@agentrail/contracts";

export type PairingRole = "host" | "client";

export type PairingResult<T> = { ok: true; value: T } | { ok: false; error: string };

const HOST_TO_CLIENT = "agentrail-pair-v1-host-to-client";
const CLIENT_TO_HOST = "agentrail-pair-v1-client-to-host";
const VERIFY = "agentrail-pair-v1-verify";
/** A PKCS#8 X25519 private key is this fixed DER header followed by the 32 raw bytes. */
const PKCS8_X25519 = [48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 110, 4, 34, 4, 32];

/** True when this runtime can do the cryptography. React Native needs a WebCrypto provider. */
export function pairingCryptoAvailable(): boolean {
  return (
    typeof globalThis.crypto?.subtle?.deriveBits === "function" &&
    typeof globalThis.crypto.getRandomValues === "function"
  );
}

function webcrypto() {
  if (!pairingCryptoAvailable()) {
    throw new Error("this runtime has no WebCrypto, so it can't encrypt a paired session");
  }
  return globalThis.crypto;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  // In pieces: spreading megabytes into one call overflows the stack.
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function randomBase64Url(length: number): string {
  return toBase64Url(webcrypto().getRandomValues(new Uint8Array(length)));
}

export function randomHex(length: number): string {
  const bytes = webcrypto().getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const utf8 = (text: string) => new Uint8Array(new TextEncoder().encode(text));

export async function sha256Hex(text: string): Promise<string> {
  const digest = await webcrypto().subtle.digest("SHA-256", utf8(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A short form of a public key for a person to compare. Not a secret. */
export async function publicKeyFingerprint(publicKey: string): Promise<string> {
  const hex = (await sha256Hex(publicKey)).slice(0, 16).toUpperCase();
  return hex.match(/.{4}/g)?.join(" ") ?? hex;
}

export async function generateX25519KeyPair(): Promise<{
  publicKey: string;
  privateKey: Uint8Array;
}> {
  const { subtle } = webcrypto();
  type Key = Awaited<ReturnType<typeof subtle.importKey>>;
  const pair = (await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as unknown as {
    publicKey: Key;
    privateKey: Key;
  };
  const publicKey = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey));
  return { publicKey: toBase64Url(publicKey), privateKey: pkcs8.slice(-32) };
}

type KeyInput = {
  localPrivateKey: Uint8Array;
  /** Unpadded base64url, 32 bytes. */
  remotePublicKey: string;
  /** Unpadded base64url. Salts every derived value, so each pairing gets its own. */
  pairingNonce: string;
  /** Optional pairing transcript fields bound in fixed host-then-client order into HKDF info. */
  hostId?: string;
  hostPublicKey?: string;
  clientPublicKey?: string;
};

/** Rejects non-canonical X25519 u-coordinates (high bit set or >= 2^255 - 19). */
function isCanonicalX25519Key(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  if (((bytes[31] ?? 0) & 0x80) !== 0) return false;
  if (bytes[31] !== 0x7f) return true;
  for (let i = 30; i >= 1; i--) {
    if (bytes[i] !== 0xff) return true;
  }
  return (bytes[0] ?? 0) < 0xed;
}

/** ECDH, then a function that derives 32 bytes of HKDF output under a label. */
async function keySchedule({
  localPrivateKey,
  remotePublicKey,
  pairingNonce,
  hostId,
  hostPublicKey,
  clientPublicKey,
}: KeyInput) {
  const { subtle } = webcrypto();
  const remote = fromBase64Url(remotePublicKey);
  if (localPrivateKey.length !== 32 || remote.length !== 32) {
    throw new Error("X25519 keys are 32 bytes");
  }
  if (!isCanonicalX25519Key(remote)) {
    throw new Error("X25519 public key is not canonical");
  }
  if (hostPublicKey !== undefined && !isCanonicalX25519Key(fromBase64Url(hostPublicKey))) {
    throw new Error("X25519 host public key is not canonical");
  }
  if (clientPublicKey !== undefined && !isCanonicalX25519Key(fromBase64Url(clientPublicKey))) {
    throw new Error("X25519 client public key is not canonical");
  }
  const pkcs8 = new Uint8Array(48);
  pkcs8.set(PKCS8_X25519);
  pkcs8.set(localPrivateKey, 16);
  const privateKey = await subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, false, [
    "deriveBits",
  ]);
  pkcs8.fill(0);
  const publicKey = await subtle.importKey("raw", remote, { name: "X25519" }, false, []);
  const shared = new Uint8Array(
    await subtle.deriveBits({ name: "X25519", public: publicKey }, privateKey, 256),
  );
  // A low-order public key forces an all-zero secret. WebCrypto should already refuse it.
  if (shared.every((byte) => byte === 0)) throw new Error("the public key is not usable");
  const root = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  shared.fill(0);
  const salt = fromBase64Url(pairingNonce);
  const transcript =
    hostId !== undefined || hostPublicKey !== undefined || clientPublicKey !== undefined
      ? `|v1|${hostId ?? ""}|${hostPublicKey ?? ""}|${clientPublicKey ?? ""}`
      : "";
  return async (label: string) =>
    new Uint8Array(
      await subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt, info: utf8(`${label}${transcript}`) },
        root,
        256,
      ),
    );
}

/** One key per direction, so a frame reflected back to its sender never opens. */
export async function deriveSessionKeys(
  input: KeyInput & { role: PairingRole },
): Promise<{ sendKey: Uint8Array; recvKey: Uint8Array }> {
  const derive = await keySchedule(input);
  const toClient = await derive(HOST_TO_CLIENT);
  const toHost = await derive(CLIENT_TO_HOST);
  return input.role === "host"
    ? { sendKey: toClient, recvKey: toHost }
    : { sendKey: toHost, recvKey: toClient };
}

/**
 * Six digits both sides can compute only if they share a secret. The person compares them before
 * the desktop accepts a phone: someone who swapped in their own key on the way shows other digits.
 */
export async function deriveVerificationCode(input: KeyInput): Promise<string> {
  const bytes = await (await keySchedule(input))(VERIFY);
  const value = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  return String(value % 1_000_000).padStart(6, "0");
}

export type ChannelErrorCode =
  | "invalid_envelope"
  | "wrong_session"
  | "replay"
  | "authentication"
  | "closed";

export class PairingChannelError extends Error {
  readonly code: ChannelErrorCode;
  constructor(code: ChannelErrorCode) {
    super(`encrypted channel: ${code.replaceAll("_", " ")}`);
    this.name = "PairingChannelError";
    this.code = code;
  }
}

export interface EncryptedChannel {
  readonly sessionId: string;
  /** Envelopes come out in call order, each with the next sequence number. */
  seal(plaintext: Uint8Array | string): Promise<EncryptedEnvelopeV1>;
  /** Rejects with a `PairingChannelError` for anything not sealed by the peer, or seen before. */
  open(envelope: unknown): Promise<Uint8Array>;
  close(): void;
}

export function createEncryptedChannel(options: {
  sessionId: string;
  sendKey: Uint8Array;
  recvKey: Uint8Array;
}): EncryptedChannel {
  const { sessionId } = options;
  if (!isId(sessionId)) throw new TypeError("invalid session id");
  if (options.sendKey.length !== 32 || options.recvKey.length !== 32) {
    throw new TypeError("channel keys are 32 bytes");
  }
  const { subtle } = webcrypto();
  const importKey = (raw: Uint8Array, usage: "encrypt" | "decrypt") =>
    subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, [usage]);
  let keys: ReturnType<typeof importKey>[] | undefined = [
    importKey(options.sendKey, "encrypt"),
    importKey(options.recvKey, "decrypt"),
  ];
  let sendSeq = 0;
  let lastRecvSeq = 0;
  let sealing: Promise<unknown> = Promise.resolve();
  let opening: Promise<unknown> = Promise.resolve();
  const parameters = (nonce: Uint8Array<ArrayBuffer>, seq: number) => ({
    name: "AES-GCM",
    iv: nonce,
    additionalData: utf8(`v1:${sessionId}:${seq}`),
    tagLength: 128,
  });

  return {
    sessionId,
    seal(plaintext) {
      const data = typeof plaintext === "string" ? utf8(plaintext) : new Uint8Array(plaintext);
      const result = sealing.then(async () => {
        const key = await keys?.[0];
        if (!key) throw new PairingChannelError("closed");
        const seq = ++sendSeq;
        const nonce = webcrypto().getRandomValues(new Uint8Array(12));
        const sealed = await subtle.encrypt(parameters(nonce, seq), key, data);
        const envelope = parseEncryptedEnvelopeV1({
          v: 1,
          sessionId,
          seq,
          nonce: toBase64Url(nonce),
          ciphertext: toBase64Url(new Uint8Array(sealed)),
        });
        if (!envelope) throw new PairingChannelError("invalid_envelope");
        return envelope;
      });
      sealing = result.catch(() => {});
      return result;
    },
    open(input) {
      // One at a time, so two copies of a frame can't both pass the sequence check.
      const result = opening.then(async () => {
        const key = await keys?.[1];
        if (!key) throw new PairingChannelError("closed");
        const envelope = parseEncryptedEnvelopeV1(input);
        if (!envelope) throw new PairingChannelError("invalid_envelope");
        if (envelope.sessionId !== sessionId) throw new PairingChannelError("wrong_session");
        if (envelope.seq <= lastRecvSeq) throw new PairingChannelError("replay");
        let data: ArrayBuffer;
        try {
          data = await subtle.decrypt(
            parameters(fromBase64Url(envelope.nonce), envelope.seq),
            key,
            fromBase64Url(envelope.ciphertext),
          );
        } catch {
          throw new PairingChannelError("authentication");
        }
        // Only an authentic frame moves the window, so a forged one can't lock the peer out.
        lastRecvSeq = envelope.seq;
        return new Uint8Array(data);
      });
      opening = result.catch(() => {});
      return result;
    },
    close() {
      keys = undefined;
    },
  };
}

// Messages inside the channel.

export type PairedRunnerView = {
  id: string;
  alias: string;
  status: "unknown" | "online" | "offline";
  version?: string;
};

export type PairedClientMessage =
  | PtyClientFrame
  | { kind: "list_sessions" }
  | { kind: "unpair" }
  | { kind: "upgrade_runner"; runnerId: string };

export type PairedHostMessage =
  | PtyServerFrame
  | {
      kind: "sessions";
      sessions: DaemonPtySessionView[];
      runners: PairedRunnerView[];
      allowRemoteInput: boolean;
    }
  | { kind: "permissions"; allowRemoteInput: boolean }
  | { kind: "upgrade_result"; runnerId: string; ok: boolean; error?: string }
  | { kind: "revoked" };

function parseJson(data: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch {
    return undefined;
  }
}

/** Strict: the host acts on these. */
export function decodePairedClientMessage(data: Uint8Array): PairedClientMessage | undefined {
  const value = parseJson(data);
  if (isPlainClosedRecord(value, ["kind"])) {
    if (value.kind === "list_sessions" || value.kind === "unpair") return { kind: value.kind };
  }
  if (isPlainClosedRecord(value, ["kind", "runnerId"]) && value.kind === "upgrade_runner") {
    return isBoundedText(value.runnerId, 253)
      ? { kind: value.kind, runnerId: value.runnerId }
      : undefined;
  }
  return parsePtyClientFrame(value);
}

const HOST_KINDS: ReadonlySet<unknown> = new Set([
  "snapshot",
  "output",
  "status",
  "idle",
  "exit",
  "error",
  "pong",
  "sessions",
  "permissions",
  "upgrade_result",
  "revoked",
]);

/** From the paired desktop, already authenticated by the channel. Unknown kinds are dropped. */
export function decodePairedHostMessage(data: Uint8Array): PairedHostMessage | undefined {
  const value = parseJson(data);
  if (!value || typeof value !== "object") return;
  return HOST_KINDS.has((value as { kind?: unknown }).kind)
    ? (value as PairedHostMessage)
    : undefined;
}

// The relay.

export type RelaySocket = {
  /** One envelope as JSON text. */
  deliver(frame: string): void;
  close?(): void;
};

export type RelayAttachment = {
  /** Forwards one envelope, as JSON text or a parsed value, to the other endpoint. */
  send(frame: unknown): PairingResult<null>;
  detach(): void;
};

export interface CiphertextRelayBroker {
  /** A route for one session, with a secret token for each end. */
  createRoute(input: {
    hostId: string;
    sessionId: string;
  }): PairingResult<{ hostToken: string; clientToken: string }>;
  attach(token: string, socket: RelaySocket): PairingResult<RelayAttachment>;
  closeRoute(hostId: string, sessionId: string): boolean;
}

/**
 * Forwards sealed envelopes between the two ends of a session. It has no keys, keeps no frames
 * and passes on only the five envelope fields. What it can see is which routes talk, when, and how
 * much.
 */
export function createCiphertextRelayBroker(
  options: {
    maxFrameBytes?: number;
    maxRoutes?: number;
    maxFramesPerMinute?: number;
    /** A route nobody has used for this long is dropped. */
    idleRouteMs?: number;
    now?: () => number;
  } = {},
): CiphertextRelayBroker {
  const maxFrameBytes = options.maxFrameBytes ?? 2 * 1024 * 1024;
  const maxRoutes = options.maxRoutes ?? 1_000;
  const maxFramesPerMinute = options.maxFramesPerMinute ?? 12_000;
  const idleRouteMs = options.idleRouteMs ?? 24 * 60 * 60_000;
  const now = options.now ?? Date.now;

  type End = { token: string; socket?: RelaySocket };
  type Route = {
    key: string;
    sessionId: string;
    host: End;
    client: End;
    usedAt: number;
    windowAt: number;
    frames: number;
  };
  const routes = new Map<string, Route>();
  const tokens = new Map<string, { route: Route; role: PairingRole }>();
  const fail = (error: string) => ({ ok: false as const, error });
  const keyOf = (hostId: string, sessionId: string) => `${hostId}/${sessionId}`;

  function drop(route: Route) {
    routes.delete(route.key);
    for (const end of [route.host, route.client]) {
      tokens.delete(end.token);
      const { socket } = end;
      delete end.socket;
      try {
        socket?.close?.();
      } catch {}
    }
  }

  function sweep() {
    for (const route of [...routes.values()]) {
      if (now() - route.usedAt >= idleRouteMs) drop(route);
    }
  }

  return {
    createRoute({ hostId, sessionId }) {
      if (!isId(hostId) || !isId(sessionId)) return fail("invalid route");
      sweep();
      const key = keyOf(hostId, sessionId);
      if (routes.has(key)) return fail("the route already exists");
      if (routes.size >= maxRoutes) return fail("the relay is full");
      const route: Route = {
        key,
        sessionId,
        host: { token: randomBase64Url(32) },
        client: { token: randomBase64Url(32) },
        usedAt: now(),
        windowAt: now(),
        frames: 0,
      };
      routes.set(key, route);
      tokens.set(route.host.token, { route, role: "host" });
      tokens.set(route.client.token, { route, role: "client" });
      return { ok: true, value: { hostToken: route.host.token, clientToken: route.client.token } };
    },
    attach(token, socket) {
      sweep();
      const found = tokens.get(token);
      if (!found) return fail("unknown token");
      const { route, role } = found;
      const end = route[role];
      const peer = route[role === "host" ? "client" : "host"];
      // A reconnect replaces the old socket.
      const previous = end.socket;
      end.socket = socket;
      route.usedAt = now();
      try {
        previous?.close?.();
      } catch {}
      return {
        ok: true,
        value: {
          send(frame) {
            if (routes.get(route.key) !== route || end.socket !== socket) {
              return fail("not attached");
            }
            if (now() - route.windowAt >= 60_000) {
              route.windowAt = now();
              route.frames = 0;
            }
            if (++route.frames > maxFramesPerMinute) return fail("rate limited");
            let value = frame;
            if (typeof frame === "string") {
              // JSON text of an envelope is ASCII, so its length is its size.
              if (frame.length > maxFrameBytes) return fail("frame too large");
              try {
                value = JSON.parse(frame);
              } catch {
                return fail("not an encrypted envelope");
              }
            }
            const envelope = parseEncryptedEnvelopeV1(value);
            if (!envelope) return fail("not an encrypted envelope");
            if (envelope.sessionId !== route.sessionId) return fail("wrong session");
            const text = JSON.stringify(envelope);
            if (text.length > maxFrameBytes) return fail("frame too large");
            if (!peer.socket) return fail("the other end is not connected");
            route.usedAt = now();
            try {
              peer.socket.deliver(text);
            } catch {
              return fail("delivery failed");
            }
            return { ok: true, value: null };
          },
          detach() {
            if (end.socket === socket) delete end.socket;
          },
        },
      };
    },
    closeRoute(hostId, sessionId) {
      const route = routes.get(keyOf(hostId, sessionId));
      if (route) drop(route);
      return route !== undefined;
    },
  };
}
