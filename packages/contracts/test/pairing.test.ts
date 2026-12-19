import { describe, expect, it } from "vitest";
import {
  decodePairingQrUri,
  type EncryptedEnvelopeV1,
  encodePairingQrUri,
  PAIRING_PROTOCOL_VERSION,
  PAIRING_TTL_MS,
  type PairingHandshakeRequest,
  type PairingQrPayload,
  parseEncryptedEnvelopeV1,
  parsePairingHandshakeRequest,
  parsePairingQrPayload,
} from "../src/index.ts";

const now = Date.parse("2026-03-01T00:00:00Z");
const qr = {
  v: PAIRING_PROTOCOL_VERSION,
  hostId: "host-1",
  hostName: "Studio 👋 東京",
  platform: "macos",
  hostPublicKey: `${"_".repeat(42)}8`,
  pairingNonce: "A".repeat(22),
  endpoints: [
    { kind: "lan", url: "http://192.168.1.3:8765" },
    { kind: "tailnet", url: "ws://desktop:8765" },
    { kind: "relay", url: "wss://relay.example.test/pair" },
  ],
  expiresAt: new Date(now + PAIRING_TTL_MS).toISOString(),
} satisfies PairingQrPayload;

describe("pairing QR", () => {
  it("round trips a UTF-8 payload in a single unpadded URI field", () => {
    expect(PAIRING_PROTOCOL_VERSION).toBe(1);
    expect(PAIRING_TTL_MS).toBe(60_000);
    const uri = encodePairingQrUri(qr);
    expect(uri).toMatch(/^agentrail-pair:\/\/v1\?data=[A-Za-z0-9_-]+$/);
    expect(decodePairingQrUri(uri, now)).toEqual(qr);
    expect(parsePairingQrPayload(qr, now + 59_999)).toEqual(qr);
    expect(parsePairingQrPayload(qr, now - 1)).toBeUndefined();
    expect(decodePairingQrUri(uri, now + 60_000)).toBeUndefined();
    expect(decodePairingQrUri(uri, now + 60_001)).toBeUndefined();
  });

  it("rejects ambiguous URI syntax, malformed data and unrelated JSON", () => {
    const uri = encodePairingQrUri(qr);
    for (const bad of [
      uri.replace("v1", "v2"),
      uri.replace("data=", "data=%"),
      `${uri}&data=AA`,
      `${uri}#x`,
      `${uri}=`,
      "agentrail-pair://v1?data=",
      "agentrail-pair://v1?data=e30",
      "agentrail-pair://v1?data=_w",
      "agentrail-pair://v1?data=YWJj",
      "https://example.test",
    ])
      expect(decodePairingQrUri(bad, now)).toBeUndefined();
  });

  it("validates version, host, expiry, endpoints and canonical key lengths", () => {
    for (const change of [
      { v: 2 },
      { hostId: "../host" },
      { hostName: " " },
      { platform: "ios" },
      { extra: true },
      { hostPublicKey: "A".repeat(42) },
      { hostPublicKey: "A".repeat(44) },
      { hostPublicKey: "_".repeat(43) },
      { hostPublicKey: `${qr.hostPublicKey}=` },
      { pairingNonce: "A".repeat(20) },
      { pairingNonce: "A".repeat(25) },
      { expiresAt: "not a timestamp" },
      { endpoints: [] },
      { endpoints: Array(1) },
      { endpoints: [{ kind: "other", url: "https://example.test" }] },
      { endpoints: [{ kind: "lan", url: "file:///tmp/pair" }] },
      { endpoints: [{ kind: "relay", url: "http://example.test" }] },
      { endpoints: [{ kind: "lan", url: "https://user@example.test" }] },
      { endpoints: [{ ...qr.endpoints[0], extra: true }] },
    ])
      expect(parsePairingQrPayload({ ...qr, ...change }, now)).toBeUndefined();
  });
});

it("checks the handshake key and nonce before client registration", () => {
  const request: PairingHandshakeRequest = {
    v: 1,
    hostId: qr.hostId,
    clientPublicKey: "A".repeat(43),
    pairingNonce: qr.pairingNonce,
  };
  expect(parsePairingHandshakeRequest(request)).toEqual(request);
  const named = { ...request, clientName: "Test phone" };
  expect(parsePairingHandshakeRequest(named)).toEqual(named);
  for (const change of [
    { v: 2 },
    { hostId: "" },
    { clientPublicKey: "A".repeat(42) },
    { clientPublicKey: "!".repeat(43) },
    { pairingNonce: "A".repeat(21) },
    { clientName: undefined },
    { extra: true },
  ])
    expect(parsePairingHandshakeRequest({ ...request, ...change })).toBeUndefined();
});

it("requires a safe sequence, a 12-byte nonce and canonical ciphertext", () => {
  const envelope: EncryptedEnvelopeV1 = {
    v: 1,
    sessionId: "session_1",
    seq: 0,
    nonce: "A".repeat(16),
    ciphertext: "AA-_AQ",
  };
  expect(parseEncryptedEnvelopeV1(envelope)).toEqual(envelope);
  for (const change of [
    { v: 2 },
    { sessionId: "" },
    { seq: -1 },
    { seq: 1.5 },
    { seq: Number.MAX_SAFE_INTEGER + 1 },
    { nonce: "A".repeat(15) },
    { nonce: "A".repeat(17) },
    { ciphertext: "" },
    { ciphertext: "AQ==" },
    { ciphertext: "AB" },
    { ciphertext: "a" },
    { ciphertext: "a+" },
    { extra: true },
  ])
    expect(parseEncryptedEnvelopeV1({ ...envelope, ...change })).toBeUndefined();
});
