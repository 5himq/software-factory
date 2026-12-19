/**
 * The phone's side of desktop pairing (ADR-0031, section 4): read the QR code, run the X25519
 * handshake, keep the paired desktops, and carry sealed messages to and from them. The network and
 * the secure store are injected.
 *
 * Channel keys live only in memory. A desktop paired before the app was restarted is remembered
 * but disconnected, and has to be paired again: the contracts define no reconnect handshake yet.
 *
 * Pure TypeScript: no React Native imports.
 */
import {
  decodePairingQrUri,
  type EncryptedEnvelopeV1,
  isId,
  type PairedHostRecord,
  type PairingEndpoint,
  type PairingHandshakeRequest,
  type PairingQrPayload,
} from "@agentrail/contracts";
import {
  createEncryptedChannel,
  decodePairedHostMessage,
  deriveSessionKeys,
  deriveVerificationCode,
  type EncryptedChannel,
  generateX25519KeyPair,
  type PairedClientMessage,
  type PairedHostMessage,
  pairingCryptoAvailable,
  publicKeyFingerprint,
} from "@agentrail/relay/e2e-pairing";

export type EndpointKind = PairingEndpoint["kind"];

export type PairingSocket = {
  send(envelope: EncryptedEnvelopeV1): void | Promise<void>;
  close(): void;
};

export interface PairingTransport {
  /** Resolves with the desktop's answer, or rejects when this address can't be reached. */
  handshake(
    endpoint: PairingEndpoint,
    request: PairingHandshakeRequest,
  ): Promise<{ ok: true; response: unknown } | { ok: false; error: string }>;
  open(
    endpoint: PairingEndpoint,
    sessionId: string,
    events: { onFrame(frame: unknown): void; onClose(): void },
  ): Promise<PairingSocket>;
}

export interface PairedHostStore {
  load(): Promise<PairedHostRecord[]>;
  save(records: PairedHostRecord[]): Promise<void>;
}

export type PairedHostView = {
  record: PairedHostRecord;
  connected: boolean;
  endpointKind?: EndpointKind;
};

export type PairingPreview = {
  hostId: string;
  hostName: string;
  platform: PairingQrPayload["platform"];
  fingerprint: string;
  endpointKind: EndpointKind;
  expiresAt: string;
};

/** What the session feed shows: everything, the hosted factory, or one desktop's id. */
export type HostSelection = "all" | "hosted" | (string & {});

export type PairingState = {
  status: "idle" | "preview" | "pairing" | "error";
  hosts: PairedHostView[];
  activeHostId: HostSelection;
  preview?: PairingPreview;
  /** Shown while the desktop asks its person to accept; both screens show the same digits. */
  verificationCode?: string;
  error?: string;
  notice?: string;
};

export type PairingControllerOptions = {
  transport: PairingTransport;
  store: PairedHostStore;
  clientName?: string;
  /** True keeps terminal traffic off the relay (ADR-0031, section 6, guideline 4.2.7). */
  lanOnly?: () => boolean;
  now?: () => number;
};

const PREFERENCE: readonly EndpointKind[] = ["lan", "tailnet", "relay"];

/** Local network first, then the tailnet, then the relay. */
export function orderEndpoints(
  endpoints: readonly PairingEndpoint[],
  { lanOnly = false }: { lanOnly?: boolean } = {},
): PairingEndpoint[] {
  return endpoints
    .filter((endpoint) => !lanOnly || endpoint.kind !== "relay")
    .sort((a, b) => PREFERENCE.indexOf(a.kind) - PREFERENCE.indexOf(b.kind));
}

type Connection = {
  channel: EncryptedChannel;
  socket: PairingSocket;
  endpointKind: EndpointKind;
  sending: Promise<unknown>;
};

