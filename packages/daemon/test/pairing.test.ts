import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { decodePairingQrUri, type EncryptedEnvelopeV1 } from "@agentrail/contracts";
import {
  createEncryptedChannel,
  decodePairedHostMessage,
  deriveSessionKeys,
  deriveVerificationCode,
  generateX25519KeyPair,
  type PairedClientMessage,
  type PairedHostMessage,
} from "@agentrail/relay/e2e-pairing";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPairingHost,
  type PairingConfirmation,
  type PairingHostOptions,
} from "../src/pairing.ts";
import { createPtyManager } from "../src/pty-manager.ts";
import { createHostRegistry, remoteUpgradeCommand } from "../src/ssh-hosts.ts";
import { fakeSpawner, tempDirs, until } from "./support.ts";

const temps = tempDirs();
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  temps.clean();
});

function setup(options: Partial<PairingHostOptions> = {}) {
  const stateDir = options.stateDir ?? temps.make();
  const confirmations: PairingConfirmation[] = [];
  const settings: PairingHostOptions = {
    hostId: "h_desk",
    hostName: "Test Desk",
    platform: "macos",
    endpoints: [{ kind: "lan", url: "http://192.168.1.20:7420" }],
    stateDir,
    confirmPairing: (request) => {
      confirmations.push(request);
      return true;
    },
    ...options,
  };
  return { host: createPairingHost(settings), settings, stateDir, confirmations };
}

/** The phone's half of a handshake. */
async function phone(uri: string) {
  const payload = decodePairingQrUri(uri);
  if (!payload) throw new Error("bad QR");
  const keys = await generateX25519KeyPair();
  const request = {
    v: 1 as const,
    hostId: payload.hostId,
    pairingNonce: payload.pairingNonce,
    clientPublicKey: keys.publicKey,
    clientName: "Test Phone",
  };
  const keyInput = {
    localPrivateKey: keys.privateKey,
    remotePublicKey: payload.hostPublicKey,
    pairingNonce: payload.pairingNonce,
    hostId: payload.hostId,
    hostPublicKey: payload.hostPublicKey,
    clientPublicKey: keys.publicKey,
  };
  return { payload, request, keyInput };
}

async function paired() {
  const context = setup();
  const offer = await context.host.createPairingOffer();
  const client = await phone(offer.uri);
  const result = await context.host.completeHandshake(client.request);
  if (!result.ok) throw new Error(result.error);
  const channel = createEncryptedChannel({
    sessionId: result.value.response.sessionId,
    ...(await deriveSessionKeys({ ...client.keyInput, role: "client" })),
  });
  return { ...context, ...result.value, client: channel, keyInput: client.keyInput };
}

/** A paired phone talking to real terminals with scripted programs. */
async function linked() {
  const context = await paired();
  const spawner = fakeSpawner();
  const pty = createPtyManager({
    stateDir: join(temps.make(), "pty"),
    spawners: { local_byos: spawner },
  });
  cleanups.push(() => pty.close());
  const created = pty.create({
    command: ["agent"],
    repoRoot: "/repo",
    worktreePath: "/repo",
    mode: "local_byos",
  });
  if (!created.ok) throw new Error(created.error);
  const hosts = createHostRegistry();
  hosts.add({ alias: "ci-box", kind: "headless" });
  hosts.add({ alias: "laptop" });
  const ran: string[][] = [];
  const outbound: EncryptedEnvelopeV1[] = [];
  const link = context.host.connectDevice(context.clientId, {
    pty,
    send: (envelope) => outbound.push(envelope),
    runners: {
      list: () =>
        hosts
          .list()
          .filter((host) => host.kind === "headless")
          .map(({ id, alias, status }) => ({ id, alias, status })),
      async upgrade(id) {
        const host = hosts.get(id);
        const command = host && remoteUpgradeCommand(host);
        if (!command?.ok) return { ok: false, error: "no such runner" };
        ran.push(command.value);
        return { ok: true, value: null };
      },
    },
  });
  if (!link.ok) throw new Error(link.error);
  const inbox: PairedHostMessage[] = [];
  let opened = 0;
  /** Waits for a message the phone can open that matches. */
  async function next<K extends PairedHostMessage["kind"]>(kind: K) {
    for (;;) {
      await until(`a ${kind} message`, () => outbound.length > opened);
      const message = decodePairedHostMessage(
        await context.client.open(outbound[opened++] as EncryptedEnvelopeV1),
      );
      if (message) inbox.push(message);
      if (message?.kind === kind) return message as Extract<PairedHostMessage, { kind: K }>;
    }
  }
  const send = async (message: PairedClientMessage) =>
    link.value.receive(await context.client.seal(JSON.stringify(message)));
  return {
    ...context,
    pty,
    spawner,
    link: link.value,
    sessionId: created.value.id,
    send,
    next,
    ran,
  };
}

