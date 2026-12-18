import { describe, expect, it } from "vitest";
import { PLACEHOLDER, pinInstaller, resolvePin } from "../../deploy/agentrail-get/stage.ts";

const throwNoTag = () => {
  throw new Error("no matching tag");
};

describe("stage.ts release pin", () => {
  it("pins an explicit FACTORY_PIN_VERSION, dropping a leading v", () => {
    expect(resolvePin("v0.3.0", throwNoTag)).toBe("0.3.0");
    expect(resolvePin("1.2.3-rc1", throwNoTag)).toBe("1.2.3-rc1");
  });

  it("uses the described release tag when no version is given", () => {
    expect(resolvePin(undefined, () => "v0.3.0\n")).toBe("0.3.0");
    expect(resolvePin("   ", () => "v2.0.1")).toBe("2.0.1");
  });

  it("leaves the pin unset when there is no version and no tag, so staging still runs", () => {
    expect(resolvePin(undefined, throwNoTag)).toBeUndefined();
    expect(resolvePin(undefined, () => "")).toBeUndefined();
  });

  it("rejects a malformed version rather than pinning a nonexistent release", () => {
    expect(() => resolvePin("not-a-version", throwNoTag)).toThrow(/invalid release version/);
    expect(() => resolvePin("0.3", throwNoTag)).toThrow(/invalid release version/);
    // A non-release tag that slipped through would also be rejected, not pinned.
    expect(() => resolvePin(undefined, () => "nightly")).toThrow(/invalid release version/);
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
