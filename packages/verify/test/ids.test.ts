import { validate } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { passKeyOf, verifyRunIdFor, workItemIdFor } from "../src/index.ts";

describe("verify identity rules", () => {
  it("reads 128-bit pass keys, and never matches a legacy 48-bit key against one", () => {
    const full = "0123456789abcdef".repeat(2);
    expect(passKeyOf(`r_abc.p1.${full}-1a2b3c4d`)).toBe(full);
    const legacy = passKeyOf(`r_abc.p1.${full.slice(0, 12)}-1a2b3c4d`);
    expect(legacy).toBe(full.slice(0, 12));
    // A legacy key is a prefix of the full one, but the two are never equal.
    expect(full.startsWith(legacy as string)).toBe(true);
    expect(legacy).not.toBe(full);
    expect(passKeyOf("r_abc.p1")).toBeUndefined();
    expect(passKeyOf(`r_abc.p1.${full.slice(0, 16)}-1a2b3c4d`)).toBeUndefined();
  });

  it("gives the same ids for the same pull request, whatever the case", async () => {
    const a = await verifyRunIdFor("github.com", "Acme/Web", 913);
    const b = await verifyRunIdFor("GitHub.com", "acme/web", 913);
    expect(a).toBe(b);
    expect(a).toMatch(/^r_[0-9a-f]{32}$/);
    expect((await workItemIdFor("github.com", "acme/web", 913)).slice(2)).toBe(a.slice(2));
  });

  it("gives different ids for different pull requests and hosts", async () => {
    const ids = await Promise.all([
      verifyRunIdFor("github.com", "acme/web", 913),
      verifyRunIdFor("github.com", "acme/web", 914),
      verifyRunIdFor("github.example.com", "acme/web", 913),
    ]);
    expect(new Set(ids).size).toBe(3);
  });

  it("gives each open period its own run, and keeps the first period's id (VER-05)", async () => {
    const first = await verifyRunIdFor("github.com", "acme/web", 913);
    expect(await verifyRunIdFor("github.com", "acme/web", 913, 0)).toBe(first);
    // The documented rule, written out: r_ + 32 hex of sha256("<host>/<owner>/<name>#<n>@<k>").
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode("github.com/acme/web#913@1"),
    );
    const hex = [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const reopened = await verifyRunIdFor("GitHub.com", "Acme/Web", 913, 1);
    expect(reopened).toBe(`r_${hex.slice(0, 32)}`);
    expect(
      new Set([first, reopened, await verifyRunIdFor("github.com", "acme/web", 913, 2)]).size,
    ).toBe(3);
    await expect(verifyRunIdFor("github.com", "acme/web", 913, -1)).rejects.toThrow(RangeError);
  });

  it("produces ids the schemas accept", async () => {
    const runId = await verifyRunIdFor("github.com", "acme/web", 1);
    const event = {
      id: "local:1",
      node: "local",
      seq: 1,
      hlc: "001795424420000:0000:local",
      stream: `run:${runId}`,
      occurredAt: "2026-11-24T00:00:00.000Z",
      actor: { kind: "system", component: "verifier" },
      type: "run.status_changed",
      typeVersion: 1,
      payload: { runId, from: "queued", to: "verifying", reason: "start" },
    };
    const result = validate("Event", event);
    if (!result.ok) console.error(JSON.stringify(result));
    expect(result.ok).toBe(true);
  });
});