describe("pairing offers", () => {
  it("puts a one-minute offer in the QR URI", async () => {
    const { host } = setup();
    const at = Date.now();
    const { payload, uri } = await host.createPairingOffer(at);
    expect(uri.startsWith("agentrail-pair://v1?data=")).toBe(true);
    expect(decodePairingQrUri(uri, at)).toEqual(payload);
    expect(Date.parse(payload.expiresAt) - at).toBe(60_000);
    expect(decodePairingQrUri(uri, at + 60_000)).toBeUndefined();
  });

  it("refuses an expired code", async () => {
    const { host } = setup();
    const at = Date.now();
    const { uri } = await host.createPairingOffer(at);
    const { request } = await phone(uri);
    const result = await host.completeHandshake(request, at + 60_000);
    expect(result).toEqual({ ok: false, error: "this pairing code has expired" });
    expect(host.listPairedDevices()).toEqual([]);
  });

  it("accepts a code once, even from two requests at the same moment", async () => {
    const { host } = setup();
    const { uri } = await host.createPairingOffer();
    const first = await phone(uri);
    const second = await phone(uri);
    const results = await Promise.all([
      host.completeHandshake(first.request),
      host.completeHandshake(second.request),
    ]);
    expect(results.map((result) => result.ok)).toEqual([true, false]);
    expect((await host.completeHandshake(first.request)).ok).toBe(false);
    expect(host.listPairedDevices()).toHaveLength(1);
  });

  it("honours only the newest code, and ignores junk without using it up", async () => {
    const { host } = setup();
    const old = await phone((await host.createPairingOffer()).uri);
    const fresh = await phone((await host.createPairingOffer()).uri);
    expect((await host.completeHandshake(old.request)).ok).toBe(false);
    expect((await host.completeHandshake({ ...fresh.request, extra: true })).ok).toBe(false);
    expect((await host.completeHandshake(fresh.request)).ok).toBe(true);
  });

  it("shows the same code on both sides and pairs nothing the desktop declines", async () => {
    let shown = "";
    const { host } = setup({
      confirmPairing: ({ verificationCode }) => {
        shown = verificationCode;
        return false;
      },
    });
    const client = await phone((await host.createPairingOffer()).uri);
    const result = await host.completeHandshake(client.request);
    expect(result).toEqual({ ok: false, error: "the desktop declined this pairing" });
    expect(shown).toBe(await deriveVerificationCode(client.keyInput));
    expect(host.listPairedDevices()).toEqual([]);
  });
});

