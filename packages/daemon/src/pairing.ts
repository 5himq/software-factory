/**
 * The desktop's side of phone pairing (ADR-0031, section 4): one-time QR offers, the handshake,
 * the list of paired phones and what each may do.
 *
 * A phone starts read-only. It can list and watch sessions; typing, prompts, interrupts, resizing
 * and runner upgrades need `allowRemoteInput`, which only the desktop can switch on, per phone.
 * This module listens on no network: the caller carries the messages.
 */
import { join } from "node:path";
import {
  type DaemonPtySessionView,
  type EncryptedEnvelopeV1,
  encodePairingQrUri,
  isBoundedText,
  isId,
  PAIRING_TTL_MS,
  type PairedHostRecord,
  type PairingEndpoint,
  type PairingHandshakeResponse,
  type PairingQrPayload,
  type PtyServerFrame,
  parsePairingHandshakeRequest,
} from "@agentrail/contracts";
import {
  createEncryptedChannel,
  decodePairedClientMessage,
  deriveSessionKeys,
  deriveVerificationCode,
  type EncryptedChannel,
  generateX25519KeyPair,
  type PairedClientMessage,
  type PairedHostMessage,
  type PairedRunnerView,
  type PairingResult,
  randomBase64Url,
  randomHex,
  sha256Hex,
} from "@agentrail/relay/e2e-pairing";
import { ensurePrivateDir, readPrivateJson, writePrivateFile } from "./private-files.ts";

/** Scrollback sent on attach. A phone keeps 2,000 lines, and a frame has to fit a relay. */
const SNAPSHOT_CHARS = 128 * 1024;
const OUTPUT_CHARS = 64 * 1024;

export type PairingConfirmation = {
  clientId: string;
  /** Chosen by the phone, so show it as a label, never as proof of who it is. */
  clientName?: string;
  /** The desktop shows this and the person checks it against the phone's. */
  verificationCode: string;
};

export type PairingHostOptions = {
  hostId: string;
  hostName: string;
  platform: PairingQrPayload["platform"];
  endpoints: PairingEndpoint[];
  stateDir: string;
  /**
   * Asks the person at the desktop to accept this phone. The one-time secret travels with the
   * request, so without this check whoever sees it first could pair in the phone's place.
   */
  confirmPairing: (request: PairingConfirmation) => boolean | Promise<boolean>;
  now?: () => number;
};

export type PairedDevice = {
  clientId: string;
  clientName?: string;
  allowRemoteInput: boolean;
  record: PairedHostRecord;
  /** A live encrypted session exists in this process. */
  connected: boolean;
};

/** What a link needs of the terminal manager. `PtyManager` is one. */
export type PairedTerminals = {
  list(): DaemonPtySessionView[];
  connect(listener: (frame: PtyServerFrame) => void): {
    handle(frame: unknown): void;
    close(): void;
  };
};

/**
 * The headless runners a phone may upgrade. The phone only names one: wire `upgrade` to run
 * `remoteUpgradeCommand` for that host with no shell, so no text from the phone reaches a command.
 */
export type RunnerUpgrades = {
  list(): PairedRunnerView[];
  upgrade(runnerId: string): Promise<PairingResult<null>>;
};

export type DeviceLinkOptions = {
  pty: PairedTerminals;
  /** Carries one sealed envelope to the phone. */
  send: (envelope: EncryptedEnvelopeV1) => void;
  runners?: RunnerUpgrades;
};

export interface DeviceLink {
  /** One sealed envelope from the phone. */
  receive(envelope: unknown): Promise<PairingResult<null>>;
  close(): void;
}

