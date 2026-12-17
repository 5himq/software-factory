import { createDecipheriv, hkdfSync } from "node:crypto";
import type { EncryptedEnvelopeV1 } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import {
  createCiphertextRelayBroker,
  createEncryptedChannel,
  decodePairedClientMessage,
  deriveSessionKeys,
  deriveVerificationCode,
  fromBase64Url,
  generateX25519KeyPair,
  randomBase64Url,
  toBase64Url,
} from "../src/e2e-pairing.ts";

const hex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function pair() {
  const host = await generateX25519KeyPair();
  const client = await generateX25519KeyPair();
  const pairingNonce = randomBase64Url(32);
  const hostKeys = await deriveSessionKeys({
    localPrivateKey: host.privateKey,
    remotePublicKey: client.publicKey,
    pairingNonce,
    role: "host",
  });
  const clientKeys = await deriveSessionKeys({
    localPrivateKey: client.privateKey,
    remotePublicKey: host.publicKey,
    pairingNonce,
    role: "client",
  });
  const sessionId = "ps_test";
  return {
    hostKeys,
    clientKeys,
    pairingNonce,
    keys: { host, client },
    host: createEncryptedChannel({ sessionId, ...hostKeys }),
    client: createEncryptedChannel({ sessionId, ...clientKeys }),
  };
}

/** Changes one bit of an unpadded base64url field. */
function flip(value: string): string {
  const bytes = fromBase64Url(value);
  bytes[0] = (bytes[0] ?? 0) ^ 1;
  return toBase64Url(bytes);
}

describe("pairing keys", () => {
  it("generates 32-byte raw X25519 keys", async () => {
    const { publicKey, privateKey } = await generateX25519KeyPair();
    expect(privateKey.length).toBe(32);
    expect(fromBase64Url(publicKey).length).toBe(32);
  });

  it("matches the RFC 7748 shared secret through HKDF-SHA256, per direction", async () => {
    // RFC 7748 section 6.1: Alice's private key, Bob's public key and their shared secret.
    const nonce = new Uint8Array(32).fill(7);
    const keys = await deriveSessionKeys({
      localPrivateKey: hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a"),
      remotePublicKey: toBase64Url(
        hex("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f"),
      ),
      pairingNonce: toBase64Url(nonce),
      role: "host",
    });
    const shared = hex("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
    const expected = (label: string) =>
      new Uint8Array(hkdfSync("sha256", shared, nonce, label, 32));
    expect(keys.sendKey).toEqual(expected("agentrail-pair-v1-host-to-client"));
    expect(keys.recvKey).toEqual(expected("agentrail-pair-v1-client-to-host"));
  });

  it("gives both ends mirrored keys and the same verification code", async () => {
    const { hostKeys, clientKeys, keys, pairingNonce } = await pair();
    expect(hostKeys.sendKey).toEqual(clientKeys.recvKey);
    expect(hostKeys.recvKey).toEqual(clientKeys.sendKey);
    expect(hostKeys.sendKey).not.toEqual(hostKeys.recvKey);
    const code = await deriveVerificationCode({
      localPrivateKey: keys.host.privateKey,
      remotePublicKey: keys.client.publicKey,
      pairingNonce,
    });
    expect(code).toMatch(/^\d{6}$/);
    expect(
      await deriveVerificationCode({
        localPrivateKey: keys.client.privateKey,
        remotePublicKey: keys.host.publicKey,
        pairingNonce,
      }),
    ).toBe(code);
  });

  it("refuses a low-order public key", async () => {
    const { privateKey } = await generateX25519KeyPair();
    await expect(
      deriveSessionKeys({
        localPrivateKey: privateKey,
        remotePublicKey: toBase64Url(new Uint8Array(32)),
        pairingNonce: randomBase64Url(32),
        role: "host",
      }),
    ).rejects.toThrow();
  });
});

describe("encrypted channel", () => {
  it("round-trips both ways in order, with fresh nonces", async () => {
    const { host, client } = await pair();
    const sealed = await Promise.all([
      client.seal("one"),
      client.seal("two"),
      client.seal("three"),
    ]);
    expect(sealed.map((envelope) => envelope.seq)).toEqual([1, 2, 3]);
    expect(new Set(sealed.map((envelope) => envelope.nonce)).size).toBe(3);
    const opened = await Promise.all(sealed.map((envelope) => host.open(envelope)));
    expect(opened.map(text)).toEqual(["one", "two", "three"]);
    expect(text(await client.open(await host.seal(new Uint8Array([111, 107]))))).toBe("ok");
  });

  it("seals standard AES-256-GCM with the sequence in the authenticated data", async () => {
    const { client, hostKeys } = await pair();
    const envelope = await client.seal("check me");
    const sealed = fromBase64Url(envelope.ciphertext);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      hostKeys.recvKey,
      fromBase64Url(envelope.nonce),
    );
    decipher.setAAD(Buffer.from(`v1:ps_test:${envelope.seq}`));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    const plain = Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - 16)),
      decipher.final(),
    ]);
    expect(plain.toString("utf8")).toBe("check me");
  });

  it("rejects replayed and out-of-order frames", async () => {
    const { host, client } = await pair();
    const first = await client.seal("first");
    const second = await client.seal("second");
    await host.open(second);
    await expect(host.open(second)).rejects.toMatchObject({ code: "replay" });
    await expect(host.open(first)).rejects.toMatchObject({ code: "replay" });
  });

  it("opens only one of two copies that arrive together", async () => {
    const { host, client } = await pair();
    const envelope = await client.seal("once");
    const results = await Promise.allSettled([host.open(envelope), host.open(envelope)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  });

  it("rejects any change to the ciphertext, nonce, sequence or session", async () => {
    const { host, client } = await pair();
    const envelope = await client.seal("rm -rf build");
    const forged: [Partial<EncryptedEnvelopeV1>, string][] = [
      [{ ciphertext: flip(envelope.ciphertext) }, "authentication"],
      [{ nonce: flip(envelope.nonce) }, "authentication"],
      [{ seq: envelope.seq + 1 }, "authentication"],
      [{ sessionId: "ps_other" }, "wrong_session"],
    ];
    for (const [change, code] of forged) {
      await expect(host.open({ ...envelope, ...change })).rejects.toMatchObject({ code });
    }
    await expect(host.open({ ...envelope, extra: 1 })).rejects.toMatchObject({
      code: "invalid_envelope",
    });
    // None of the forgeries moved the window.
    expect(text(await host.open(envelope))).toBe("rm -rf build");
  });

  it("never opens its own frame reflected back", async () => {
    const { client } = await pair();
    await expect(client.open(await client.seal("echo"))).rejects.toMatchObject({
      code: "authentication",
    });
  });

  it("does nothing after it is closed", async () => {
    const { client } = await pair();
    client.close();
    await expect(client.seal("late")).rejects.toMatchObject({ code: "closed" });
  });
});

