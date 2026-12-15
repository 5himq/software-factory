import { describe, expect, it } from "vitest";
import { AD_HOC, machOKind, parseSubmission, signArgs } from "../scripts/sign.ts";

const DEVELOPER_ID = "Developer ID Application: Test Owner (TESTTEAM00)";

function machO(filetype: number): Buffer {
  const head = Buffer.alloc(16);
  head.writeUInt32LE(0xfeedfacf, 0);
  head.writeUInt32LE(filetype, 12);
  return head;
}

describe("signArgs", () => {
  it("hardens and timestamps an executable for a Developer ID, with the JIT entitlements", () => {
    const args = signArgs(DEVELOPER_ID, "/app/bun", { identifier: "co.agentrail.factory" });
    expect(args).toContain("--timestamp");
    expect(args.join(" ")).toContain("--options runtime");
    expect(args.join(" ")).toContain("entitlements.plist");
    expect(args.slice(-3)).toEqual(["--identifier", "co.agentrail.factory", "/app/bun"]);
  });

  it("gives a library no entitlements", () => {
    const args = signArgs(DEVELOPER_ID, "/app/lib.dylib", { library: true });
    expect(args).toContain("--timestamp");
    expect(args).not.toContain("--entitlements");
  });

  it("leaves an ad-hoc signature plain", () => {
    expect(signArgs(AD_HOC, "/app")).toEqual(["--force", "--sign", "-", "/app"]);
  });
});

describe("machOKind", () => {
  it("tells executables, libraries and other files apart", () => {
    expect(machOKind(machO(2))).toBe("executable");
    expect(machOKind(machO(6))).toBe("library");
    expect(machOKind(Buffer.from("#!/bin/sh\necho hello\n"))).toBeUndefined();
    expect(machOKind(Buffer.alloc(3))).toBeUndefined();
  });
});

describe("parseSubmission", () => {
  it("reads notarytool's answer, and treats anything else as no answer", () => {
    expect(parseSubmission('{"id":"test-id","status":"Invalid"}')).toEqual({
      id: "test-id",
      status: "Invalid",
    });
    expect(parseSubmission("Error: HTTP status code: 403")).toBeUndefined();
  });
});
