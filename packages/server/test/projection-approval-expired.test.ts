/**
 * A log can hold the expiry of an approval that was already decided: the expiry timer fires, and the
 * cancel of that timer is a separate event. The workflow fold keeps a satisfied approval satisfied
 * (`packages/workflow/src/state.ts`); the read model has to agree, or the API and the UI report a
 * decision the engine still holds, and the stage rail flips from done to failed on the same history.
 */
import type { FactoryEvent } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { type CatalogFact, memorySource, toEvents } from "../src/index.ts";
import { NOW, OWNER } from "./helpers.ts";

describe("a late approval.expired in the read model", () => {
  it("leaves an approval that was already satisfied satisfied", async () => {
    const runId = "r_lateexpiry";
    const stream = `run:${runId}`;
    const system = { kind: "system" as const, component: "coordinator" };
    const approvalId = `${runId}-review-1`;
    const hash = `sha256:${"1".repeat(64)}`;
    let t = NOW;
    const fact = <T extends FactoryEvent["type"]>(
      type: T,
      payload: Extract<FactoryEvent, { type: T }>["payload"],
    ): CatalogFact => {
      t += 1000;
      return { stream, type, typeVersion: 1, actor: system, at: t, payload };
    };

    const facts: CatalogFact[] = [
      fact("work_item.created", {
        workItem: {
          id: "w_lateexpiry",
          title: "Expire a decided approval",
          source: { type: "manual.web" },
          requester: OWNER,
          repo: "example/repo",
          domain: "software",
          createdAt: new Date(NOW).toISOString(),
        },
      }),
      fact("run.created", {
        runId,
        workItemId: "w_lateexpiry",
        template: { name: "dev.issue-to-pr", version: 1, digest: `sha256:${"c".repeat(64)}` },
        configDigest: `sha256:${"c".repeat(64)}`,
        initiator: OWNER,
      }),
      fact("approval.requested", {
        runId,
        stage: { id: "review", attempt: 1 },
        approvalId,
        policy: "review",
        bindsTo: [{ name: "change", hash }],
        quorum: [{ group: "reviewers", required: 1, eligible: [OWNER] }],
        excluded: [],
      }),
      fact("approval.satisfied", { runId, approvalId, bindsTo: [{ name: "change", hash }] }),
      // The timer's expiry, landing after the decision its cancel was meant to precede.
      fact("approval.expired", { runId, approvalId, outcome: "expired" }),
    ];

    const source = memorySource(toEvents(facts), { owner: OWNER });
    const detail = await source.getRun(runId);

    expect(detail?.approvals?.find((a) => a.approvalId === approvalId)?.status).toBe("satisfied");
    expect(detail?.run.stages.find((s) => s.id === "review")?.state).toBe("done");
  });
});
