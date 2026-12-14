import type { ApprovalView, InboxItem as ContractInboxItem, Principal } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import { REFUSAL_TEXT } from "../src/data/actions.ts";
import { NOT_AVAILABLE } from "../src/data/client.ts";
import { toInboxItem, toRunDetail } from "../src/data/contract-map.ts";
import { createDemoBackend } from "../src/data/demo/backend.ts";
import { BLOB_HASH } from "../src/data/demo/blobs.ts";
import { OWNER, REQUESTER, SECOND } from "../src/data/demo/scenarios.ts";
import {
  approvalAvailability,
  approvalOfPlan,
  commentsByLine,
  decisionInput,
  exclusionReason,
  feedbackOn,
  isPlanApproval,
  lineComment,
  mayAnswer,
  openApprovalOf,
  planVersions,
  putComment,
  quorumOf,
  removeComment,
  rowAnswer,
  rowDecision,
  rowDecisionInput,
  validateDecision,
} from "../src/model/decisions.ts";
import { NOW } from "./helpers.ts";

const CAN = { decide: true, actions: new Set(["answer"]) };
const CANNOT = { decide: false, actions: new Set<string>() };

const backend = () => createDemoBackend({ now: () => NOW });
const run = (id: string, viewer: Principal = OWNER) => {
  const d = backend().detail(id, viewer);
  if (!d) throw new Error(`no run ${id}`);
  return toRunDetail(d);
};
const row = (id: string, viewer: Principal = OWNER) => {
  const item = backend()
    .inbox(viewer)
    .find((i) => i.run.id === id);
  if (!item) throw new Error(`no inbox row for ${id}`);
  return toInboxItem(item as ContractInboxItem);
};
const approval = (over: Partial<ApprovalView> = {}): ApprovalView => ({
  ...(run("r_a05").approvalViews?.at(-1) as ApprovalView),
  ...over,
});

describe("may the viewer decide?", () => {
  it("yes for an open approval the server lets them decide", () => {
    expect(approvalAvailability(approval(), CAN)).toEqual({ enabled: true });
  });

  it("no, with the server's refusal in plain words", () => {
    for (const refusal of ["not_eligible", "separation_of_duties", "already_decided"] as const)
      expect(
        approvalAvailability(approval({ viewer: { canDecide: false, refusal } }), CAN),
      ).toEqual({
        enabled: false,
        reason: REFUSAL_TEXT[refusal],
      });
    // A server that gives no reason still gets a sentence
    expect(approvalAvailability(approval({ viewer: { canDecide: false } }), CAN)).toEqual({
      enabled: false,
      reason: REFUSAL_TEXT.not_eligible,
    });
  });

  it("no on a verify-only server, on a closed approval, and when nothing is waiting", () => {
    expect(approvalAvailability(approval(), CANNOT)).toEqual({
      enabled: false,
      reason: NOT_AVAILABLE,
    });
    expect(approvalAvailability(approval({ status: "satisfied" }), CAN)).toEqual({
      enabled: false,
      reason: "This was approved",
    });
    expect(approvalAvailability(approval({ status: "invalidated" }), CAN)).toMatchObject({
      enabled: false,
    });
    expect(approvalAvailability(undefined, CAN)).toEqual({
      enabled: false,
      reason: "Nothing is waiting for a decision",
    });
  });

  it("the requester sees why on the run and on the Inbox row", () => {
    const mine = run("r_a05", REQUESTER);
    expect(approvalAvailability(openApprovalOf(mine), CAN)).toEqual({
      enabled: false,
      reason: REFUSAL_TEXT.separation_of_duties,
    });
    const item = row("r_a05", REQUESTER);
    for (const d of ["approve", "request_changes", "reject"] as const)
      expect(rowDecision(item, d, CAN)).toEqual({
        enabled: false,
        reason: REFUSAL_TEXT.separation_of_duties,
      });
  });
});

