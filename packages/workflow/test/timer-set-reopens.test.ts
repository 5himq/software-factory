/**
 * A log can hold the same fact twice: a commit replayed into another node, or an event exported and
 * merged back. `timer.set` replaced the timer record every time, so a timer that had already been
 * canceled (its approval was decided) or had already fired came back open. The fold's `open` is the
 * only record of whether a deadline still stands: the coordinator schedules open timers, and
 * `timerFired` acts on whatever the log has, so a reopened timer expires an approval that is already
 * decided or fires a wait a second time.
 */
import type { EventEnvelope } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { foldLog } from "../src/index.ts";
import { reviewer, setup } from "./fixture.ts";

/** The envelope fields a redelivered event needs to look like a later event of the same stream. */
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

describe("timer.set delivered twice", () => {
  it("leaves a timer that was already canceled closed", async () => {
    const t = await setup();
    const runId = await t.submit();
    await t.drain();
    expect((await t.decide(runId, "approve", reviewer)).ok).toBe(true);
    await t.drain();

    const events = (await t.events(runId)) as EventEnvelope[];
    const closed = new Set(
      events
        .filter((e) => e.type === "timer.canceled" || e.type === "timer.fired")
        .map((e) => (e.payload as { timerId: string }).timerId),
    );
    const set = events.find(
      (e) => e.type === "timer.set" && closed.has((e.payload as { timerId: string }).timerId),
    );
    if (!set) throw new Error("missing set in the log");
    const { timerId } = set.payload as { timerId: string };

    const once = foldLog(events).get(runId);

    if (!once) throw new Error("no state for the run");
    expect(once.timers[timerId]?.open).toBe(false);

    const twice = foldLog([...events, redelivered(events, set)]).get(runId);

    if (!twice) throw new Error("no state for the run");
    expect(twice.timers[timerId]?.open).toBe(false);
    // The sequence still advances for the closed id: ids minted later come from it, so a replay
    // that skipped it could mint one an earlier timer already recorded.
    expect(twice.timerSeq).toBe(once.timerSeq + 1);
  }, 60_000);
});
