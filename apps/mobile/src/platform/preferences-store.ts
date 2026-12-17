import * as SecureStore from "expo-secure-store";
import {
  DEFAULT_MOBILE_PREFERENCES,
  deserializeMobilePreferences,
  type MobilePreferences,
  serializeMobilePreferences,
} from "../model/preferences.ts";

const preferencesKey = "agentrail.mobile.preferences";
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export interface MobilePreferencesStorage {
  load(): Promise<MobilePreferences>;
  save(preferences: MobilePreferences): Promise<void>;
}

export function createSecurePreferencesStorage(): MobilePreferencesStorage {
  return {
    async load() {
      try {
        const raw = await SecureStore.getItemAsync(preferencesKey, options);
        return deserializeMobilePreferences(raw);
      } catch {
        return DEFAULT_MOBILE_PREFERENCES;
      }
    },
    async save(preferences) {
      try {
        await SecureStore.setItemAsync(
          preferencesKey,
          serializeMobilePreferences(preferences),
          options,
        );
      } catch {
        // Non-fatal: in-memory preferences remain active for this session.
      }
    },
  };
}
