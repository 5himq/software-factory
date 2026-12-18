/**
 * An approval's expiry timer fires, and the cancel of that timer is a separate event: a log can
 * hold the expiry of an approval that was decided before the cancel landed, and an expiry
 * delivered late overwrote a satisfied approval, so the run forgot the decision it already had.
 * An expiry only closes an approval that is still waiting.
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

describe("approval.expired delivered after the decision", () => {
  it("keeps an approval that was already satisfied", async () => {
    const t = await setup();
    const runId = await t.submit();
    await t.drain();
    const decision = await t.decide(runId, "approve", reviewer);
    expect(decision.ok).toBe(true);
    await t.drain();

    const events = (await t.events(runId)) as EventEnvelope[];
    const satisfied = events.find((e) => e.type === "approval.satisfied");
    if (!satisfied) throw new Error("missing satisfied in the log");
    const { approvalId } = satisfied.payload as { approvalId: string };

    const once = foldLog(events).get(runId);

    if (!once) throw new Error("no state for the run");
    expect(once.approvals[approvalId]?.status).toBe("satisfied");

    const expired = later(events, {
      ...satisfied,
      type: "approval.expired",
      payload: { runId, approvalId, outcome: "expired" },
    } as EventEnvelope);
    const twice = foldLog([...events, expired]).get(runId);
    if (!twice) throw new Error("no state for the run");
    expect(twice.approvals[approvalId]?.status).toBe("satisfied");
  }, 60_000);
});
