import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PairedHostRecord, PairingEndpoint } from "@agentrail/contracts";
import { createPairingHost, type PairingHost } from "@agentrail/daemon/pairing";
import {
  generateX25519KeyPair,
  type PairedClientMessage,
  type PairedHostMessage,
} from "@agentrail/relay/e2e-pairing";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPairingController,
  orderEndpoints,
  type PairedHostStore,
  type PairingTransport,
} from "../src/pairing/controller.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const endpoints: PairingEndpoint[] = [
  { kind: "relay", url: "https://relay.example.invalid" },
  { kind: "tailnet", url: "http://100.64.0.2:7420" },
  { kind: "lan", url: "http://192.168.1.20:7420" },
];

async function until(check: () => boolean) {
  for (let i = 0; i < 1_000 && !check(); i++) await new Promise((r) => setTimeout(r, 2));
  if (!check()) throw new Error("timed out");
}

function desktop(confirm: () => boolean | Promise<boolean> = () => true) {
  const stateDir = mkdtempSync(join(tmpdir(), "sf-mobile-pair-"));
  dirs.push(stateDir);
  let code = "";
  const host = createPairingHost({
    hostId: "h_desk",
    hostName: "Test Desk",
    platform: "linux",
    endpoints,
    stateDir,
    confirmPairing: ({ verificationCode }) => {
      code = verificationCode;
      return confirm();
    },
  });
  return { host, code: () => code };
}

/** The phone and a real daemon pairing host, joined in memory instead of by a network. */
function wire(host: PairingHost, unreachable: PairingEndpoint["kind"][] = []) {
  const tried: string[] = [];
  const wireText: string[] = [];
  const received: unknown[] = [];
  let clientId = "";
  let link: { receive(value: unknown): unknown; close(): void } | undefined;
  let drop = () => {};
  const transport: PairingTransport = {
    async handshake(endpoint, request) {
      tried.push(endpoint.kind);
      if (unreachable.includes(endpoint.kind)) throw new Error("unreachable");
      const result = await host.completeHandshake(request);
      if (!result.ok) return result;
      clientId = result.value.clientId;
      return { ok: true, response: result.value.response };
    },
    async open(endpoint, _sessionId, events) {
      if (unreachable.includes(endpoint.kind)) throw new Error("unreachable");
      const linked = host.connectDevice(clientId, {
        pty: {
          list: () => [],
          connect: () => ({
            handle: (frame) => void received.push(frame),
            close() {},
          }),
        },
        send(envelope) {
          wireText.push(JSON.stringify(envelope));
          events.onFrame(envelope);
        },
      });
      if (!linked.ok) throw new Error(linked.error);
      link = linked.value;
      drop = events.onClose;
      return {
        async send(envelope) {
          wireText.push(JSON.stringify(envelope));
          await link?.receive(envelope);
        },
        close: () => link?.close(),
      };
    },
  };
  return { transport, tried, wireText, received, clientId: () => clientId, drop: () => drop() };
}

function memoryStore(initial: PairedHostRecord[] = []) {
  let saved = initial;
  const store: PairedHostStore = {
    load: async () => structuredClone(saved),
    save: async (records) => {
      saved = structuredClone(records);
    },
  };
  return { store, saved: () => saved };
}

async function setup(unreachable: PairingEndpoint["kind"][] = []) {
  const desk = desktop();
  const network = wire(desk.host, unreachable);
  const memory = memoryStore();
  const phone = createPairingController({
    transport: network.transport,
    store: memory.store,
    clientName: "Test Phone",
  });
  const messages: PairedHostMessage[] = [];
  phone.onMessage((_host, message) => messages.push(message));
  const { uri } = await desk.host.createPairingOffer();
  return { desk, network, memory, phone, messages, uri };
}

describe("reading a pairing code", () => {
  it("previews the desktop before anything is sent", async () => {
    const { phone, network, uri } = await setup();
    expect(await phone.scan(`  ${uri}\n`)).toBe(true);
    const { status, preview } = phone.getSnapshot();
    expect(status).toBe("preview");
    expect(preview).toMatchObject({ hostName: "Test Desk", endpointKind: "lan" });
    expect(preview?.fingerprint).toMatch(/^([0-9A-F]{4} ){3}[0-9A-F]{4}$/);
    expect(network.tried).toEqual([]);
  });

  it("refuses junk and expired codes", async () => {
    const { desk, network, memory } = await setup();
    const late = createPairingController({
      transport: network.transport,
      store: memory.store,
      now: () => Date.now() + 61_000,
    });
    const { uri } = await desk.host.createPairingOffer();
    for (const [controller, input] of [
      [late, uri],
      [late, "https://example.invalid/pair"],
    ] as const) {
      expect(await controller.scan(input)).toBe(false);
      expect(controller.getSnapshot().error).toContain("invalid or has expired");
    }
  });

  it("prefers the local network, then the tailnet, then the relay", () => {
    expect(orderEndpoints(endpoints).map((endpoint) => endpoint.kind)).toEqual([
      "lan",
      "tailnet",
      "relay",
    ]);
    expect(orderEndpoints(endpoints, { lanOnly: true }).map((e) => e.kind)).toEqual([
      "lan",
      "tailnet",
    ]);
  });
});