export interface PairingHost {
  /** A new QR code. Only the latest one works, once, for a minute. */
  createPairingOffer(now?: number): Promise<{ payload: PairingQrPayload; uri: string }>;
  completeHandshake(
    request: unknown,
    now?: number,
  ): Promise<
    PairingResult<{
      clientId: string;
      response: PairingHandshakeResponse;
      channel: EncryptedChannel;
      verificationCode: string;
    }>
  >;
  /** Serves one phone's messages over the channel its handshake made. */
  connectDevice(clientId: string, options: DeviceLinkOptions): PairingResult<DeviceLink>;
  listPairedDevices(): PairedDevice[];
  setDevicePermissions(
    clientId: string,
    permissions: { allowRemoteInput: boolean },
  ): PairingResult<PairedDevice>;
  /** Forgets the phone and ends its session at once. */
  revokeDevice(clientId: string): PairingResult<null>;
}

type StoredDevice = Omit<PairedDevice, "connected">;

type Live = {
  channel: EncryptedChannel;
  push?: (message: PairedHostMessage) => Promise<void>;
  end?: () => void;
};

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const done: { ok: true; value: null } = { ok: true, value: null };

function restoreDevice(value: unknown): StoredDevice | undefined {
  if (!value || typeof value !== "object") return;
  const { clientId, clientName, allowRemoteInput, record } = value as Partial<StoredDevice>;
  if (!isId(clientId) || !record || typeof record !== "object") return;
  for (const key of ["hostId", "clientPublicKey", "pairedAt", "lastSeenAt"] as const) {
    if (typeof record[key] !== "string") return;
  }
  return {
    clientId,
    ...(isBoundedText(clientName, 120) ? { clientName } : {}),
    allowRemoteInput: allowRemoteInput === true,
    record,
  };
}

/** The end of the scrollback, starting on a whole line where there is one. */
function tail(text: string): string {
  if (text.length <= SNAPSHOT_CHARS) return text;
  let cut = text.length - SNAPSHOT_CHARS;
  const newline = text.indexOf("\n", cut);
  if (newline !== -1) cut = newline + 1;
  else if ((text.charCodeAt(cut) & 0xfc00) === 0xdc00) cut++;
  return text.slice(cut);
}

/** A frame as one or more frames small enough to seal and relay. */
function sized(frame: PtyServerFrame): PtyServerFrame[] {
  if (frame.kind === "snapshot") return [{ ...frame, data: tail(frame.data) }];
  if (frame.kind !== "output" || frame.data.length <= OUTPUT_CHARS) return [frame];
  const parts: PtyServerFrame[] = [];
  for (let at = 0; at < frame.data.length; ) {
    let end = Math.min(frame.data.length, at + OUTPUT_CHARS);
    if (end < frame.data.length && (frame.data.charCodeAt(end - 1) & 0xfc00) === 0xd800) end++;
    parts.push({ ...frame, data: frame.data.slice(at, end) });
    at = end;
  }
  return parts;
}

