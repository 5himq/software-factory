/**
 * The agent-run components, rendered to markup (no DOM needed, so the same tests run on Node and
 * on Bun): what each shows for a state, and what it refuses to offer. Their logic is tested as
 * pure functions in decisions.test.ts and plan.test.ts; the flows end to end in agent-flows.test.ts.
 */
import type { ApprovalView } from "@agentrail/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DecisionControls } from "../src/components/agent/DecisionControls.tsx";
import { EstimateView } from "../src/components/agent/EstimateView.tsx";
import { PlanDiff } from "../src/components/agent/PlanDiff.tsx";
import { PlanDocument } from "../src/components/agent/PlanDocument.tsx";
import { ReadinessHeadline } from "../src/components/agent/Readiness.tsx";
import { TranscriptView } from "../src/components/agent/TranscriptView.tsx";
import { WorkflowView } from "../src/components/agent/WorkflowView.tsx";
import { WorkItemForm } from "../src/components/agent/WorkItemForm.tsx";
import { REFUSAL_TEXT } from "../src/data/actions.ts";
import { toRunDetail } from "../src/data/contract-map.ts";
import { createDemoBackend } from "../src/data/demo/backend.ts";
import { BLOB_TEXT } from "../src/data/demo/blobs.ts";
import { DEMO_WORKFLOWS, estimateFor, OWNER, REQUESTER } from "../src/data/demo/scenarios.ts";
import { approvalAvailability, lineComment } from "../src/model/decisions.ts";
import { addedLines, diffLines } from "../src/model/line-diff.ts";
import { parseMarkdown } from "../src/model/markdown.ts";
import { parseTranscript } from "../src/model/transcript.ts";
import { EMPTY_DRAFT, type EstimateState, requestKey } from "../src/model/work-item.ts";
import { NOW } from "./helpers.ts";

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
/** The opening tag of the button with this label, to check `disabled` on it. */
const button = (markup: string, label: string): string => {
  const at = markup.indexOf(`>${label}`);
  const inner = at === -1 ? markup.indexOf(label) : at;
  if (inner === -1) throw new Error(`no button "${label}"`);
  return markup.slice(markup.lastIndexOf("<button", inner), inner);
};
const count = (markup: string, needle: string) => markup.split(needle).length - 1;

const approvalFor = (viewer = OWNER): ApprovalView => {
  const d = createDemoBackend({ now: () => NOW }).detail("r_a05", viewer);
  return toRunDetail(d as never).approvalViews?.at(-1) as ApprovalView;
};
const CAN = { decide: true };

