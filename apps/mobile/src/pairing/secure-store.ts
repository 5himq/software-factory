/** Paired desktops in the Keychain or Keystore, on this device only. No channel keys are kept. */
import type { PairedHostRecord } from "@agentrail/contracts";
import * as SecureStore from "expo-secure-store";
import type { PairedHostStore } from "./controller.ts";

const indexKey = "agentrail.mobile.pairing.index";
const hostKey = (hostId: string) => `agentrail.mobile.pairing.host.${hostId}`;
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

async function readJson(key: string): Promise<unknown> {
  const raw = await SecureStore.getItemAsync(key, options);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

async function readIndex(): Promise<string[]> {
  const value = await readJson(indexKey);
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

/** One entry per desktop, since a single secure-store value has a size limit. */
export function createSecurePairedHostStore(): PairedHostStore {
  return {
    async load() {
      const records: PairedHostRecord[] = [];
      for (const hostId of await readIndex()) {
        const value = (await readJson(hostKey(hostId))) as PairedHostRecord | undefined;
        if (value?.hostId === hostId && Array.isArray(value.endpoints)) records.push(value);
      }
      return records;
    },
    async save(records) {
      const kept = new Set(records.map((record) => record.hostId));
      const before = await readIndex();
      for (const record of records) {
        await SecureStore.setItemAsync(hostKey(record.hostId), JSON.stringify(record), options);
      }
      await SecureStore.setItemAsync(indexKey, JSON.stringify([...kept]), options);
      for (const hostId of before) {
        if (!kept.has(hostId)) await SecureStore.deleteItemAsync(hostKey(hostId), options);
      }
    },
  };
}