describe("ciphertext relay broker", () => {
  async function relayed() {
    const ends = await pair();
    const broker = createCiphertextRelayBroker({ maxFrameBytes: 4_096 });
    const route = broker.createRoute({ hostId: "h_desk", sessionId: "ps_test" });
    if (!route.ok) throw new Error(route.error);
    /** Everything the relay was given or passed on, as it would see it. */
    const seen: string[] = [];
    const toHost: string[] = [];
    const toClient: string[] = [];
    const host = broker.attach(route.value.hostToken, {
      deliver: (frame) => toHost.push(frame),
    });
    const client = broker.attach(route.value.clientToken, {
      deliver: (frame) => toClient.push(frame),
    });
    if (!host.ok || !client.ok) throw new Error("could not attach");
    return { ...ends, broker, route: route.value, seen, toHost, toClient, relay: { host, client } };
  }

  it("forwards sealed frames and never holds a prompt, code or terminal bytes", async () => {
    const { client, host, relay, seen, toHost, toClient } = await relayed();
    const secrets = [
      JSON.stringify({ kind: "queue_prompt", sessionId: "s_1", prompt: "fix the login bug" }),
      "export function login(password) {}",
      "\u001b[32m$ cat .env\u001b[0m API_KEY=test-token-not-real",
    ];
    for (const secret of secrets) {
      const up = JSON.stringify(await client.seal(secret));
      const down = JSON.stringify(await host.seal(secret));
      seen.push(up, down);
      expect(relay.client.value.send(up).ok).toBe(true);
      expect(relay.host.value.send(down).ok).toBe(true);
    }
    const everything = [...seen, ...toHost, ...toClient].join("\n");
    for (const fragment of ["fix the login bug", "login(password)", "API_KEY", "queue_prompt"]) {
      expect(everything).not.toContain(fragment);
      expect(everything).not.toContain(Buffer.from(fragment).toString("base64url"));
    }
    const opened = await Promise.all(toHost.map((frame) => host.open(JSON.parse(frame))));
    expect(opened.map(text)).toEqual(secrets);
  });

  it("forwards nothing but a valid envelope for this session", async () => {
    const { client, relay, toHost } = await relayed();
    const envelope = await client.seal("x");
    const refused = [
      "git push --force",
      JSON.stringify({ kind: "input", sessionId: "s_1", data: "ls\r" }),
      { ...envelope, plaintext: "x" },
      { ...envelope, sessionId: "ps_other" },
      JSON.stringify({ ...envelope, ciphertext: "A".repeat(8_000) }),
      { ...envelope, ciphertext: "A".repeat(8_000) },
    ];
    for (const frame of refused) expect(relay.client.value.send(frame).ok).toBe(false);
    expect(toHost).toEqual([]);
    expect(relay.client.value.send(envelope).ok).toBe(true);
  });

  it("needs the route's secret token, and drops both ends when the route closes", async () => {
    const { broker, client, relay } = await relayed();
    expect(broker.attach("guess", { deliver: () => {} }).ok).toBe(false);
    expect(broker.createRoute({ hostId: "h_desk", sessionId: "ps_test" }).ok).toBe(false);
    expect(broker.closeRoute("h_desk", "ps_test")).toBe(true);
    expect(relay.client.value.send(await client.seal("late")).ok).toBe(false);
  });

  it("limits how fast one route may send", async () => {
    const { client } = await pair();
    const broker = createCiphertextRelayBroker({ maxFramesPerMinute: 2 });
    const route = broker.createRoute({ hostId: "h_desk", sessionId: "ps_test" });
    if (!route.ok) throw new Error(route.error);
    broker.attach(route.value.hostToken, { deliver: () => {} });
    const sender = broker.attach(route.value.clientToken, { deliver: () => {} });
    if (!sender.ok) throw new Error(sender.error);
    const results: boolean[] = [];
    for (let i = 0; i < 3; i++) results.push(sender.value.send(await client.seal("y")).ok);
    expect(results).toEqual([true, true, false]);
  });
});