describe("DecisionControls", () => {
  const props = (a: ApprovalView, over: object = {}) => ({
    availability: approvalAvailability(a, CAN),
    subject: "this exact version",
    bindsTo: a.bindsTo,
    rules: a.rules,
    onDecide: () => {},
    ...over,
  });

  it("offers approve, request changes and reject, and names what the decision binds to", () => {
    const a = approvalFor();
    const out = html(createElement(DecisionControls, props(a)));
    expect(out).toContain('data-can-decide="true"');
    expect(out).toContain("Your decision binds to this exact version");
    expect(out).toContain(`title="${a.bindsTo[0]?.hash}"`);
    for (const label of ["Approve", "Request changes", "Reject"])
      expect(button(out, label)).not.toContain("disabled");
    expect(out).not.toContain("You can't decide this");
  });

  it("separates multiple bound artifacts cleanly so names and hashes never glue together", () => {
    const a = approvalFor();
    const out = html(
      createElement(
        DecisionControls,
        props(a, {
          bindsTo: [
            {
              name: "change",
              hash: "sha256:6f6bac54c3aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            },
            { name: "spec", hash: "sha256:d96f2bff30bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
          ],
        }),
      ),
    );
    expect(out).toContain(
      `<code title="sha256:6f6bac54c3aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa">change 6f6bac54c3</code>, <code title="sha256:d96f2bff30bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb">spec d96f2bff30</code>`,
    );
  });

  it("disables every decision and says why when the server refuses the viewer", () => {
    const out = html(createElement(DecisionControls, props(approvalFor(REQUESTER))));
    expect(out).toContain('data-can-decide="false"');
    expect(out).toContain(
      `You can't decide this: ${REFUSAL_TEXT.separation_of_duties}`.replace(/'/g, "&#x27;"),
    );
    for (const label of ["Approve", "Request changes", "Reject"])
      expect(button(out, label)).toContain("disabled");
  });

  it("asks for the comment before a request for changes can be sent", () => {
    const out = html(
      createElement(DecisionControls, props(approvalFor(), { initial: "request_changes" })),
    );
    expect(out).toContain('data-form="request_changes"');
    expect(out).toContain("What should change?");
    expect(out).toContain("Say what should change: it goes to the agent");
    expect(button(out, "Send back to the agent")).toContain("disabled");
  });

  it("asks for a reason before a rejection, and says what rejecting does", () => {
    const out = html(createElement(DecisionControls, props(approvalFor(), { initial: "reject" })));
    expect(out).toContain("Why are you rejecting it?");
    expect(out).toContain("at least 10 characters");
    expect(button(out, "Reject and end the run")).toContain("disabled");
  });

  it("opens a reason form before approving under a reason-required policy", () => {
    const out = html(
      createElement(
        DecisionControls,
        props(
          {
            ...approvalFor(),
            rules: { reason: true, decisions: ["approve"] },
          },
          { initial: "approve" },
        ),
      ),
    );
    expect(out).toContain('data-form="approve"');
    expect(out).toContain("at least 10 characters");
    expect(button(out, "Submit approval")).toContain("disabled");
    expect(out).not.toContain(">Reject");
    expect(out).not.toContain(">Request changes");
  });

  it("explains when the policy accepts decisions through GitHub only", () => {
    const out = html(
      createElement(
        DecisionControls,
        props({
          ...approvalFor(),
          rules: { channels: ["github_review"] },
        }),
      ),
    );
    expect(out).toContain("GitHub review");
    expect(out).not.toContain("<button");
  });

  it("offers the requester withdrawal with a written reason", () => {
    const out = html(
      createElement(
        DecisionControls,
        props(approvalFor(REQUESTER), { canWithdraw: true, initial: "withdraw" }),
      ),
    );
    expect(button(out, "Withdraw request")).not.toContain("disabled");
    expect(out).toContain("Why are you withdrawing");
    expect(button(out, "Confirm withdrawal")).toContain("disabled");
  });

  it("counts the plan's line comments that will go with a request for changes", () => {
    const comments = [lineComment(13, "x", "Cap it."), lineComment(12, "y", "Add jitter.")];
    const out = html(createElement(DecisionControls, props(approvalFor(), { comments })));
    expect(out).toContain("Request changes (2 line comments)");
  });

  it("never shows a form the viewer can't use, and disables everything while sending", () => {
    const refused = html(
      createElement(DecisionControls, props(approvalFor(REQUESTER), { initial: "reject" })),
    );
    expect(refused).not.toContain("data-form=");
    const busy = html(createElement(DecisionControls, props(approvalFor(), { busy: true })));
    expect(button(busy, "Approve")).toContain("disabled");
  });
});

describe("PlanDocument", () => {
  const lines = parseMarkdown(BLOB_TEXT.planWebhookV2.text);
  const changed = addedLines(diffLines(BLOB_TEXT.planWebhookV1.text, BLOB_TEXT.planWebhookV2.text));

  it("renders one row per source line, as Markdown", () => {
    const out = html(createElement(PlanDocument, { lines, comments: [], editable: false }));
    expect(count(out, 'class="sf-plan__line"')).toBe(lines.length);
    expect(out).toContain('<h3 data-level="1">');
    expect(out).toContain("<code>webhook_dead_letters</code>");
    expect(out).toContain('data-line="13"');
    // Not editable: nothing to add a comment with
    expect(out).not.toContain("Comment on line");
  });

  it("offers a comment on every line of text to someone who may decide", () => {
    const out = html(createElement(PlanDocument, { lines, comments: [], editable: true }));
    const texty = lines.filter(
      (l) => l.kind !== "blank" && l.kind !== "fence" && l.kind !== "rule",
    );
    expect(count(out, 'aria-label="Comment on line')).toBe(texty.length);
    expect(out).toContain('aria-label="Comment on line 13"');
    expect(out).not.toContain('aria-label="Comment on line 2"'); // a blank line
  });

  it("shows a comment under the line it is on, and marks the line", () => {
    const comments = [lineComment(13, lines[12]?.source ?? "", "Why six attempts?")];
    const out = html(createElement(PlanDocument, { lines, comments, editable: true }));
    const row = out.slice(out.indexOf('data-line="13"'), out.indexOf('data-line="14"'));
    expect(row).toContain('data-commented="true"');
    expect(row).toContain("Why six attempts?");
    expect(row).toContain("Remove");
    // The commented line has its comment; it doesn't also offer a second one
    expect(row).not.toContain('aria-label="Comment on line 13"');
    expect(count(out, "Why six attempts?")).toBe(1);
  });

  it("marks the lines that changed since the previous version", () => {
    const out = html(
      createElement(PlanDocument, { lines, comments: [], changed, editable: false }),
    );
    expect(count(out, 'data-changed="true"')).toBe(changed.size);
    const row = out.slice(out.indexOf('data-line="13"'), out.indexOf('data-line="14"'));
    expect(row).toContain("(changed in this version)");
    const untouched = out.slice(out.indexOf('data-line="10"'), out.indexOf('data-line="11"'));
    expect(untouched).not.toContain("data-changed");
  });

  it("opens a comment box on a line with Save disabled until something is written", () => {
    const out = html(
      createElement(PlanDocument, { lines, comments: [], editable: true, initialDraft: 13 }),
    );
    expect(out).toContain("Comment on line 13");
    expect(button(out, "Save comment")).toContain("disabled");
  });

  it("builds elements from the plan's text, never HTML", () => {
    const hostile = parseMarkdown(
      "<img src=x onerror=alert(1)> [x](javascript:alert(1))\n<script>1</script>",
    );
    const out = html(
      createElement(PlanDocument, { lines: hostile, comments: [], editable: false }),
    );
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<script");
    expect(out).not.toContain('href="javascript');
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("PlanDiff", () => {
  it("shows added and removed lines with a count, in words as well as color", () => {
    const out = html(
      createElement(PlanDiff, {
        ops: diffLines(BLOB_TEXT.planWebhookV1.text, BLOB_TEXT.planWebhookV2.text),
      }),
    );
    expect(out).toContain("8 added · 4 removed");
    expect(count(out, 'data-kind="add"')).toBe(8);
    expect(count(out, 'data-kind="del"')).toBe(4);
    expect(out).toContain('<span class="sf-sr">removed: </span>− 4. Keep retrying');
  });

  it("says so when nothing changed", () => {
    expect(html(createElement(PlanDiff, { ops: diffLines("a\n", "a\n") }))).toContain(
      "the same text",
    );
  });
});

describe("EstimateView", () => {
  it("shows the range, the most likely value and the basis, by stage", () => {
    const out = html(createElement(EstimateView, { estimate: estimateFor("medium", "feature") }));
    expect(out).toContain('data-basis="history"');
    expect(out).toContain("$1.71 to $5.91");
    expect(out).toContain("most likely $3.11");
    expect(out).toContain("14 min to 55 min");
    expect(out).toContain("From 14 finished feature runs of this workflow");
    expect(out).toContain("An estimate, not a limit");
    for (const stage of ["triage", "plan", "implement", "verify"])
      expect(out).toContain(`<code>${stage}</code>`);
    expect(out).not.toContain("data-spend");
  });

  it("says when the numbers come from list prices instead of past runs", () => {
    const estimate = {
      ...estimateFor("low", "docs"),
      basis: { kind: "prices" as const, note: "Fewer than 5 finished docs runs." },
    };
    const out = html(createElement(EstimateView, { estimate }));
    expect(out).toContain('data-basis="prices"');
    expect(out).toContain("From list prices, not from past runs. Fewer than 5 finished docs runs.");
    expect(out).not.toContain("..");
  });

  it("avoids double periods when a price basis note already ends with a period", () => {
    const estimate = {
      ...estimateFor("low", "docs"),
      basis: { kind: "prices" as const, note: "Platform markup $0." },
    };
    const out = html(createElement(EstimateView, { estimate }));
    expect(out).toContain("Platform markup $0. An estimate, not a limit");
    expect(out).not.toContain("Platform markup $0..");
  });

  it("compares a run's spend with the estimate", () => {
    const estimate = estimateFor("low", "refactor");
    expect(html(createElement(EstimateView, { estimate, spentUsd: 6.02 }))).toContain(
      'data-spend="over"',
    );
    expect(html(createElement(EstimateView, { estimate, spentUsd: 1 }))).toContain(
      'data-spend="within"',
    );
  });
});

describe("WorkItemForm", () => {
  const draft = { ...EMPTY_DRAFT, title: "Add SSO login" };
  const form = (d: typeof draft, estimate: EstimateState, over: object = {}) =>
    html(
      createElement(WorkItemForm, {
        draft: d,
        estimate,
        workflows: [],
        onChange: () => {},
        onEstimate: () => {},
        onSubmit: () => {},
        ...over,
      }),
    );
  const ready: EstimateState = {
    status: "ready",
    forKey: requestKey(draft),
    estimate: estimateFor("medium", "feature"),
  };

  it("won't start anything before the estimate was shown", () => {
    const out = form(draft, { status: "none" });
    expect(out).toContain('data-estimate="none"');
    expect(button(out, "Start the run")).toContain("disabled");
    expect(button(out, "See the estimate")).not.toContain("disabled");
    expect(out).toContain("See the cost estimate first: nothing starts before you do");
  });

  it("shows the estimate with its range and basis, then lets the run start", () => {
    const out = form(draft, ready);
    expect(out).toContain('data-estimate="ready"');
    expect(out).toContain("$1.71 to $5.91");
    expect(out).toContain("From 14 finished feature runs of this workflow");
    expect(button(out, "Start the run")).not.toContain("disabled");
    expect(out).toContain("Estimate again");
  });

  it("drops an estimate once the request changes", () => {
    const out = form({ ...draft, body: "With Okta." }, ready);
    expect(out).toContain('data-estimate="none"');
    expect(out).toContain("You changed the request, so the estimate above no longer applies");
    expect(out).not.toContain("$1.71");
    expect(button(out, "Start the run")).toContain("disabled");
  });

  it("can't estimate or start without a title, and says what is missing once tried", () => {
    const out = form(EMPTY_DRAFT, { status: "none" }, { showErrors: true });
    expect(button(out, "See the estimate")).toContain("disabled");
    expect(button(out, "Start the run")).toContain("disabled");
    expect(out).toContain("Say what you want done, in one line");
  });

  it("still lets the run start when the server has no estimate, and says so", () => {
    const out = form(draft, {
      status: "failed",
      forKey: requestKey(draft),
      error: "no price table",
    });
    expect(out).toContain("No estimate: no price table");
    expect(button(out, "Start the run")).not.toContain("disabled");
  });

  it("offers a workflow choice only when there is one to make", () => {
    expect(form(draft, ready)).not.toContain("<select");
    const out = form(draft, ready, { workflows: ["dev.issue-to-pr", "docs.fix"] });
    expect(out).toContain("Default for web requests");
    expect(out).toContain('<option value="docs.fix">');
  });
});

describe("ReadinessHeadline", () => {
  it("says ready or not in words and a glyph, never by color alone", () => {
    const ready = html(
      createElement(ReadinessHeadline, {
        readiness: { state: "ready", headline: "Ready for review: 7 of 7 required checks passed" },
      }),
    );
    expect(ready).toContain('data-readiness="ready"');
    expect(ready).toContain('data-s="pass"');
    expect(ready).toContain("✓");
    expect(ready).toContain("<strong>Ready for review: 7 of 7 required checks passed</strong>");
    const not = html(
      createElement(ReadinessHeadline, {
        readiness: { state: "not_ready", headline: "Not ready: tests fail on head (2 failures)" },
      }),
    );
    expect(not).toContain('data-s="fail"');
    expect(not).toContain('<span class="sf-sr">Not ready: </span>');
    expect(
      html(
        createElement(ReadinessHeadline, {
          readiness: { state: "pending", headline: "Gates running" },
        }),
      ),
    ).toContain('data-s="running"');
  });
});

describe("WorkflowView", () => {
  const out = html(createElement(WorkflowView, { workflow: DEMO_WORKFLOWS[0] as never }));

  it("lists the stages in order with what each runs and when", () => {
    const order = ["triage", "plan", "plan_review", "implement", "open_pr", "review", "merge"];
    const at = order.map((id) => out.indexOf(`data-stage="${id}"`));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const plan = out.slice(
      out.indexOf('data-stage="plan"'),
      out.indexOf('data-stage="plan_review"'),
    );
    expect(plan).toContain("agent <code>plan</code>");
    expect(plan).toContain("<code>run.risk != &#x27;low&#x27;</code>");
    const implement = out.slice(
      out.indexOf('data-stage="implement"'),
      out.indexOf('data-stage="open_pr"'),
    );
    expect(implement).toContain("then gates");
    expect(implement).toContain("<code>fail_to_pass </code>");
    expect(implement).toContain("always");
    expect(out).toContain("approval policy <code>code_review</code>");
    expect(out).toContain("effector <code>github.merge_pull_request</code>");
  });

  it("says where it is defined and how work reaches it, and has nothing to edit", () => {
    expect(out).toContain("<code>.factory/workflows/dev.issue-to-pr.yaml</code>");
    expect(out).toContain("extending <code>builtin:dev.issue-to-pr</code>");
    expect(out).toContain("<code>github.issue_labeled</code>");
    expect(out).toContain("when label = factory");
    expect(out).not.toContain("<button");
    expect(out).not.toContain("<input");
  });
});

describe("TranscriptView", () => {
  it("shows each turn with its steps, tool results, denied permissions and cost", () => {
    const out = html(
      createElement(TranscriptView, { transcript: parseTranscript(BLOB_TEXT.transcriptCsv.text) }),
    );
    expect(count(out, 'class="sf-tx__turn"')).toBe(2);
    expect(out).toContain("2 turns");
    expect(out).toContain('data-turn="2"');
    expect(out).toContain("Turn 2 · resumed");
    expect(out).toContain('data-step="tool" data-status="error"');
    expect(out).toContain('data-step="permission" data-decision="deny"');
    expect(out).toContain("network installs are not on the allowlist");
    expect(out).toContain("$0.61");
    expect(out).toContain("<code>src/export/csv.ts </code>");
  });

  it("says so when the blob holds no harness events", () => {
    expect(
      html(createElement(TranscriptView, { transcript: parseTranscript("plain text log") })),
    ).toContain("holds no harness events");
  });
});
