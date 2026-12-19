/**
 * A log can hold the same fact twice: a commit replayed into another node, or an event exported
 * and merged back. The engine's fold has to keep the first `approval.requested`, as the server's
 * read model (`projection.ts`) and the approvals reducer do; resetting the approval reopened a
 * closed one, and the decide guard reads this fold, so the same approval could be decided again.
 */
import type { EventEnvelope } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { foldLog } from "../src/index.ts";
import { requester, setup } from "./fixture.ts";

/** The envelope fields a redelivery needs to look like a later event of the same stream. */
function redelivered(events: readonly EventEnvelope[], event: EventEnvelope): EventEnvelope {
  const last = events[events.length - 1]!;
  const at = Date.parse(last.occurredAt) + 1000;
  return {
    ...event,
    id: `${last.node}:${last.seq + 1}` as EventEnvelope["id"],
    seq: last.seq + 1,
    hlc: `${String(at).padStart(16, "0")}-0000000000-${last.node}`,
    occurredAt: new Date(at).toISOString(),
  };
}

describe("approval.requested delivered twice", () => {
  it("keeps the decision recorded before the second delivery", async () => {
    const t = await setup({ triage: { risk: "medium" } });
    const runId = await t.submit();
    await t.drain();
    const view = await t.view(runId);
    const approvalId = (view.current as { approvalId: string }).approvalId;
    const bindsTo = view.approvals[approvalId]?.bindsTo ?? [];

    expect(
      await t.act(runId, { kind: "decide", approvalId, decision: "approve", bindsTo }, requester),
    ).toMatchObject({ ok: true });
    await t.drain();

    const events = (await t.events(runId)) as EventEnvelope[];
    const requested = events.find(
      (e) =>
        e.type === "approval.requested" &&
        (e.payload as { approvalId: string }).approvalId === approvalId,
    );
    expect(requested).toBeDefined();

    const once = foldLog(events).get(runId)!;
    expect(once.approvals[approvalId]?.status).toBe("satisfied");

    const twice = foldLog([...events, redelivered(events, requested!)]).get(runId)!;
    expect(twice.approvals[approvalId]?.status).toBe("satisfied");
    expect(twice.approvals[approvalId]?.decisions).toHaveLength(1);
  }, 60_000);
});