describe("messages from a phone", () => {
  const decode = (value: unknown) =>
    decodePairedClientMessage(new TextEncoder().encode(JSON.stringify(value)));

  it("accepts only known shapes", () => {
    expect(decode({ kind: "list_sessions" })).toEqual({ kind: "list_sessions" });
    expect(decode({ kind: "upgrade_runner", runnerId: "ci-box" })).toBeDefined();
    expect(decode({ kind: "interrupt", sessionId: "s_1" })).toBeDefined();
    expect(decode({ kind: "upgrade_runner", runnerId: "a", command: "sh" })).toBeUndefined();
    expect(decode({ kind: "exec", command: "sh" })).toBeUndefined();
    expect(decodePairedClientMessage(new Uint8Array([0xff]))).toBeUndefined();
  });

  it("rejects non-canonical X25519 keys and binds hostId and public keys into verification codes", async () => {
    const host = await generateX25519KeyPair();
    const client = await generateX25519KeyPair();
    const raw = Buffer.from(client.publicKey, "base64url");
    raw[31] = (raw[31] ?? 0) | 0x80;
    const nonCanonical = raw.toString("base64url");
    await expect(
      deriveVerificationCode({
        localPrivateKey: host.privateKey,
        remotePublicKey: nonCanonical,
        pairingNonce: "nonce-canonical-check",
      }),
    ).rejects.toThrow("not canonical");
    const codeA = await deriveVerificationCode({
      localPrivateKey: host.privateKey,
      remotePublicKey: client.publicKey,
      pairingNonce: "nonce-bind",
      hostId: "h_one",
      hostPublicKey: host.publicKey,
      clientPublicKey: client.publicKey,
    });
    const codeB = await deriveVerificationCode({
      localPrivateKey: host.privateKey,
      remotePublicKey: client.publicKey,
      pairingNonce: "nonce-bind",
      hostId: "h_two",
      hostPublicKey: host.publicKey,
      clientPublicKey: client.publicKey,
    });
    expect(codeA).not.toBe(codeB);
  });
});
