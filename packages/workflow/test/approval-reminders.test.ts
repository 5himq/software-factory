/**
 * An approval policy's `remind_every`: a reminder every interval while the approval is open,
 * before its expiry. A policy lists its first reminders when the approval opens (`approvalTimers`
 * in @agentrail/approvals: at most 100 before an expiry, only the first without one), and the
 * engine sets the next one when the last listed reminder fires. Before, nothing did: a policy
 * without `expire_after` reminded once, and one with it at most 100 times.
 */
import { approvalPolicies } from "@agentrail/approvals";
import type { FactoryEvent } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import type { FactoryDocument } from "../src/index.ts";
import { reviewer, setup } from "./fixture.ts";

const HOUR = 3_600_000;

const workflow = (timeout: Record<string, string>): FactoryDocument => ({
  file: ".factory/workflows/remind.yaml",
  data: {
    apiVersion: "factory/v1beta1",
    kind: "WorkflowTemplate",
    metadata: { name: "remind.demo", version: 1 },
    spec: {
      artifacts: { change: { type: "git/change" } },
      approvals: {
        review: { approvers: { static: [`user:${reviewer.id}`] }, binds_to: "change", timeout },
      },
      stages: [
        { id: "implement", kind: "agent", outputs: ["change"] },
        { id: "review", kind: "approval", policy: "review" },
      ],
    },
  },
});

const reminders = (events: FactoryEvent[]) =>
  events.filter((e) => e.type === "approval.reminder_sent").length;

async function waiting(
  timeout: Record<string, string>,
  approvals: "policies" | "simple" = "policies",
) {
  const t = await setup({
    docs: [workflow(timeout)],
    ...(approvals === "policies" ? { approvals: approvalPolicies() } : {}),
  });
  const id = await t.submit({ workflow: "remind.demo" });
  await t.drain();
  expect((await t.view(id)).status).toBe("awaiting_approval");
  const hours = async (n: number) => {
    for (let h = 0; h < n; h++) {
      t.clock.now += HOUR;
      await t.drain();
    }
  };
  const openReminders = async () =>
    Object.values((await t.view(id)).timers).filter(
      (x) => x.open && x.purpose === "approval_reminder",
    );
  return { t, id, hours, openReminders };
}

describe("approval reminders", () => {
  it("keeps reminding while an approval without an expiry stays open", async () => {
    const w = await waiting({ remind_every: "1h" });
    await w.hours(5);
    expect(reminders(await w.t.events(w.id))).toBe(5);
    // One reminder is armed at a time, an hour after the last.
    const open = await w.openReminders();
    expect(open).toHaveLength(1);
    expect(Date.parse(open[0]?.fireAt ?? "")).toBe(w.t.clock.now + HOUR);
    expect((await w.t.view(w.id)).status).toBe("awaiting_approval");
  });

  it("re-arms with the engine's default approvals too", async () => {
    const w = await waiting({ remind_every: "1h" }, "simple");
    await w.hours(3);
    expect(reminders(await w.t.events(w.id))).toBe(3);
  });

  it("goes past the reminders listed up front, and stops before the expiry", async () => {
    // 1h before 7d: 167 reminders, of which 100 are listed when the approval opens.
    const w = await waiting({ remind_every: "1h", expire_after: "7d" });
    await w.hours(150);
    expect(reminders(await w.t.events(w.id))).toBe(150);
    expect(await w.openReminders()).toHaveLength(1);
    await w.hours(20);
    const v = await w.t.view(w.id);
    expect(v.status).toBe("expired");
    expect(reminders(await w.t.events(w.id))).toBe(167);
    expect(await w.openReminders()).toEqual([]);
  }, 120_000);

  it("doesn't make up the reminders a late firing missed, and keeps the ladder's beat", async () => {
    const w = await waiting({ remind_every: "1h" });
    const opened = w.t.clock.now;
    // The factory was down for 10 hours and a half: the one listed reminder fires late.
    w.t.clock.now += 10.5 * HOUR;
    await w.t.drain();
    expect(reminders(await w.t.events(w.id))).toBe(1);
    const open = await w.openReminders();
    expect(open).toHaveLength(1);
    expect(Date.parse(open[0]?.fireAt ?? "")).toBe(opened + 11 * HOUR);
  });

  it("stops once the approval is decided", async () => {
    const w = await waiting({ remind_every: "1h" });
    await w.hours(2);
    expect((await w.t.decide(w.id, "approve", reviewer)).ok).toBe(true);
    await w.t.drain();
    expect(await w.openReminders()).toEqual([]);
    await w.hours(3);
    expect(reminders(await w.t.events(w.id))).toBe(2);
    expect((await w.t.checkLog()).matches).toBe(true);
  });
});