describe("Inbox rows", () => {
  it("offer all three decisions to an eligible approver", () => {
    const item = row("r_a05");
    for (const d of ["approve", "request_changes", "reject"] as const)
      expect(rowDecision(item, d, CAN)).toEqual({ enabled: true });
    expect(rowDecision(item, "approve", CANNOT)).toEqual({ enabled: false, reason: NOT_AVAILABLE });
  });

  it("send a decision bound to exactly what the row showed", () => {
    const item = row("r_a05");
    const input = rowDecisionInput(item, { decision: "approve", comment: "" });
    expect(input).toEqual({
      runId: "r_a05",
      decision: "approve",
      artifactHash: item.approval?.bindsTo[0]?.hash,
      approvalId: item.approval?.approvalId,
      bindsTo: item.approval?.bindsTo,
    });
    expect(
      rowDecisionInput({ ...item, approval: undefined }, { decision: "approve", comment: "" }),
    ).toBeUndefined();
  });

  it("don't decide from a row that carries no approval (older demo rows, 'returned' rows)", () => {
    const item = { ...row("r_a05"), approval: undefined };
    expect(rowDecision(item, "approve", CAN)).toEqual({
      enabled: false,
      reason: "Open the run to decide",
    });
    expect(rowDecision({ ...row("r_a06") }, "approve", CAN)).toEqual({
      enabled: false,
      reason: "This row isn't an approval",
    });
  });

  it("let the person asked, and whoever the server allows, answer a question", () => {
    expect(rowAnswer(row("r_a06"), CAN)).toEqual({ enabled: true });
    // The engine lets the requester answer too; someone else follows the server's button
    expect(rowAnswer(row("r_a06", REQUESTER), CAN)).toEqual({ enabled: true });
    expect(rowAnswer(row("r_a06", SECOND), CAN)).toEqual({
      enabled: false,
      reason: "Avery Lin is asked",
    });
    expect(rowAnswer(row("r_a06"), CANNOT)).toEqual({ enabled: false, reason: NOT_AVAILABLE });
  });

  it("let the factory's owner answer a question on someone else's issue (SYS-11, SRV-01)", () => {
    // An older server disables the button for everyone but the person asked
    const asked = row("r_a15", REQUESTER);
    const older = {
      ...asked,
      actions: [{ id: "answer" as const, label: "Answer", disabledReason: "Marco Rossi is asked" }],
    };
    expect(asked.question?.ownerId).toBe(REQUESTER.id);
    expect(rowAnswer(older, CAN, { id: OWNER.id, ownerId: OWNER.id })).toEqual({ enabled: true });
    expect(rowAnswer(older, CAN, { id: REQUESTER.id, ownerId: OWNER.id })).toEqual({
      enabled: true,
    });
    expect(rowAnswer(older, CAN, { id: SECOND.id, ownerId: OWNER.id })).toEqual({
      enabled: false,
      reason: "Marco Rossi is asked",
    });
    expect(rowAnswer(older, CANNOT, { id: OWNER.id, ownerId: OWNER.id })).toEqual({
      enabled: false,
      reason: NOT_AVAILABLE,
    });
  });

  it("show the answer form to the person asked or the factory's owner, nobody else", () => {
    const q = run("r_a15").question;
    expect(q?.ownerId).toBe(REQUESTER.id);
    expect(mayAnswer(q, { id: REQUESTER.id, ownerId: OWNER.id }, CAN)).toEqual({ enabled: true });
    expect(mayAnswer(q, { id: OWNER.id, ownerId: OWNER.id }, CAN)).toEqual({ enabled: true });
    expect(mayAnswer(q, { id: SECOND.id, ownerId: OWNER.id }, CAN)).toEqual({
      enabled: false,
      reason: "The person asked, or the factory's owner, answers this",
    });
    expect(mayAnswer(q, { id: OWNER.id, ownerId: OWNER.id }, CANNOT)).toMatchObject({
      enabled: false,
    });
    expect(mayAnswer(undefined, { id: OWNER.id, ownerId: OWNER.id }, CAN)).toMatchObject({
      enabled: false,
    });
  });
});

