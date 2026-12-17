import {
  isBoundedText,
  isClosedArray,
  isId,
  isPlainClosedRecord,
  isUtcTimestamp,
} from "./mobile.ts";

export const PAIRING_PROTOCOL_VERSION = 1;
export const PAIRING_TTL_MS = 60_000;

export type PairingEndpoint = { kind: "lan" | "tailnet" | "relay"; url: string };

export type PairingQrPayload = {
  v: 1;
  hostId: string;
  hostName: string;
  platform: "macos" | "linux" | "windows";
  /** Unpadded base64url X25519 public key (32 bytes). */
  hostPublicKey: string;
  pairingNonce: string;
  endpoints: PairingEndpoint[];
  expiresAt: string;
};

export type PairedHostRecord = Pick<
  PairingQrPayload,
  "hostId" | "hostName" | "platform" | "hostPublicKey" | "endpoints"
> & {
  clientPublicKey: string;
  pairedAt: string;
  lastSeenAt: string;
};

export type PairingHandshakeRequest = {
  v: 1;
  hostId: string;
  pairingNonce: string;
  clientPublicKey: string;
  clientName?: string;
};

export type PairingHandshakeResponse = {
  v: 1;
  hostId: string;
  hostPublicKey: string;
  sessionId: string;
};

export type EncryptedEnvelopeV1 = {
  v: 1;
  sessionId: string;
  seq: number;
  /** Unpadded base64url nonce (12 bytes). */
  nonce: string;
  ciphertext: string;
};

const qrPrefix = "agentrail-pair://v1?data=";
const maxQrBytes = 16_384;
const base64url = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Check canonical trailing bits and decoded length without allocating a ciphertext buffer. */
function isBase64Url(value: unknown, minBytes: number, maxBytes = minBytes): value is string {
  if (typeof value !== "string" || value.length > Math.ceil((maxBytes * 4) / 3)) return false;
  const bytes = Math.floor((value.length * 3) / 4);
  if (bytes < minBytes || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const last = base64url.indexOf(value.charAt(value.length - 1));
  switch (value.length % 4) {
    case 0:
      return true;
    case 2:
      return (last & 15) === 0;
    case 3:
      return (last & 3) === 0;
    default:
      return false;
  }
}

function isEndpoint(value: unknown): value is PairingEndpoint {
  if (!isPlainClosedRecord(value, ["kind", "url"])) return false;
  const { kind, url } = value;
  if (kind !== "lan" && kind !== "tailnet" && kind !== "relay") return false;
  if (
    !isBoundedText(url, 1024) ||
    !/^(?:https?|wss?):\/\/[^/]/.test(url) ||
    /[\\\s#]/.test(url) ||
    !URL.canParse(url)
  )
    return false;
  const endpoint = new URL(url);
  return (
    !endpoint.username &&
    !endpoint.password &&
    (kind !== "relay" || endpoint.protocol === "https:" || endpoint.protocol === "wss:")
  );
}

function isQrPayload(value: unknown): value is PairingQrPayload {
  if (
    !isPlainClosedRecord(value, [
      "v",
      "hostId",
      "hostName",
      "platform",
      "hostPublicKey",
      "pairingNonce",
      "endpoints",
      "expiresAt",
    ])
  )
    return false;
  return (
    value.v === PAIRING_PROTOCOL_VERSION &&
    isId(value.hostId) &&
    isBoundedText(value.hostName, 120) &&
    (value.platform === "macos" || value.platform === "linux" || value.platform === "windows") &&
    isBase64Url(value.hostPublicKey, 32) &&
    isBase64Url(value.pairingNonce, 16, 256) &&
    isClosedArray(value.endpoints, 8, isEndpoint) &&
    value.endpoints.length > 0 &&
    isUtcTimestamp(value.expiresAt) &&
    new TextEncoder().encode(JSON.stringify(value)).length <= maxQrBytes
  );
}

/** Only accept the advertised one-minute pairing window. The host must also consume each nonce once. */
export function parsePairingQrPayload(
  value: unknown,
  nowMs = Date.now(),
): PairingQrPayload | undefined {
  if (!isQrPayload(value)) return;
  const remaining = Date.parse(value.expiresAt) - nowMs;
  if (remaining > 0 && remaining <= PAIRING_TTL_MS) return value;
}

export function parsePairingHandshakeRequest(value: unknown): PairingHandshakeRequest | undefined {
  if (
    !isPlainClosedRecord(value, ["v", "hostId", "pairingNonce", "clientPublicKey"], ["clientName"])
  )
    return;
  const { v, hostId, pairingNonce, clientPublicKey } = value;
  if (
    v !== PAIRING_PROTOCOL_VERSION ||
    !isId(hostId) ||
    !isBase64Url(pairingNonce, 16, 256) ||
    !isBase64Url(clientPublicKey, 32)
  )
    return;
  const result: PairingHandshakeRequest = { v, hostId, pairingNonce, clientPublicKey };
  if (Object.hasOwn(value, "clientName")) {
    if (!isBoundedText(value.clientName, 120)) return;
    result.clientName = value.clientName;
  }
  return result;
}

/** Structural validation only. Authentication and replay checks require session state. */
export function parseEncryptedEnvelopeV1(value: unknown): EncryptedEnvelopeV1 | undefined {
  if (!isPlainClosedRecord(value, ["v", "sessionId", "seq", "nonce", "ciphertext"])) return;
  const { v, sessionId, seq, nonce, ciphertext } = value;
  if (
    v !== PAIRING_PROTOCOL_VERSION ||
    !isId(sessionId) ||
    typeof seq !== "number" ||
    !Number.isSafeInteger(seq) ||
    seq < 0 ||
    !isBase64Url(nonce, 12) ||
    !isBase64Url(ciphertext, 1, 16 * 1024 * 1024)
  )
    return;
  return { v, sessionId, seq, nonce, ciphertext };
}

/** Encode a typed payload as unpadded base64url of UTF-8 JSON. */
export function encodePairingQrUri(payload: PairingQrPayload): string {
  if (!isQrPayload(payload)) throw new TypeError("Invalid pairing QR payload");
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const data = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return qrPrefix + data;
}

export function decodePairingQrUri(uri: string, nowMs = Date.now()): PairingQrPayload | undefined {
  if (typeof uri !== "string" || !uri.startsWith(qrPrefix)) return;
  const data = uri.slice(qrPrefix.length);
  if (!isBase64Url(data, 1, maxQrBytes)) return;
  try {
    const binary = atob(data.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return parsePairingQrPayload(JSON.parse(json), nowMs);
  } catch {
    return;
  }
}