export function createPairingController(options: PairingControllerOptions) {
  const now = options.now ?? Date.now;
  const connections = new Map<string, Connection>();
  const messageListeners = new Set<(hostId: string, message: PairedHostMessage) => void>();
  const listeners = new Set<() => void>();
  let records: PairedHostRecord[] = [];
  let pending: PairingQrPayload | undefined;
  /** Bumped by scan and cancel, so an abandoned pairing can't finish. */
  let generation = 0;
  let loading: Promise<void> | undefined;
  let state: PairingState = { status: "idle", hosts: [], activeHostId: "all" };

  const views = (): PairedHostView[] =>
    records.map((record) => {
      const connection = connections.get(record.hostId);
      return {
        record,
        connected: connection !== undefined,
        ...(connection ? { endpointKind: connection.endpointKind } : {}),
      };
    });

  function publish(patch: Partial<PairingState> = {}) {
    state = { ...state, ...patch, hosts: views() };
    for (const listener of listeners) listener();
  }

  function settle(patch: Partial<PairingState> & Pick<PairingState, "status">) {
    const { preview: _p, verificationCode: _v, error: _e, notice: _n, ...rest } = state;
    state = { ...rest, ...patch, hosts: views() };
    for (const listener of listeners) listener();
  }

  const failed = (error: string) => {
    pending = undefined;
    settle({ status: "error", error });
    return false;
  };

  async function persist() {
    try {
      await options.store.save(records);
    } catch {
      publish({ notice: "Couldn’t save the paired desktops on this phone." });
    }
  }

  function disconnect(hostId: string) {
    const connection = connections.get(hostId);
    if (!connection) return;
    connections.delete(hostId);
    connection.channel.close();
    connection.socket.close();
    publish();
  }

  async function removeRecord(hostId: string) {
    disconnect(hostId);
    records = records.filter((record) => record.hostId !== hostId);
    publish(state.activeHostId === hostId ? { activeHostId: "all" } : {});
    await persist();
  }

  async function send(
    hostId: string,
    message: PairedClientMessage,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const connection = connections.get(hostId);
    if (!connection) return { ok: false, error: "That desktop isn’t connected." };
    // Sealed and sent in call order: the desktop refuses a sequence number that goes back.
    const sealed = connection.channel.seal(JSON.stringify(message));
    const sent = connection.sending
      .then(() => sealed)
      .then((envelope) => connection.socket.send(envelope));
    connection.sending = sent.catch(() => {});
    try {
      await sent;
      return { ok: true };
    } catch {
      return { ok: false, error: "Couldn’t reach the desktop." };
    }
  }

  async function open(
    endpoints: readonly PairingEndpoint[],
    hostId: string,
    sessionId: string,
    channel: EncryptedChannel,
  ): Promise<Connection | undefined> {
    for (const endpoint of endpoints) {
      let connection: Connection | undefined;
      const current = () => connection !== undefined && connections.get(hostId) === connection;
      /** Frames that arrive before `open` has resolved are held, not lost. */
      const early: unknown[] = [];
      const onFrame = (frame: unknown) => {
        if (!connection) return void early.push(frame);
        void channel
          .open(frame)
          .then((data) => {
            if (!current()) return;
            const message = decodePairedHostMessage(data);
            if (!message) return;
            for (const listener of messageListeners) listener(hostId, message);
            if (message.kind !== "revoked") return;
            void removeRecord(hostId).then(() =>
              publish({ notice: "The desktop removed this phone." }),
            );
          })
          // A frame that doesn't authenticate is dropped: it can't have come from the desktop.
          .catch(() => {});
      };
      try {
        const socket = await options.transport.open(endpoint, sessionId, {
          onFrame,
          onClose() {
            if (current()) disconnect(hostId);
          },
        });
        connection = { channel, socket, endpointKind: endpoint.kind, sending: Promise.resolve() };
        connections.set(hostId, connection);
        for (const frame of early) onFrame(frame);
        return connection;
      } catch {
        // Try the next address.
      }
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onMessage(listener: (hostId: string, message: PairedHostMessage) => void) {
      messageListeners.add(listener);
      return () => void messageListeners.delete(listener);
    },

    load(): Promise<void> {
      loading ??= options.store.load().then(
        (stored) => {
          const known = new Set(records.map((record) => record.hostId));
          records = [...records, ...stored.filter((record) => !known.has(record.hostId))];
          publish();
        },
        () => {
          loading = undefined;
          publish({ notice: "Couldn’t read the paired desktops on this phone." });
        },
      );
      return loading;
    },

    /** Takes a scanned or pasted code. Nothing is sent until `confirm`. */
    async scan(uri: string): Promise<boolean> {
      const run = ++generation;
      const payload = decodePairingQrUri(uri.trim(), now());
      if (!payload || payload.hostId === "all" || payload.hostId === "hosted") {
        return failed("This code is invalid or has expired. Show a new one on your desktop.");
      }
      if (!pairingCryptoAvailable()) {
        return failed("This build can’t pair yet: it has no secure cryptography provider.");
      }
      const [best] = orderEndpoints(payload.endpoints, { lanOnly: options.lanOnly?.() ?? false });
      if (!best) return failed("This desktop offers only the relay, and local-only mode is on.");
      const fingerprint = await publicKeyFingerprint(payload.hostPublicKey);
      if (run !== generation) return false;
      pending = payload;
      settle({
        status: "preview",
        preview: {
          hostId: payload.hostId,
          hostName: payload.hostName,
          platform: payload.platform,
          fingerprint,
          endpointKind: best.kind,
          expiresAt: payload.expiresAt,
        },
      });
      return true;
    },

    cancel() {
      generation++;
      pending = undefined;
      settle({ status: "idle" });
    },

    async confirm(): Promise<boolean> {
      const payload = pending;
      if (!payload || state.status !== "preview") return false;
      pending = undefined;
      const run = ++generation;
      if (Date.parse(payload.expiresAt) <= now()) {
        return failed("The code expired. Show a new one on your desktop.");
      }
      try {
        const keys = await generateX25519KeyPair();
        const keyInput = {
          localPrivateKey: keys.privateKey,
          remotePublicKey: payload.hostPublicKey,
          pairingNonce: payload.pairingNonce,
          hostId: payload.hostId,
          hostPublicKey: payload.hostPublicKey,
          clientPublicKey: keys.publicKey,
        };
        const verificationCode = await deriveVerificationCode(keyInput);
        const sessionKeys = await deriveSessionKeys({ ...keyInput, role: "client" });
        keys.privateKey.fill(0);
        if (run !== generation) return false;
        publish({ status: "pairing", verificationCode });

        const endpoints = orderEndpoints(payload.endpoints, {
          lanOnly: options.lanOnly?.() ?? false,
        });
        const request: PairingHandshakeRequest = {
          v: 1,
          hostId: payload.hostId,
          pairingNonce: payload.pairingNonce,
          clientPublicKey: keys.publicKey,
          ...(options.clientName ? { clientName: options.clientName } : {}),
        };
        let response: unknown;
        let reached: PairingEndpoint | undefined;
        for (const endpoint of endpoints) {
          if (run !== generation) return false;
          let outcome: Awaited<ReturnType<PairingTransport["handshake"]>>;
          try {
            outcome = await options.transport.handshake(endpoint, request);
          } catch {
            continue;
          }
          // The desktop answered, so the code is used up: no point trying another address.
          if (!outcome.ok) return run === generation ? failed(outcome.error) : false;
          response = outcome.response;
          reached = endpoint;
          break;
        }
        if (!reached) {
          return run === generation ? failed("Couldn’t reach the desktop on any address.") : false;
        }
        const answer = response as {
          v?: unknown;
          hostId?: unknown;
          hostPublicKey?: unknown;
          sessionId?: unknown;
        } | null;
        // The key must be the one in the QR code, whatever the network says.
        if (
          answer?.v !== 1 ||
          answer.hostId !== payload.hostId ||
          answer.hostPublicKey !== payload.hostPublicKey ||
          !isId(answer.sessionId)
        ) {
          return run === generation ? failed("The desktop’s answer didn’t match its code.") : false;
        }
        const channel = createEncryptedChannel({ sessionId: answer.sessionId, ...sessionKeys });
        disconnect(payload.hostId);
        const connection = await open(
          [reached, ...endpoints.filter((endpoint) => endpoint !== reached)],
          payload.hostId,
          answer.sessionId,
          channel,
        );
        if (run !== generation) {
          // Cancelled while the desktop was accepting: ask it to forget us.
          if (connection) {
            await send(payload.hostId, { kind: "unpair" });
            disconnect(payload.hostId);
          }
          return false;
        }
        const stamp = new Date(now()).toISOString();
        const record: PairedHostRecord = {
          hostId: payload.hostId,
          hostName: payload.hostName,
          platform: payload.platform,
          hostPublicKey: payload.hostPublicKey,
          endpoints: payload.endpoints,
          clientPublicKey: keys.publicKey,
          pairedAt: stamp,
          lastSeenAt: stamp,
        };
        records = [...records.filter((other) => other.hostId !== record.hostId), record];
        settle({
          status: "idle",
          activeHostId: record.hostId,
          ...(connection ? {} : { notice: "Paired, but the desktop can’t be reached right now." }),
        });
        await persist();
        return connection !== undefined;
      } catch {
        return run === generation
          ? failed("Pairing failed. Show a new code and try again.")
          : false;
      }
    },

    setActiveHost(activeHostId: HostSelection) {
      publish({ activeHostId });
    },

    send,
    disconnect,

    disconnectAll() {
      for (const hostId of [...connections.keys()]) disconnect(hostId);
    },

    /** Forgets a desktop, telling it so first when it can be reached. */
    async forget(hostId: string): Promise<void> {
      const told = connections.has(hostId) && (await send(hostId, { kind: "unpair" })).ok;
      await removeRecord(hostId);
      if (!told) publish({ notice: "Also remove this phone on the desktop." });
    },
  };
}

export type PairingController = ReturnType<typeof createPairingController>;
