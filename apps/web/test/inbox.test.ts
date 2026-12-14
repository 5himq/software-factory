import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { generateFixtures } from "../src/data/fixtures.ts";
import {
  deriveInbox,
  filterScope,
  groupInbox,
  keyToTriage,
  moveCursor,
  quorumSummary,
  reconcileCursor,
  toggleSelected,
  triageOrder,
} from "../src/model/inbox.ts";
import { NOW } from "./helpers.ts";

const fx = generateFixtures({ now: NOW });
const people = new Map(fx.people.map((p) => [p.id, p]));
const items = deriveInbox(fx.runs, people);
const byId = (id: string) => items.find((i) => i.id === id);

describe("deriving the Inbox from runs", () => {
  it("puts an approval in front of eligible people, never the requester", () => {
    const item = byId("approvals:r_8f2c");
    expect(item?.assigneeIds.sort()).toEqual(["u_avery", "u_priya"]);
    expect(item?.assigneeIds).not.toContain("u_marco");
  });

  it("moves a stale approval to 'Changed since you approved', with its interdiff", () => {
    const stale = byId("stale:r_471b");
    expect(stale?.assigneeIds).toEqual(["u_avery"]);
    expect(stale?.interdiff).toMatchObject({ added: 4, removed: 1, files: 1 });
    // The other approver still sees it as a normal approval
    expect(byId("approvals:r_471b")?.assigneeIds).toEqual(["u_priya"]);
  });

  it("shows the quorum of a high-risk approval", () => {
    expect(byId("approvals:r_d41a")?.quorum).toEqual({ have: 0, need: 2, group: "platform" });
    expect(byId("approvals:r_d41a")?.assigneeIds).not.toContain("u_priya");
  });

  it("lists questions for the requester and blocked runs for their owner", () => {
    expect(byId("questions:r_pm01")?.assigneeIds).toEqual(["u_avery"]);
    expect(byId("blocked:r_477c")?.blocked?.reason).toBe("gate_failed");
    expect(byId("blocked:r_490e")?.assigneeIds).toEqual(["u_sam"]);
  });

  it("filters Mine to what this person must act on", () => {
    const mine = filterScope(items, "mine", "u_avery");
    expect(mine.every((i) => i.assigneeIds.includes("u_avery"))).toBe(true);
    expect(mine.some((i) => i.id === "blocked:r_490e")).toBe(false);
    expect(filterScope(items, "team", "u_avery")).toHaveLength(items.length);
  });

  it("groups sections in order, high risk first inside a section", () => {
    const groups = groupInbox(filterScope(items, "mine", "u_avery"));
    expect(groups.map((g) => g.section)).toEqual(["approvals", "stale", "questions", "blocked"]);
    expect(groups[0]?.items[0]?.risk).toBe("high");
  });

  it("is deterministic for a seed", () => {
    const again = generateFixtures({ now: NOW });
    expect(again.runs.map((r) => r.artifact?.hash)).toEqual(fx.runs.map((r) => r.artifact?.hash));
    const other = generateFixtures({ now: NOW, seed: 7 });
    expect(other.runs.map((r) => r.artifact?.hash)).not.toEqual(
      fx.runs.map((r) => r.artifact?.hash),
    );
  });
});

describe("keyboard triage", () => {
  it("maps J/K/A/O/X and ignores modified keys", () => {
    expect(keyToTriage({ key: "j" })).toBe("next");
    expect(keyToTriage({ key: "K" })).toBe("prev");
    expect(keyToTriage({ key: "a" })).toBe("approve");
    expect(keyToTriage({ key: "o" })).toBe("open");
    expect(keyToTriage({ key: "x" })).toBe("select");
    expect(keyToTriage({ key: "k", metaKey: true })).toBeNull();
    expect(keyToTriage({ key: "q" })).toBeNull();
  });

  it("moves the cursor and clamps at the ends", () => {
    const order = ["a", "b", "c"];
    expect(moveCursor(order, null, 1)).toBe("a");
    expect(moveCursor(order, "a", 1)).toBe("b");
    expect(moveCursor(order, "c", 1)).toBe("c");
    expect(moveCursor(order, "a", -1)).toBe("a");
    expect(moveCursor([], "a", 1)).toBeNull();
  });

  it("property: the cursor always lands on a row in the list", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.string(), { minLength: 1 }),
        fc.integer({ min: -5, max: 5 }),
        fc.nat(),
        (order, delta, i) => {
          const cursor = order[i % order.length] ?? null;
          expect(order).toContain(moveCursor(order, cursor, delta));
        },
      ),
    );
  });

  it("keeps the cursor in place when the current row leaves", () => {
    expect(reconcileCursor(["a", "c"], "b", ["a", "b", "c"])).toBe("c");
    expect(reconcileCursor(["a"], "c", ["a", "b", "c"])).toBe("a");
    expect(reconcileCursor([], "a", ["a"])).toBeNull();
  });

  it("toggles selection without mutating", () => {
    const s = new Set(["a"]);
    expect([...toggleSelected(s, "b")].sort()).toEqual(["a", "b"]);
    expect([...toggleSelected(s, "a")]).toEqual([]);
    expect([...s]).toEqual(["a"]);
  });

  it("walks sections in order", () => {
    const groups = groupInbox(filterScope(items, "mine", "u_avery"));
    expect(triageOrder(groups)[0]).toBe(groups[0]?.items[0]?.id);
  });

  it("formats Inbox quorum without literal curly braces around the group name", () => {
    expect(quorumSummary({ have: 0, need: 2, group: "codeowners" }, true)).toBe(
      "2 of codeowners · you + 1 more",
    );
    expect(quorumSummary({ have: 1, need: 2, group: "codeowners" }, false)).toBe(
      "2 of codeowners · 1/2",
    );
  });
});
