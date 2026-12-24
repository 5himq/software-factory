import type { Coordinator, WorkItemRequest } from "@agentrail/workflow";
import { describe, expect, it, vi } from "vitest";
import { inputGate, routed } from "../src/up-agents-input.ts";

const request = (repo?: string): WorkItemRequest => ({
  title: "Fix bug",
  ...(repo === undefined ? {} : { repo }),
  source: { type: "factory.web", deliveryId: "d1" },
  requester: { kind: "user", id: "tester", displayName: "Tester" },
  dedupeKey: "web:1",
});

/** A coordinator that records what it is handed. */
function recording() {
  const submitted: WorkItemRequest[] = [];
  return {
    submitted,
    coordinator: {
      submitWorkItem: vi.fn(async (r: WorkItemRequest) => {
        submitted.push(r);
        return { ok: true, value: { workItemId: "w1", runId: "r1", duplicate: false } };
      }),
      estimate: vi.fn(async () => ({ ok: true, value: {} })),
      recordIntake: vi.fn(async () => ({ ok: true, value: undefined })),
      act: vi.fn(async () => ({ ok: true, value: undefined })),
    } as unknown as Coordinator,
  };
}

const engine = { view: async () => null } as unknown as Parameters<typeof routed>[1];

describe("the coordinator a bound repository routes through", () => {
  it("binds an omitted repo and canonicalizes case variants in forge mode", async () => {
    // The forge's project is the factory's only repository: an omitted repo binds to it, and a
    // case variant is canonicalized, because the resolver, the git proxy and the effectors
    // all compare exactly (#94).
    const gate = inputGate();
    gate.open();
    const { coordinator, submitted } = recording();
    const out = routed(coordinator, engine, gate, {
      repo: "acme/tools",
      canonicalize: true,
    });
    expect((await out.submitWorkItem(request())).ok).toBe(true);
    expect(submitted.at(-1)?.repo).toBe("acme/tools");
    expect((await out.submitWorkItem(request("Acme/tools"))).ok).toBe(true);
    expect(submitted.at(-1)?.repo).toBe("acme/tools");
    expect(await out.submitWorkItem(request("acme/other"))).toMatchObject({
      ok: false,
      error: { code: "invalid_repo" },
    });
  });

  it("keeps --local strict: the omitted repo binds, a case variant is refused", async () => {
    const gate = inputGate();
    gate.open();
    const { coordinator, submitted } = recording();
    const out = routed(coordinator, engine, gate, { repo: "local-checkout" });
    expect((await out.submitWorkItem(request())).ok).toBe(true);
    expect(submitted.at(-1)?.repo).toBe("local-checkout");
    expect(await out.submitWorkItem(request("Local-checkout"))).toMatchObject({
      ok: false,
      error: { code: "invalid_repo" },
    });
  });

  it("leaves an unbound factory's repos untouched", async () => {
    const gate = inputGate();
    gate.open();
    const { coordinator, submitted } = recording();
    const out = routed(coordinator, engine, gate);
    expect((await out.submitWorkItem(request("octo/app"))).ok).toBe(true);
    expect(submitted.at(-1)?.repo).toBe("octo/app");
    expect((await out.submitWorkItem(request())).ok).toBe(true);
    expect(submitted.at(-1)?.repo).toBeUndefined();
  });
});
