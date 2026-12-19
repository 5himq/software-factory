import { createPlacementGuard, createPlacementRegistry } from "@agentrail/residency";
import { expect, it, vi } from "vitest";
import { hostedSinks } from "../src/placement.ts";

const scope = { tenantId: "tenant", teamId: "team" };

function placement(generation: number) {
  return {
    ...scope,
    cellId: "home",
    status: "active" as const,
    region: "west",
    allowedRegions: ["west"],
    generation,
    updatedAt: new Date().toISOString(),
  };
}

it("keeps writing after the tenant's placement generation advances", async () => {
  const registry = createPlacementRegistry();
  registry.set(placement(1));
  const sinks = hostedSinks({
    checker: createPlacementGuard(registry),
    cellId: "home",
    region: "west",
  });
  const write = vi.fn(async () => "written");
  await expect(sinks.call(scope, { sink: "database" }, write)).resolves.toBe("written");

  // The registry only accepts increasing generations, so a move is a normal event.
  registry.set(placement(2));
  await expect(sinks.call(scope, { sink: "database" }, write)).resolves.toBe("written");
  expect(write).toHaveBeenCalledTimes(2);
});
