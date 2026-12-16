import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOBILE_PREFERENCES,
  deserializeMobilePreferences,
  isAppearanceMode,
  isWidgetPrivacyMode,
  mergeMobilePreferences,
  parseMobilePreferences,
  resolveAppearanceMode,
  serializeMobilePreferences,
} from "../src/model/preferences.ts";

describe("mobile preferences model", () => {
  it("defaults widget privacy to redacted per ADR-0031 and appearance to system", () => {
    expect(DEFAULT_MOBILE_PREFERENCES).toEqual({
      appearance: "system",
      widgetPrivacy: "redacted",
      appLockEnabled: false,
      hapticsEnabled: true,
      liveActivityOptIn: false,
    });
  });

  it("validates appearance and widget privacy enum values strictly", () => {
    for (const mode of ["system", "light", "dark"]) {
      expect(isAppearanceMode(mode)).toBe(true);
    }
    for (const invalid of ["auto", "DARK", "", null, undefined, 1]) {
      expect(isAppearanceMode(invalid)).toBe(false);
    }

    expect(isWidgetPrivacyMode("redacted")).toBe(true);
    expect(isWidgetPrivacyMode("standard")).toBe(true);
    for (const invalid of ["full", "public", "none", "", null, 0]) {
      expect(isWidgetPrivacyMode(invalid)).toBe(false);
    }
  });

  it("strictly parses valid preference objects and rejects malformed or extra-key records", () => {
    const valid = {
      appearance: "dark",
      widgetPrivacy: "standard",
      appLockEnabled: true,
      hapticsEnabled: false,
      liveActivityOptIn: true,
    } as const;
    expect(parseMobilePreferences(valid)).toEqual(valid);

    expect(parseMobilePreferences(null)).toBeUndefined();
    expect(parseMobilePreferences("invalid")).toBeUndefined();
    expect(parseMobilePreferences([])).toBeUndefined();
    expect(parseMobilePreferences({ ...valid, extra: true })).toBeUndefined();
    expect(parseMobilePreferences({ ...valid, appearance: "sepia" })).toBeUndefined();
    expect(parseMobilePreferences({ ...valid, widgetPrivacy: "public" })).toBeUndefined();
    expect(parseMobilePreferences({ ...valid, appLockEnabled: "yes" })).toBeUndefined();
    expect(parseMobilePreferences({ appearance: "light" })).toBeUndefined();
  });

  it("round-trips serialized preferences and falls back to redacted defaults on corrupt input", () => {
    const custom = {
      appearance: "light" as const,
      widgetPrivacy: "standard" as const,
      appLockEnabled: true,
      hapticsEnabled: false,
      liveActivityOptIn: true,
    };
    const encoded = serializeMobilePreferences(custom);
    expect(deserializeMobilePreferences(encoded)).toEqual(custom);

    expect(deserializeMobilePreferences(null)).toEqual(DEFAULT_MOBILE_PREFERENCES);
    expect(deserializeMobilePreferences(undefined)).toEqual(DEFAULT_MOBILE_PREFERENCES);
    expect(deserializeMobilePreferences("")).toEqual(DEFAULT_MOBILE_PREFERENCES);
    expect(deserializeMobilePreferences("{not-json")).toEqual(DEFAULT_MOBILE_PREFERENCES);
    expect(deserializeMobilePreferences(JSON.stringify({ appearance: "light" }))).toEqual(
      DEFAULT_MOBILE_PREFERENCES,
    );
  });

  it("merges partial preference updates without losing unrelated settings", () => {
    const updated = mergeMobilePreferences(DEFAULT_MOBILE_PREFERENCES, {
      appearance: "dark",
      appLockEnabled: true,
    });
    expect(updated).toEqual({
      appearance: "dark",
      widgetPrivacy: "redacted",
      appLockEnabled: true,
      hapticsEnabled: true,
      liveActivityOptIn: false,
    });
  });

  it("resolves appearance mode against system light/dark color scheme", () => {
    expect(resolveAppearanceMode("light", "dark")).toBe("light");
    expect(resolveAppearanceMode("dark", "light")).toBe("dark");
    expect(resolveAppearanceMode("system", "dark")).toBe("dark");
    expect(resolveAppearanceMode("system", "light")).toBe("light");
    expect(resolveAppearanceMode("system", null)).toBe("light");
    expect(resolveAppearanceMode("system", undefined)).toBe("light");
  });
});
