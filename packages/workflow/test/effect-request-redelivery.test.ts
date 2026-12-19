/**
 * A log can hold the same fact twice: a commit replayed into another node, or an event exported
 * and merged back. A redelivered `effect.requested` used to replace the effect record, so an
 * effect that had already succeeded went back to `requested` and lost its result; the run then
 * read a merge that landed as still pending. A retry after a failure re-requests the same key on
 * purpose, so the fold protects only the succeeded state.
 */
import type { EventEnvelope } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { foldLog } from "../src/index.ts";
import { reviewer, setup } from "./fixture.ts";

/** The envelope fields a redelivery needs to look like a later event of the same stream. */
function redelivered(events: readonly EventEnvelope[], event: EventEnvelope): EventEnvelope {
  const last = events.at(-1);
  if (!last) throw new Error("the run wrote no events");
  const at = Date.parse(last.occurredAt) + 1000;
  return {
    ...event,
    id: `${last.node}:${last.seq + 1}` as EventEnvelope["id"],
    seq: last.seq + 1,
    hlc: `${String(at).padStart(16, "0")}-0000000000-${last.node}`,
    occurredAt: new Date(at).toISOString(),
  };
}

describe("effect.requested delivered twice", () => {
  it("keeps the result of an effect that already succeeded", async () => {
    const t = await setup();
    const runId = await t.submit();
    await t.drain();
    expect((await t.decide(runId, "approve", reviewer)).ok).toBe(true);
    await t.drain();

    const events = (await t.events(runId)) as EventEnvelope[];
    const succeeded = events.find((e) => e.type === "effect.succeeded");
    if (!succeeded) throw new Error("missing succeeded in the log");
    const key = (succeeded.payload as { idempotencyKey: string }).idempotencyKey;
    const requested = events.find(
      (e) =>
        e.type === "effect.requested" &&
        (e.payload as { idempotencyKey: string }).idempotencyKey === key,
    );
    if (!requested) throw new Error("missing requested in the log");

    const once = foldLog(events).get(runId);

    if (!once) throw new Error("no state for the run");
    expect(once.effects[key]?.status).toBe("succeeded");

    const twice = foldLog([...events, redelivered(events, requested)]).get(runId);

    if (!twice) throw new Error("no state for the run");
    expect(twice.effects[key]?.status).toBe("succeeded");
    expect(twice.effects[key]?.tries).toBe(once.effects[key]?.tries);
    expect(twice.effects[key]?.result).toEqual(once.effects[key]?.result);
  }, 60_000);
});