describe("paired devices", () => {
  it("starts read-only and survives a restart in a private file", async () => {
    const { host, settings, stateDir, clientId } = await paired();
    const [device] = host.listPairedDevices();
    expect(device).toMatchObject({
      clientId,
      clientName: "Test Phone",
      allowRemoteInput: false,
      connected: true,
    });
    const file = join(stateDir, "paired-devices.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("privateKey");
    const restarted = createPairingHost(settings);
    expect(restarted.listPairedDevices()).toEqual([{ ...device, connected: false }]);
  });

  it("keeps a permission change and forgets a revoked phone", async () => {
    const { host, settings, clientId } = await paired();
    expect(host.setDevicePermissions(clientId, { allowRemoteInput: true }).ok).toBe(true);
    expect(createPairingHost(settings).listPairedDevices()[0]?.allowRemoteInput).toBe(true);
    expect(host.revokeDevice(clientId).ok).toBe(true);
    expect(host.listPairedDevices()).toEqual([]);
    expect(createPairingHost(settings).listPairedDevices()).toEqual([]);
    expect(host.revokeDevice(clientId).ok).toBe(false);
    expect(host.setDevicePermissions(clientId, { allowRemoteInput: true }).ok).toBe(false);
  });
});

describe("a linked phone", () => {
  it("can watch but not change anything until input is allowed", async () => {
    const { send, next, spawner, sessionId, ran, host, clientId } = await linked();
    await send({ kind: "list_sessions" });
    const listed = await next("sessions");
    expect(listed.sessions.map((session) => session.id)).toEqual([sessionId]);
    expect(listed.allowRemoteInput).toBe(false);
    expect(listed.runners.map((runner) => runner.id)).toEqual(["ci-box"]);

    await send({ kind: "attach", sessionId });
    await next("snapshot");
    spawner.last().output("building\r\n");
    expect((await next("output")).data).toBe("building\r\n");

    const writes: PairedClientMessage[] = [
      { kind: "input", sessionId, data: "rm -rf .\r" },
      { kind: "queue_prompt", sessionId, prompt: "delete everything" },
      { kind: "interrupt", sessionId },
      { kind: "resize", sessionId, cols: 20, rows: 10 },
      { kind: "upgrade_runner", runnerId: "ci-box" },
    ];
    for (const message of writes) {
      await send(message);
      expect((await next("error")).message).toContain("read-only");
    }
    expect(spawner.last().written).toEqual([]);
    expect(spawner.last().sizes).toEqual([]);
    expect(ran).toEqual([]);

    host.setDevicePermissions(clientId, { allowRemoteInput: true });
    expect(await next("permissions")).toEqual({ kind: "permissions", allowRemoteInput: true });
    await send({ kind: "input", sessionId, data: "y\r" });
    expect(spawner.last().written).toEqual(["y\r"]);
  });

  it("upgrades only a headless runner, with the fixed command", async () => {
    const { send, next, ran, host, clientId } = await linked();
    host.setDevicePermissions(clientId, { allowRemoteInput: true });
    await send({ kind: "upgrade_runner", runnerId: "laptop" });
    expect((await next("upgrade_result")).ok).toBe(false);
    await send({ kind: "upgrade_runner", runnerId: "ci-box" });
    expect((await next("upgrade_result")).ok).toBe(true);
    expect(ran).toEqual([["ssh", "-o", "BatchMode=yes", "--", "ci-box", "factory", "upgrade"]]);
  });

  it("trims a long scrollback to what a phone can hold", async () => {
    const { send, next, spawner, sessionId } = await linked();
    spawner.last().output(`${"x".repeat(99)}\n`.repeat(3_000));
    await send({ kind: "attach", sessionId });
    const snapshot = await next("snapshot");
    expect(snapshot.data.length).toBeLessThanOrEqual(128 * 1024);
    expect(snapshot.data.startsWith("x".repeat(99))).toBe(true);
  });

  it("is cut off the moment it is revoked", async () => {
    const { send, next, host, clientId, spawner, sessionId, client, link } = await linked();
    host.setDevicePermissions(clientId, { allowRemoteInput: true });
    await send({ kind: "attach", sessionId });
    await next("snapshot");
    const held = await client.seal(JSON.stringify({ kind: "input", sessionId, data: "late\r" }));
    host.revokeDevice(clientId);
    expect(await next("revoked")).toEqual({ kind: "revoked" });
    spawner.last().output("secret after revocation");
    expect((await link.receive(held)).ok).toBe(false);
    expect(host.connectDevice(clientId, { pty: { list: () => [] } as never, send() {} }).ok).toBe(
      false,
    );
    expect(spawner.last().written).toEqual([]);
  });

  it("can forget itself", async () => {
    const { send, host } = await linked();
    await send({ kind: "unpair" });
    expect(host.listPairedDevices()).toEqual([]);
  });
});
