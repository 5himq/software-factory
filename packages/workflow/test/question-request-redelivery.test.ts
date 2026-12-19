/**
 * A log can hold the same fact twice: a commit replayed into another node, or an event exported and
 * merged back. `run.input_requested` set the run's current state to the question whatever it was,
 * so a request delivered again after the answer pulled the run back to a question nobody owes an
 * answer to. A question is the run's current one only while its stage is.
 */
import type { EventEnvelope } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { foldLog } from "../src/index.ts";
import { requester, setup } from "./fixture.ts";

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

describe("run.input_requested delivered twice", () => {
  it("does not reopen a question the run already answered", async () => {
    const t = await setup({
      transcripts: true,
      agents: { triage: [{ question: "Which branch?" }, "submit"] },
      gates: ["failed", "satisfied"],
    });
    const runId = await t.submit();
    await t.drain();

    const asked = await t.view(runId);
    if (asked.current.kind !== "question") throw new Error("expected a question");
    await t.act(
      runId,
      { kind: "answer", questionId: asked.current.questionId, text: "main" },
      requester,
    );
    await t.drain();

    const events = (await t.events(runId)) as EventEnvelope[];
    const request = events.find((e) => e.type === "run.input_requested");
    if (!request) throw new Error("missing run.input_requested in the log");

    const once = foldLog(events).get(runId);
    if (!once) throw new Error("no state for the run");
    expect(once.current.kind).not.toBe("question");

    const twice = foldLog([...events, redelivered(events, request)]).get(runId);
    if (!twice) throw new Error("no state for the run");
    expect(twice.current.kind).toBe(once.current.kind);
  }, 60_000);
});
