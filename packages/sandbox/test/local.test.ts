import { noCapabilities } from "@agentrail/sandbox";
import { createLocalProvider } from "@agentrail/sandbox/local";
import { sandboxConformance } from "@agentrail/sandbox/testkit";
import { describe, expect, it } from "vitest";

sandboxConformance({ describe, it }, "local", createLocalProvider, {
  capabilities: { ...noCapabilities, exposedPorts: true },
  capabilityChecks: {
    exposedPorts: {
      spec: { ports: [34781] },
      async verify(box) {
        expect((await box.expose(34781)).href).toBe("http://127.0.0.1:34781/");
      },
    },
  },
});

it("refuses to start on Windows instead of running commands that cannot work there", async () => {
  await expect(
    createLocalProvider({ platform: "win32" }).create({ ttlMs: 30_000 }),
  ).rejects.toMatchObject({ code: "unsupported", message: expect.stringContaining("Docker") });
});

it("reads at most the requested prefix and refuses oversized listings", async () => {
  const box = await createLocalProvider().create({ ttlMs: 30_000 });
  try {
    const bytes = Uint8Array.from([1, 2, 3, 4]);
    await box.files.write("sample", bytes);
    for (const cap of [0, 1, 3, 4, 5]) {
      expect([...(await box.files.read("sample", cap))]).toEqual([...bytes.slice(0, cap)]);
    }
    await expect(box.files.list(".", 3)).rejects.toMatchObject({ code: "limit" });
    expect(await box.files.list(".", 100)).toEqual(["sample"]);
  } finally {
    await box.destroy();
  }
});

it("exposes only declared preview ports on host loopback", async () => {
  const box = await createLocalProvider().create({ ttlMs: 30_000, ports: [34781] });
  try {
    expect((await box.expose(34781)).href).toBe("http://127.0.0.1:34781/");
    await expect(box.expose(34782)).rejects.toMatchObject({ code: "invalid" });
  } finally {
    await box.destroy();
  }
  await expect(box.expose(34781)).rejects.toMatchObject({ code: "closed" });
});
