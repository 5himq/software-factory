/**
 * The app's one pairing controller and its React hook. Two things a real pairing needs are not in
 * this build, and both are injected here when they arrive:
 *
 * - A transport. The desktop daemon doesn't listen on the network yet.
 * - A QR scanner. The app has no camera module, so codes are pasted.
 *
 * React Native also lacks WebCrypto, so a provider has to be installed before pairing can run on a
 * device; the controller says so when it is missing.
 */
import { useEffect, useSyncExternalStore } from "react";
import { createPairingController, type PairingTransport } from "./controller.ts";
import type { QrScanner } from "./QrPairSheet.tsx";
import { createSecurePairedHostStore } from "./secure-store.ts";

const NO_TRANSPORT =
  "This build can’t connect to a desktop yet: the network transport isn’t included.";

const unavailableTransport: PairingTransport = {
  handshake: async () => ({ ok: false, error: NO_TRANSPORT }),
  open: async () => {
    throw new Error(NO_TRANSPORT);
  },
};

export const pairingTransportAvailable: boolean = false;
export const qrScanner: QrScanner | undefined = undefined;

let lanOnly = false;
export const getLanOnly = () => lanOnly;
export function setLanOnly(value: boolean) {
  lanOnly = value;
}

export const pairing = createPairingController({
  transport: unavailableTransport,
  store: createSecurePairedHostStore(),
  clientName: "AgentRail mobile",
  lanOnly: getLanOnly,
});

export function usePairing() {
  useEffect(() => {
    void pairing.load();
  }, []);
  const state = useSyncExternalStore(pairing.subscribe, pairing.getSnapshot, pairing.getSnapshot);
  return { state, controller: pairing };
}
