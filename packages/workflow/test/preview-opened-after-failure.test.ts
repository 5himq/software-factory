/**
 * A log can hold the same fact twice: a commit replayed into another node, or an event exported and
 * merged back. `preview.opened` skipped only the ids it found still open, so a preview its worker
 * had already reported failed came back as open. The decider refuses that opening (a command that
 * arrives after the failure opens nothing), and the fold keeps the same rule: an opening the
 * failure overtook opens nothing.
 */
import type { EventEnvelope } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { foldLog } from "../src/index.ts";
import { coordinatorFor } from "./dispatch-harness.ts";

/** Where the one-process gate serves a preview in solo mode. */
const SOLO_URL = "http://127.0.0.1:7400";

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

describe("preview.opened delivered after the preview failed", () => {
  it("leaves a preview its worker reported failed closed", async () => {
    const c = await coordinatorFor({ ttlMs: 6_000 });
    const alice = c.worker("alice-mbp");
    await alice.hello();
    const runId = await c.submit();
    await c.t.drain();
    const a = await alice.assigned("a-1");
    const previewId = `pv:${a.lease.leaseId}:3000`;
    const open = alice.live.previewOpened;
    const close = alice.live.previewClosed;
    if (!open || !close) throw new Error("the dispatcher has no preview calls");

    expect((await open(alice.node, a.lease.fence, { port: 3000, url: SOLO_URL })).ok).toBe(true);
    expect(
      (
        await close(alice.node, a.lease.fence, {
          previewId,
          detail: "The app stopped answering.",
        })
      ).ok,
    ).toBe(true);

    const events = (await c.t.events(runId)) as EventEnvelope[];
    const opened = events.find(
      (e) =>
        e.type === "preview.opened" && (e.payload as { previewId: string }).previewId === previewId,
    );
    if (!opened) throw new Error("missing opened in the log");

    const once = foldLog(events).get(runId);

    if (!once) throw new Error("no state for the run");
    expect(once.previews).toBeUndefined();

    const twice = foldLog([...events, redelivered(events, opened)]).get(runId);

    if (!twice) throw new Error("no state for the run");
    expect(twice.previews).toBeUndefined();
  }, 60_000);
});