export function createPairingHost(options: PairingHostOptions): PairingHost {
  const { hostId, hostName, platform, stateDir } = options;
  const now = options.now ?? Date.now;
  const path = join(stateDir, "paired-devices.json");
  ensurePrivateDir(stateDir);

  const devices = new Map<string, StoredDevice>();
  const live = new Map<string, Live>();
  const stored = readPrivateJson(path) as { devices?: unknown } | null | undefined;
  for (const entry of Array.isArray(stored?.devices) ? stored.devices : []) {
    const device = restoreDevice(entry);
    if (device) devices.set(device.clientId, device);
  }

  type Offer = { nonce: string; publicKey: string; privateKey: Uint8Array; expiresMs: number };
  let offer: Offer | undefined;

  function save(): PairingResult<null> {
    try {
      const data = { v: 1, devices: [...devices.values()] };
      writePrivateFile(path, `${JSON.stringify(data, null, 2)}\n`);
      return done;
    } catch {
      return fail("could not save the paired devices");
    }
  }

  const view = (device: StoredDevice): PairedDevice => ({
    ...structuredClone(device),
    connected: live.has(device.clientId),
  });

  function disconnect(clientId: string) {
    const session = live.get(clientId);
    if (!session) return;
    live.delete(clientId);
    session.end?.();
    session.channel.close();
  }

  function revokeDevice(clientId: string): PairingResult<null> {
    if (!devices.delete(clientId)) return fail("no such device");
    const session = live.get(clientId);
    live.delete(clientId);
    if (session) {
      session.end?.();
      // Tell the phone, then drop the keys.
      const told = session.push?.({ kind: "revoked" }) ?? Promise.resolve();
      void told.finally(() => session.channel.close());
    }
    const saved = save();
    return saved.ok ? done : fail("revoked until the daemon restarts: the file could not be saved");
  }

  return {
    async createPairingOffer(at = now()) {
      const { publicKey, privateKey } = await generateX25519KeyPair();
      const nonce = randomBase64Url(32);
      const payload: PairingQrPayload = {
        v: 1,
        hostId,
        hostName,
        platform,
        hostPublicKey: publicKey,
        pairingNonce: nonce,
        endpoints: options.endpoints.map((endpoint) => ({ ...endpoint })),
        expiresAt: new Date(at + PAIRING_TTL_MS).toISOString(),
      };
      const uri = encodePairingQrUri(payload);
      offer = { nonce, publicKey, privateKey, expiresMs: at + PAIRING_TTL_MS };
      return { payload, uri };
    },

    async completeHandshake(input, at = now()) {
      const request = parsePairingHandshakeRequest(input);
      if (!request) return fail("invalid pairing request");
      const current = offer;
      if (!current || request.hostId !== hostId || request.pairingNonce !== current.nonce) {
        return fail("this pairing code is unknown or already used");
      }
      // Used up before anything is awaited, so two requests can't both take it.
      offer = undefined;
      if (at >= current.expiresMs) return fail("this pairing code has expired");

      const { clientPublicKey, clientName, pairingNonce } = request;
      const keyInput = {
        localPrivateKey: current.privateKey,
        remotePublicKey: clientPublicKey,
        pairingNonce,
        hostId,
        hostPublicKey: current.publicKey,
        clientPublicKey,
      };
      const clientId = `c_${(await sha256Hex(clientPublicKey)).slice(0, 32)}`;
      let keys: Awaited<ReturnType<typeof deriveSessionKeys>>;
      let verificationCode: string;
      try {
        keys = await deriveSessionKeys({ ...keyInput, role: "host" });
        verificationCode = await deriveVerificationCode(keyInput);
      } catch {
        return fail("invalid pairing request");
      }
      current.privateKey.fill(0);

      let accepted = false;
      try {
        accepted =
          (await options.confirmPairing({
            clientId,
            verificationCode,
            ...(clientName === undefined ? {} : { clientName }),
          })) === true;
      } catch {
        // A prompt that failed is a refusal.
      }
      if (!accepted) return fail("the desktop declined this pairing");

      const stamp = new Date(now()).toISOString();
      const device: StoredDevice = {
        clientId,
        ...(clientName === undefined ? {} : { clientName }),
        allowRemoteInput: false,
        record: {
          hostId,
          hostName,
          platform,
          hostPublicKey: current.publicKey,
          endpoints: options.endpoints.map((endpoint) => ({ ...endpoint })),
          clientPublicKey,
          pairedAt: stamp,
          lastSeenAt: stamp,
        },
      };
      disconnect(clientId);
      const previous = devices.get(clientId);
      devices.set(clientId, device);
      const saved = save();
      if (!saved.ok) {
        if (previous) devices.set(clientId, previous);
        else devices.delete(clientId);
        return saved;
      }
      const sessionId = `ps_${randomHex(16)}`;
      const channel = createEncryptedChannel({ sessionId, ...keys });
      live.set(clientId, { channel });
      return {
        ok: true,
        value: {
          clientId,
          response: { v: 1, hostId, hostPublicKey: current.publicKey, sessionId },
          channel,
          verificationCode,
        },
      };
    },

    connectDevice(clientId, link) {
      const device = devices.get(clientId);
      const session = live.get(clientId);
      if (!device || !session) return fail("this phone has no live session; pair it again");
      // One link per session: a new one replaces the old.
      session.end?.();
      const { channel } = session;
      const current = () => live.get(clientId) === session;
      let closed = false;
      let sending: Promise<unknown> = Promise.resolve();

      function push(message: PairedHostMessage): Promise<void> {
        // Sealed in call order, so envelopes leave in the order of their sequence numbers.
        const sealed = channel.seal(JSON.stringify(message));
        const sent = sending
          .then(() => sealed)
          .then((envelope) => link.send(envelope))
          .catch(() => {});
        sending = sent;
        return sent;
      }

      const connection = link.pty.connect((frame) => {
        if (closed || !current()) return;
        for (const part of sized(frame)) void push(part);
      });

      function upgrade(runnerId: string) {
        const report = (error?: string) =>
          void push({
            kind: "upgrade_result",
            runnerId,
            ok: error === undefined,
            ...(error === undefined ? {} : { error }),
          });
        const { runners } = link;
        if (!runners?.list().some((runner) => runner.id === runnerId)) {
          return report("this desktop can't upgrade that runner");
        }
        // It can take minutes, so it doesn't hold up the messages behind it.
        void runners.upgrade(runnerId).then(
          (result) => report(result.ok ? undefined : result.error),
          () => report("the upgrade could not be started"),
        );
      }

      function apply(message: PairedClientMessage) {
        switch (message.kind) {
          case "list_sessions":
            void push({
              kind: "sessions",
              sessions: link.pty.list(),
              runners: link.runners?.list() ?? [],
              allowRemoteInput: devices.get(clientId)?.allowRemoteInput === true,
            });
            return;
          case "unpair":
            revokeDevice(clientId);
            return;
          case "attach":
          case "detach":
          case "ping":
            connection.handle(message);
            return;
        }
        // Everything else changes something on this computer.
        if (devices.get(clientId)?.allowRemoteInput !== true) {
          void push({
            kind: "error",
            ...("sessionId" in message ? { sessionId: message.sessionId } : {}),
            message: "This phone is read-only. Allow remote input for it on the desktop.",
          });
          return;
        }
        if (message.kind === "upgrade_runner") upgrade(message.runnerId);
        else connection.handle(message);
      }

      function end() {
        closed = true;
        connection.close();
      }
      session.push = push;
      session.end = end;

      let receiving: Promise<unknown> = Promise.resolve();
      return {
        ok: true,
        value: {
          receive(envelope) {
            const result = receiving.then(async (): Promise<PairingResult<null>> => {
              if (closed || !current()) return fail("the session has ended");
              let data: Uint8Array;
              try {
                data = await channel.open(envelope);
              } catch (error) {
                return fail((error as Error).message);
              }
              // It may have been revoked while the frame was being opened.
              if (closed || !current()) return fail("the session has ended");
              const message = decodePairedClientMessage(data);
              if (!message) return fail("invalid message");
              apply(message);
              return done;
            });
            receiving = result.catch(() => {});
            return result;
          },
          close: end,
        },
      };
    },

    listPairedDevices: () => [...devices.values()].map(view),

    setDevicePermissions(clientId, permissions) {
      const device = devices.get(clientId);
      if (!device) return fail("no such device");
      const allowRemoteInput = permissions.allowRemoteInput === true;
      devices.set(clientId, { ...device, allowRemoteInput });
      const saved = save();
      // Failing to save must never leave a phone with more than it had.
      if (!saved.ok && allowRemoteInput) {
        devices.set(clientId, device);
        return saved;
      }
      void live.get(clientId)?.push?.({ kind: "permissions", allowRemoteInput });
      return saved.ok ? { ok: true, value: view({ ...device, allowRemoteInput }) } : saved;
    },

    revokeDevice,
  };
}
