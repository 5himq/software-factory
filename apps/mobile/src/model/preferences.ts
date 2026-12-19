import { isPlainClosedRecord } from "@agentrail/contracts";
import type { ThemeMode } from "@agentrail/design-tokens";

export type AppearanceMode = "system" | "light" | "dark";

/**
 * Controls how much run detail appears on Lock Screen widgets and Live Activities.
 * Defaults to `"redacted"` per ADR-0031 so run titles stay hidden until explicitly opted in.
 */
export type WidgetPrivacyMode = "redacted" | "standard";

export type MobilePreferences = {
  readonly appearance: AppearanceMode;
  readonly widgetPrivacy: WidgetPrivacyMode;
  readonly appLockEnabled: boolean;
  readonly hapticsEnabled: boolean;
  readonly liveActivityOptIn: boolean;
};

export const DEFAULT_MOBILE_PREFERENCES: MobilePreferences = {
  appearance: "system",
  widgetPrivacy: "redacted",
  appLockEnabled: false,
  hapticsEnabled: true,
  liveActivityOptIn: false,
};

const PREFERENCE_KEYS = [
  "appearance",
  "widgetPrivacy",
  "appLockEnabled",
  "hapticsEnabled",
  "liveActivityOptIn",
] as const;

export function isAppearanceMode(value: unknown): value is AppearanceMode {
  return value === "system" || value === "light" || value === "dark";
}

export function isWidgetPrivacyMode(value: unknown): value is WidgetPrivacyMode {
  return value === "redacted" || value === "standard";
}

/**
 * Strictly parses an untrusted preferences record. Rejects unknown keys,
 * non-plain objects, and invalid field types or enum values.
 */
export function parseMobilePreferences(value: unknown): MobilePreferences | undefined {
  if (!isPlainClosedRecord(value, PREFERENCE_KEYS)) return undefined;
  const { appearance, widgetPrivacy, appLockEnabled, hapticsEnabled, liveActivityOptIn } = value;
  if (
    !isAppearanceMode(appearance) ||
    !isWidgetPrivacyMode(widgetPrivacy) ||
    typeof appLockEnabled !== "boolean" ||
    typeof hapticsEnabled !== "boolean" ||
    typeof liveActivityOptIn !== "boolean"
  ) {
    return undefined;
  }
  return {
    appearance,
    widgetPrivacy,
    appLockEnabled,
    hapticsEnabled,
    liveActivityOptIn,
  };
}

export function mergeMobilePreferences(
  current: MobilePreferences,
  patch: Partial<MobilePreferences>,
): MobilePreferences {
  const candidate: MobilePreferences = {
    appearance: isAppearanceMode(patch.appearance) ? patch.appearance : current.appearance,
    widgetPrivacy: isWidgetPrivacyMode(patch.widgetPrivacy)
      ? patch.widgetPrivacy
      : current.widgetPrivacy,
    appLockEnabled:
      typeof patch.appLockEnabled === "boolean" ? patch.appLockEnabled : current.appLockEnabled,
    hapticsEnabled:
      typeof patch.hapticsEnabled === "boolean" ? patch.hapticsEnabled : current.hapticsEnabled,
    liveActivityOptIn:
      typeof patch.liveActivityOptIn === "boolean"
        ? patch.liveActivityOptIn
        : current.liveActivityOptIn,
  };
  return candidate;
}

export function serializeMobilePreferences(preferences: MobilePreferences): string {
  return JSON.stringify({
    appearance: preferences.appearance,
    widgetPrivacy: preferences.widgetPrivacy,
    appLockEnabled: preferences.appLockEnabled,
    hapticsEnabled: preferences.hapticsEnabled,
    liveActivityOptIn: preferences.liveActivityOptIn,
  });
}

export function deserializeMobilePreferences(raw: string | null | undefined): MobilePreferences {
  if (typeof raw !== "string" || raw.length === 0) return DEFAULT_MOBILE_PREFERENCES;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_MOBILE_PREFERENCES;
  }
  return parseMobilePreferences(parsed) ?? DEFAULT_MOBILE_PREFERENCES;
}

export function resolveAppearanceMode(
  appearance: AppearanceMode,
  systemScheme: "light" | "dark" | null | undefined,
): ThemeMode {
  if (appearance === "light" || appearance === "dark") return appearance;
  return systemScheme === "dark" ? "dark" : "light";
}
