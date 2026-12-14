import type { ApprovalView, Binding, PlanComment } from "@agentrail/contracts";
import { Fragment, useState } from "react";
import {
  type Availability,
  type DecisionDraft,
  MIN_REASON,
  validateDecision,
  webChannelRestriction,
  webDecisions,
} from "../../model/decisions.ts";
import type { Decision } from "../../model/types.ts";
import { Button } from "../ui/button.tsx";
import { TextArea } from "../ui/text-area.tsx";
import { ReasonInput } from "./ReasonInput.tsx";

type Choice = Decision | "withdraw";

export type DecisionControlsProps = {
  availability: Availability;
  rules?: ApprovalView["rules"];
  canWithdraw?: boolean;
  /** What is being decided, in a few words */
  subject: string;
  bindsTo: readonly Binding[];
  comments?: readonly PlanComment[];
  initial?: Choice | null;
  busy?: boolean;
  onDecide: (draft: DecisionDraft) => void;
};

const shortHash = (h: string) => (h.includes(":") ? (h.split(":")[1] ?? h) : h).slice(0, 10);

const FORM: Record<Choice, { action: string; label: string; hint: string; send: string }> = {
  approve: {
    action: "Approve",
    label: "Why are you approving it?",
    hint: "Your reason is recorded with the approval.",
    send: "Submit approval",
  },
  request_changes: {
    action: "Request changes",
    label: "What should change?",
    hint: "Goes to the agent, which works on a new version. This decision stays in the audit trail.",
    send: "Send back to the agent",
  },
  reject: {
    action: "Reject",
    label: "Why are you rejecting it?",
    hint: "Ends the run. Nothing is merged.",
    send: "Reject and end the run",
  },
  withdraw: {
    action: "Withdraw request",
    label: "Why are you withdrawing the request?",
    hint: "Ends the run and records your reason.",
    send: "Confirm withdrawal",
  },
};

export function DecisionControls({
  availability,
  rules,
  canWithdraw,
  subject,
  bindsTo,
  comments = [],
  initial = null,
  busy = false,
  onDecide,
}: DecisionControlsProps) {
  const [open, setOpen] = useState<Choice | null>(initial);
  const [comment, setComment] = useState("");
  const channel = webChannelRestriction(rules?.channels);
  const choices: Choice[] = webDecisions(rules).map((id) =>
    id === "reject" && canWithdraw ? "withdraw" : id,
  );
  const enabled = (choice: Choice) => choice === "withdraw" || availability.enabled;
  const draft = (choice: Choice): DecisionDraft => ({
    decision: choice === "withdraw" ? "reject" : choice,
    comment,
    comments: choice === "request_changes" ? [...comments] : [],
  });
  const active = open && !channel && choices.includes(open) && enabled(open) ? open : null;
  const check = active ? validateDecision(draft(active), rules) : undefined;
  const show = (choice: Choice) => {
    if (choice === "approve" && !rules?.reason) {
      onDecide({ decision: "approve", comment: "", comments: [] });
      return;
    }
    setComment("");
    setOpen(open === choice ? null : choice);
  };

  return (
    <div
      className="sf-decide"
      data-can-decide={availability.enabled && !channel && choices.length > 0}
    >
      <p className="sf-decide__binds">
        Your decision binds to {subject}:{" "}
        {bindsTo.map((b, i) => (
          <Fragment key={`${b.name}:${b.hash}`}>
            {i > 0 && ", "}
            <code title={b.hash}>
              {b.name} {shortHash(b.hash)}
            </code>
          </Fragment>
        ))}
        <span className="sf-muted"> If it changes before you decide, the decision is refused.</span>
      </p>
      {(channel || !availability.enabled || choices.length === 0) && (
        <p className="sf-decide__why sf-s" data-s="waiting" role="note">
          {channel ??
            (choices.length === 0
              ? "This approval offers no decisions in the web app."
              : !availability.enabled && `You can't decide this: ${availability.reason}`)}
        </p>
      )}
      {!channel && choices.length > 0 && (
        <div className="sf-row-actions">
          {choices.map((choice) => (
            <Button
              key={choice}
              variant={
                choice === "approve"
                  ? "primary"
                  : choice === "request_changes"
                    ? "secondary"
                    : "ghost"
              }
              disabled={busy || !enabled(choice)}
              aria-expanded={choice === "approve" && !rules?.reason ? undefined : active === choice}
              onClick={() => show(choice)}
            >
              {FORM[choice].action}
              {choice === "request_changes" && comments.length > 0
                ? ` (${comments.length} line comment${comments.length === 1 ? "" : "s"})`
                : ""}
            </Button>
          ))}
        </div>
      )}
      {active && (
        <div className="sf-decide__form" data-form={active}>
          {active === "request_changes" && !rules?.reason ? (
            <TextArea
              label={FORM[active].label}
              hint={check && !check.enabled ? check.reason : FORM[active].hint}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              minRows={3}
              data-autofocus
            />
          ) : (
            <ReasonInput
              label={FORM[active].label}
              hint={FORM[active].hint}
              value={comment}
              onChange={setComment}
              min={MIN_REASON}
            />
          )}
          <div className="sf-row-actions">
            <Button
              variant={active === "reject" || active === "withdraw" ? "destructive" : "primary"}
              disabled={busy || !check?.enabled}
              onClick={() => onDecide(draft(active))}
            >
              {FORM[active].send}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
