/**
 * A log can hold the same fact twice: a commit replayed into another node, or an event exported and
 * merged back. A late `effect.started` put a succeeded effect back in flight and counted another
 * attempt, so the run read a merge that landed as still running. A retry re-requests the effect
 * first, and that request resets the record itself, so nothing legitimate needs this transition.
 */
import type { EventEnvelope } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { foldLog } from "../src/index.ts";
import { reviewer, setup } from "./fixture.ts";

/** The envelope fields a late event needs to look like a later event of the same stream. */
function later(events: readonly EventEnvelope[], event: EventEnvelope): EventEnvelope {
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

describe("effect.started delivered after the effect succeeded", () => {
  it("keeps the success of a merge that landed", async () => {
    const t = await setup();
    const runId = await t.submit();
    await t.drain();
    expect((await t.decide(runId, "approve", reviewer)).ok).toBe(true);
    await t.drain();

    const events = (await t.events(runId)) as EventEnvelope[];
    const succeeded = events.find((e) => e.type === "effect.succeeded");
    if (!succeeded) throw new Error("missing succeeded in the log");
    const { idempotencyKey } = succeeded.payload as { idempotencyKey: string };
    const started = events.find(
      (e) =>
        e.type === "effect.started" &&
        (e.payload as { idempotencyKey: string }).idempotencyKey === idempotencyKey,
    );
    if (!started) throw new Error("missing started in the log");

    const once = foldLog(events).get(runId);

    if (!once) throw new Error("no state for the run");
    expect(once.effects[idempotencyKey]?.status).toBe("succeeded");

    const twice = foldLog([...events, later(events, started)]).get(runId);

    if (!twice) throw new Error("no state for the run");
    expect(twice.effects[idempotencyKey]?.status).toBe("succeeded");
    expect(twice.effects[idempotencyKey]?.starts).toBe(once.effects[idempotencyKey]?.starts);

    // A late start that carries a calendar proof moves nothing either: the entry the succeeded
    // effect recorded is the one its scope was proved against.
    const withCalendar = {
      ...started,
      payload: {
        ...(started.payload as Record<string, unknown>),
        calendar: { scope: {}, evidence: {} },
      },
    } as EventEnvelope;
    const third = foldLog([...events, later(events, withCalendar)]).get(runId);

    if (!third) throw new Error("no state for the run");
    expect(third.effects[idempotencyKey]?.calendar).toBe(once.effects[idempotencyKey]?.calendar);
    expect(third.effects[idempotencyKey]?.calendarStartId).toBe(
      once.effects[idempotencyKey]?.calendarStartId,
    );
  }, 60_000);
});