describe("what a decision must carry", () => {
  it("approve needs nothing; request changes needs a comment; reject a reason of 10 characters", () => {
    expect(validateDecision({ decision: "approve", comment: "" })).toEqual({ enabled: true });
    expect(validateDecision({ decision: "request_changes", comment: " " })).toEqual({
      enabled: false,
      reason: "Say what should change: it goes to the agent",
    });
    expect(validateDecision({ decision: "request_changes", comment: "Cap it." })).toEqual({
      enabled: true,
    });
    expect(validateDecision({ decision: "reject", comment: "no thanks" })).toMatchObject({
      enabled: false,
    });
    expect(validateDecision({ decision: "reject", comment: "Out of scope." })).toEqual({
      enabled: true,
    });
  });

  it("validates and sends an approval reason only after ten trimmed characters", () => {
    const short = { decision: "approve" as const, comment: " too short " };
    const rules = { reason: true };
    expect(validateDecision(short, rules)).toMatchObject({ enabled: false });
    const draft = { ...short, comment: "  Gates pass  " };
    expect(validateDecision(draft, rules)).toEqual({ enabled: true });
    expect(decisionInput("r_a16", approval(), draft)).toMatchObject({
      decision: "approve",
      reason: "Gates pass",
    });
  });

  it("line comments go with a request for changes; they don't replace its comment", () => {
    const comments = [lineComment(13, "4. Stop after 6 attempts.", "Why six?")];
    expect(validateDecision({ decision: "request_changes", comment: "", comments })).toEqual({
      enabled: false,
      reason: "Add a sentence for the agent: your line comments go with it",
    });
  });

  it("is bound to the approval and hashes on screen, with trimmed text and no empty comments", () => {
    const a = approval();
    expect(
      decisionInput("r_a05", a, {
        decision: "request_changes",
        comment: "  Lower-case it too.  ",
        comments: [
          { line: 2, text: "here" },
          { line: 3, text: "  " },
        ],
      }),
    ).toEqual({
      runId: "r_a05",
      decision: "request_changes",
      artifactHash: a.bindsTo[0]?.hash,
      approvalId: a.approvalId,
      bindsTo: a.bindsTo,
      reason: "Lower-case it too.",
      comments: [{ line: 2, text: "here" }],
    });
  });
});

describe("plan comments", () => {
  it("anchor to a line and quote it", () => {
    expect(lineComment(13, "  4. Stop after 6 attempts.  ", " Why six? ")).toEqual({
      line: 13,
      quote: "4. Stop after 6 attempts.",
      text: "Why six?",
    });
  });

  it("one per line, in line order; an empty text removes it", () => {
    let list = putComment([], lineComment(13, "b", "second"));
    list = putComment(list, lineComment(4, "a", "first"));
    expect(list.map((c) => c.line)).toEqual([4, 13]);
    list = putComment(list, lineComment(13, "b", "edited"));
    expect(list.map((c) => c.text)).toEqual(["first", "edited"]);
    expect(commentsByLine(list).get(13)?.[0]?.text).toBe("edited");
    expect(putComment(list, lineComment(4, "a", "  ")).map((c) => c.line)).toEqual([13]);
    expect(removeComment(list, 13).map((c) => c.line)).toEqual([4]);
  });
});

