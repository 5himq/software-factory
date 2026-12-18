import { describe, expect, it } from "vitest";
import { PLACEHOLDER, pinInstaller, resolvePin } from "../../deploy/agentrail-get/stage.ts";

const noTags = () => [];
const throwListing = () => {
  throw new Error("git tag failed");
};

describe("stage.ts release pin", () => {
  it("pins an explicit FACTORY_PIN_VERSION, dropping a leading v", () => {
    expect(resolvePin("v0.3.0", noTags)).toBe("0.3.0");
    expect(resolvePin("1.2.3-rc1", noTags)).toBe("1.2.3-rc1");
  });

  it("pins the newest release tag listed when no version is given", () => {
    // listTags supplies tags newest-first; resolvePin takes the first release-shaped one.
    expect(resolvePin(undefined, () => ["v0.3.0", "v0.2.1", "v0.2.0"])).toBe("0.3.0");
    expect(resolvePin("   ", () => ["v2.0.1"])).toBe("2.0.1");
  });

  it("skips non-release and malformed tags instead of aborting staging", () => {
    // A stray tag ahead of the newest release must not pin a nonexistent release or crash.
    expect(resolvePin(undefined, () => ["nightly", "v1.2.3.4", "v0.3.0"])).toBe("0.3.0");
    expect(resolvePin(undefined, () => ["nightly", "latest"])).toBeUndefined();
  });

  it("auto-pins the final release, never a prerelease that git may order first", () => {
    // git's -v:refname can list v1.10.0-rc1 before v1.10.0; the final release must win.
    expect(resolvePin(undefined, () => ["v1.10.0-rc1", "v1.10.0"])).toBe("1.10.0");
    expect(resolvePin(undefined, () => ["v1.10.0", "v1.10.0-rc1"])).toBe("1.10.0");
    // Only a prerelease reachable: skip it for the default installer (falls back to latest).
    expect(resolvePin(undefined, () => ["v1.0.0-rc1"])).toBeUndefined();
    // An operator can still pin a prerelease explicitly.
    expect(resolvePin("v1.0.0-rc1", () => [])).toBe("1.0.0-rc1");
  });

  it("leaves the pin unset when there is no version and no tag, so staging still runs", () => {
    expect(resolvePin(undefined, noTags)).toBeUndefined();
    expect(resolvePin(undefined, throwListing)).toBeUndefined();
  });

  it("rejects a malformed explicit version rather than pinning a nonexistent release", () => {
    expect(() => resolvePin("not-a-version", noTags)).toThrow(/invalid release version/);
    expect(() => resolvePin("0.3", noTags)).toThrow(/invalid release version/);
  });

  it("replaces every placeholder in an installer", () => {
    const text = `a=${PLACEHOLDER}\nb='${PLACEHOLDER}'\n`;
    expect(pinInstaller("install.sh", text, "0.3.0")).toBe("a=0.3.0\nb='0.3.0'\n");
  });

  it("fails closed when the placeholder is missing, so an unpinned installer never ships", () => {
    expect(() => pinInstaller("install.sh", "version=latest\n", "0.3.0")).toThrow(
      /has no __FACTORY_PINNED_VERSION__ to pin/,
    );
  });
});
