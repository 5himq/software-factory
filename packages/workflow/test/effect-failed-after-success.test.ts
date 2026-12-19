/**
 * A retried effect re-requests the same `idempotencyKey`, and `effect.failed` carries no attempt,
 * so a log can hold a failure of an earlier try next to the success of a later one. Delivered late
 * (a commit replayed into another node, an event merged back), that failure used to mark a merge
 * that landed as failed: the run read the pull request as unmerged and the scheduler ran the
 * effect again. An effect that already succeeded is done.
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

describe("effect.failed delivered after the effect succeeded", () => {
  it("keeps the success of a merge that landed", async () => {
    const t = await setup();
    const runId = await t.submit();
    await t.drain();
    expect((await t.decide(runId, "approve", reviewer)).ok).toBe(true);
    await t.drain();

    const events = (await t.events(runId)) as EventEnvelope[];
    const succeeded = events.find(
      (e) =>
        e.type === "effect.succeeded" &&
        (e.payload as { effect: string }).effect === "github.merge_pull_request",
    );
    if (!succeeded) throw new Error("missing succeeded in the log");
    const payload = succeeded.payload as {
      idempotencyKey: string;
      effect: string;
      kind: string;
    };

    const once = foldLog(events).get(runId);

    if (!once) throw new Error("no state for the run");
    expect(once.effects[payload.idempotencyKey]?.status).toBe("succeeded");

    const stale = later(events, {
      ...succeeded,
      type: "effect.failed",
      payload: {
        runId,
        idempotencyKey: payload.idempotencyKey,
        effect: payload.effect,
        kind: payload.kind,
        error: { code: "github_unavailable", message: "502 from the forge" },
        retryable: true,
      },
    } as EventEnvelope);
    const twice = foldLog([...events, stale]).get(runId);
    if (!twice) throw new Error("no state for the run");
    expect(twice.effects[payload.idempotencyKey]?.status).toBe("succeeded");
    expect(twice.effects[payload.idempotencyKey]?.result).toEqual(
      once.effects[payload.idempotencyKey]?.result,
    );
  }, 60_000);
});