describe("plan versions", () => {
  it("finds the plan under review, the one it replaced, and what was asked for", () => {
    const r = run("r_a02");
    const v = planVersions(r);
    expect(v.all.map((a) => a.hash)).toEqual([BLOB_HASH.planWebhookV1, BLOB_HASH.planWebhookV2]);
    expect(v.current?.hash).toBe(BLOB_HASH.planWebhookV2);
    expect(v.previous?.hash).toBe(BLOB_HASH.planWebhookV1);
    const open = openApprovalOf(r);
    expect(open?.bindsTo).toEqual([{ name: "spec", hash: BLOB_HASH.planWebhookV2 }]);
    expect(approvalOfPlan(r, v.current)?.approvalId).toBe(open?.approvalId);
    expect(isPlanApproval(open as ApprovalView, r.artifactViews)).toBe(true);
    const asked = feedbackOn(approvalOfPlan(r, v.previous));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      by: "Avery Lin",
      comment: expect.stringContaining("retry forever"),
    });
    expect(asked[0]?.comments.map((c) => c.line)).toEqual([13, 12]);
  });

  it("a first plan has no previous version; a change approval isn't a plan approval", () => {
    const first = planVersions(run("r_a03"));
    expect(first.current?.hash).toBe(BLOB_HASH.planRateLimit);
    expect(first.previous).toBeUndefined();
    expect(planVersions(run("r_a05"))).toEqual({ all: [] });
    const review = run("r_a05");
    expect(isPlanApproval(openApprovalOf(review) as ApprovalView, review.artifactViews)).toBe(
      false,
    );
  });

  it("treats hosted change reviews that bind both change and spec as change approvals, not plan-only", () => {
    const specArtifact = {
      name: "spec",
      type: "text/spec",
      hash: "sha256:d96f2bff30000000000000000000000000000000000000000000000000000000",
      stage: { id: "plan", attempt: 1 },
      createdAt: "2026-04-01T00:00:00Z",
    };
    const diffArtifact = {
      name: "change",
      type: "text/diff",
      hash: "sha256:6f6bac54c3000000000000000000000000000000000000000000000000000000",
      stage: { id: "implement", attempt: 1 },
      createdAt: "2026-04-01T00:05:00Z",
    };
    const gitChangeArtifact = {
      ...diffArtifact,
      name: "patch",
      type: "git/change",
    };

    // Pure plan approval (spec only) -> true
    expect(
      isPlanApproval({ bindsTo: [{ name: "spec", hash: specArtifact.hash }] }, [
        specArtifact,
        diffArtifact,
      ]),
    ).toBe(true);

    // Hosted change review binding both change (text/diff) and spec (text/spec) -> false
    expect(
      isPlanApproval(
        {
          bindsTo: [
            { name: "change", hash: diffArtifact.hash },
            { name: "spec", hash: specArtifact.hash },
          ],
        },
        [specArtifact, diffArtifact],
      ),
    ).toBe(false);

    // Change review binding git/change (even under another binding name) and spec -> false
    expect(
      isPlanApproval(
        {
          bindsTo: [
            { name: "patch", hash: gitChangeArtifact.hash },
            { name: "spec", hash: specArtifact.hash },
          ],
        },
        [specArtifact, gitChangeArtifact],
      ),
    ).toBe(false);

    // Binding named "change" with spec even when artifact list only contains spec -> false
    expect(
      isPlanApproval(
        {
          bindsTo: [
            { name: "change", hash: diffArtifact.hash },
            { name: "spec", hash: specArtifact.hash },
          ],
        },
        [specArtifact],
      ),
    ).toBe(false);
  });

  it("nothing is open once the run moved on", () => {
    expect(openApprovalOf(run("r_a03"))).toBeUndefined();
    expect(openApprovalOf(run("r_a08"))).toBeUndefined();
    expect(openApprovalOf(run("r_a01"))).toBeUndefined();
  });
});

describe("quorum and exclusions", () => {
  it("shows progress per group with who may approve", () => {
    expect(quorumOf(approval())).toEqual([
      { group: "owners", have: 0, need: 1, eligible: ["Avery Lin", "Priya Nair"], done: false },
    ]);
    const merged = run("r_a08").approvalViews?.at(-1) as ApprovalView;
    expect(quorumOf(merged)[0]).toMatchObject({ have: 1, need: 1, done: true });
  });

  it("says why each excluded person can't approve", () => {
    const r = run("r_a05");
    const a = r.approvalViews?.at(-1) as ApprovalView;
    expect(a.excluded.map((p) => exclusionReason(p, r))).toEqual([
      "requested the work",
      "the agent's identity",
    ]);
    expect(exclusionReason({ id: "u_x", kind: "user" }, r)).toBe("separation of duties");
  });
});