describe("pairing with a desktop", () => {
  it("completes the handshake, shows the same code and carries sealed messages", async () => {
    const { desk, network, memory, phone, messages, uri } = await setup();
    await phone.scan(uri);
    const codes: string[] = [];
    phone.subscribe(() => {
      const { verificationCode } = phone.getSnapshot();
      if (verificationCode) codes.push(verificationCode);
    });
    expect(await phone.confirm()).toBe(true);
    expect(codes[0]).toBe(desk.code());
    expect(phone.getSnapshot()).toMatchObject({
      status: "idle",
      activeHostId: "h_desk",
      hosts: [{ connected: true, endpointKind: "lan" }],
    });
    expect(memory.saved().map((record) => record.hostId)).toEqual(["h_desk"]);
    expect(JSON.stringify(memory.saved())).not.toContain("privateKey");

    await phone.send("h_desk", { kind: "list_sessions" });
    await until(() => messages.length === 1);
    expect(messages[0]).toMatchObject({ kind: "sessions", allowRemoteInput: false });

    const input: PairedClientMessage = { kind: "input", sessionId: "s_1", data: "whoami\r" };
    await phone.send("h_desk", input);
    await until(() => messages.length === 2);
    expect(messages[1]).toMatchObject({ kind: "error" });
    expect(network.received).toEqual([]);

    desk.host.setDevicePermissions(network.clientId(), { allowRemoteInput: true });
    await phone.send("h_desk", input);
    await until(() => network.received.length === 1);
    expect(network.received).toEqual([input]);
    expect(network.wireText.join()).not.toContain("whoami");
  });

  it("falls back to the next address", async () => {
    const { network, phone, uri } = await setup(["lan"]);
    await phone.scan(uri);
    expect(await phone.confirm()).toBe(true);
    expect(network.tried).toEqual(["lan", "tailnet"]);
    expect(phone.getSnapshot().hosts[0]?.endpointKind).toBe("tailnet");
  });

  it("keeps the record but not the channel across a disconnect or restart", async () => {
    const { network, memory, phone, uri } = await setup();
    await phone.scan(uri);
    await phone.confirm();
    network.drop();
    expect(phone.getSnapshot().hosts[0]?.connected).toBe(false);
    expect((await phone.send("h_desk", { kind: "ping" })).ok).toBe(false);

    const restarted = createPairingController({
      transport: network.transport,
      store: memory.store,
    });
    await restarted.load();
    expect(restarted.getSnapshot().hosts).toMatchObject([{ connected: false }]);
  });

  it("is removed on both sides when either side forgets", async () => {
    const first = await setup();
    await first.phone.scan(first.uri);
    await first.phone.confirm();
    await first.phone.forget("h_desk");
    expect(first.desk.host.listPairedDevices()).toEqual([]);
    expect(first.memory.saved()).toEqual([]);

    const second = await setup();
    await second.phone.scan(second.uri);
    await second.phone.confirm();
    second.desk.host.revokeDevice(second.network.clientId());
    await until(() => second.phone.getSnapshot().notice !== undefined);
    expect(second.phone.getSnapshot().hosts).toEqual([]);
    expect(second.memory.saved()).toEqual([]);
  });

  it("stores nothing when the desktop declines", async () => {
    const desk = desktop(() => false);
    const memory = memoryStore();
    const phone = createPairingController({
      transport: wire(desk.host).transport,
      store: memory.store,
    });
    await phone.scan((await desk.host.createPairingOffer()).uri);
    expect(await phone.confirm()).toBe(false);
    expect(phone.getSnapshot().error).toBe("the desktop declined this pairing");
    expect(memory.saved()).toEqual([]);
  });

  it("rejects an answer signed with a different key from the QR code's", async () => {
    const { network, memory, uri } = await setup();
    const impostor = await generateX25519KeyPair();
    const phone = createPairingController({
      store: memory.store,
      transport: {
        ...network.transport,
        async handshake(endpoint, request) {
          const result = await network.transport.handshake(endpoint, request);
          if (!result.ok) return result;
          return {
            ok: true,
            response: { ...(result.response as object), hostPublicKey: impostor.publicKey },
          };
        },
      },
    });
    await phone.scan(uri);
    expect(await phone.confirm()).toBe(false);
    expect(phone.getSnapshot().hosts).toEqual([]);
  });

  it("unpairs again when cancelled while the desktop is still deciding", async () => {
    let accept: (value: boolean) => void = () => {};
    const desk = desktop(
      () =>
        new Promise<boolean>((resolve) => {
          accept = resolve;
        }),
    );
    const network = wire(desk.host);
    const memory = memoryStore();
    const phone = createPairingController({ transport: network.transport, store: memory.store });
    await phone.scan((await desk.host.createPairingOffer()).uri);
    const pairing = phone.confirm();
    await until(() => desk.code() !== "");
    phone.cancel();
    accept(true);
    expect(await pairing).toBe(false);
    expect(desk.host.listPairedDevices()).toEqual([]);
    expect(phone.getSnapshot().hosts).toEqual([]);
  });
});
