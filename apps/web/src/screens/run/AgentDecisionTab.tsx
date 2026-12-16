/**
 * The Decision tab of an agent run (Milestone 1b): the readiness headline first, then the one
 * thing the run needs from a person, if anything: a plan to review, a change to approve, a
 * question to answer, a block to clear. A merged change can be reverted from here.
 *
 * Who may decide is the server's call (`ApprovalView.viewer`); this tab shows its answer.
 */
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { AnswerForm } from "@/components/agent/AnswerForm";
import { BlockedActions } from "@/components/agent/BlockedActions";
import { DecisionControls } from "@/components/agent/DecisionControls";
import { EstimateView } from "@/components/agent/EstimateView";
import { OverBudget } from "@/components/agent/OverBudget";
import { ReadinessHeadline } from "@/components/agent/Readiness";
import { ReasonInput } from "@/components/agent/ReasonInput";
import { RootCauseCard } from "@/components/agent/RootCauseCard";
import { RunDetailsRail } from "@/components/agent/RunDetailsRail";
import { SpawnedChildren, SpawnedFrom, withStates } from "@/components/agent/Spawned";
import { Hash, Section } from "@/components/bits";
import { ConnectHere } from "@/components/team/ConnectHere";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextArea } from "@/components/ui/text-area";
import { toast } from "@/components/ui/toaster";
import type { RunAction } from "@/data/client";
import {
  useBlob,
  useCaps,
  useFactory,
  useGroupNames,
  useMe,
  useNode,
  useNow,
  usePeople,
  useRuns,
  useViewer,
} from "@/data/react";
import { relative } from "@/lib/format";
import { mayCreateWork } from "@/model/access";
import { currentEvidence } from "@/model/approval";
import { mayConnect, neededScope } from "@/model/connections";
import {
  approvalAvailability,
  type DecisionDraft,
  decisionInput,
  isPlanApproval,
  MIN_REASON,
  mayAnswer,
  mayWithdraw,
  openApprovalOf,
} from "@/model/decisions";
import { diagnoseRun } from "@/model/failure";
import { safeHref } from "@/model/links";
import {
  blockedActions,
  connectionHelp,
  noRetryReason,
  phaseOf,
  retryActionOf,
} from "@/model/phase";
import { runningAttempts } from "@/model/session";
import { BLOCKED, isFinal, semanticOfGate } from "@/model/states";
import type { RunDetail } from "@/model/types";
import type { RunTab } from "./tabs.ts";

type Ask = {
  kind: "guide" | "cancel" | "revert";
  title: string;
  label: string;
  hint: string;
  min: number;
  send: string;
};

const ASK: Record<Ask["kind"], Ask> = {
  guide: {
    kind: "guide",
    title: "Guide the agent",
    label: "What should it do differently?",
    hint: "Goes to the agent as one more attempt. It doesn't use up a gate retry.",
    min: 1,
    send: "Send guidance",
  },
  cancel: {
    kind: "cancel",
    title: "Cancel this run",
    label: "Why? (optional)",
    hint: "The run ends. Its branch and evidence stay.",
    min: 0,
    send: "Cancel the run",
  },
  revert: {
    kind: "revert",
    title: "Revert the merged change",
    label: "Why is it being reverted?",
    hint: "The bot opens a revert pull request; the ledger records the change as reverted.",
    min: MIN_REASON,
    send: "Open the revert",
  },
};

export function AgentDecisionTab({ run, onTab }: { run: RunDetail; onTab: (t: RunTab) => void }) {
  const { client } = useFactory();
  const me = useMe();
  const people = usePeople();
  const now = useNow(30_000);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  // What this viewer may do on this run: their role, and whether this node takes actions
  const caps = useCaps(run.requesterId);
  const viewer = useViewer();
  const node = useNode();
  const groups = useGroupNames();
  const runs = useRuns();
  // P2-33 (and solo mode over the API, P2-F57): a run that needs a server connected links to the
  // Connect flow for it
  const connectServer =
    run.blocked?.reason === "needs_connection" ? run.blocked.connection : undefined;
  const connectHere =
    connectServer && (mayConnect(viewer, node, "own") || mayConnect(viewer, node, "team"))
      ? connectServer
      : undefined;
  // Whose grant the run needs (Wave 3b's `blocked.connectionScope`), carried by the link
  const connectScope = neededScope(run.blocked);
  const approval = openApprovalOf(run);
  const plan = approval ? isPlanApproval(approval, run.artifactViews) : false;
  const artifact = run.artifact;
  const gates = artifact ? currentEvidence(run.evidence, artifact.hash) : [];
  const name = (id: string) => (id === me.id ? "you" : (people.get(id)?.name ?? id));

  const act = async (action: RunAction, done: string) => {
    setBusy(true);
    const r = await client.act(run.id, action);
    setBusy(false);
    if (r.ok) {
      toast.success(done);
      setAsk(null);
    } else toast.error("Not done", { description: r.error });
  };

  const decide = async (draft: DecisionDraft) => {
    if (!approval) return;
    setBusy(true);
    const r = await client.decide(decisionInput(run.id, approval, draft));
    setBusy(false);
    if (r.ok)
      toast.success(
        draft.decision === "approve"
          ? "Approved"
          : draft.decision === "reject"
            ? approval.viewer.canWithdraw
              ? "Request withdrawn"
              : "Rejected"
            : "Sent back to the agent",
      );
    else toast.error("Not recorded", { description: r.error });
  };

  const phase = phaseOf(run);
  const merged = run.resolution?.kind === "merged";
  const reverted = run.resolution?.reverted;
  const working = !isFinal(run.state) && run.state !== "applying";

  // Spawn (2d): the children with where each stands, and on a child the run it waits for
  const spawned = run.spawned ? withStates(run.spawned, runs.data ?? []) : [];
  const dependsOn =
    run.blocked?.reason === "waiting_on_dependency" ? run.blocked.dependsOn : undefined;
  const waitingOn = dependsOn ? runs.data?.find((r) => r.workItem.id === dependsOn) : undefined;
  const diagnosis = diagnoseRun(run, caps.actions, {
    canCreateWork: client.capabilities.workItems && mayCreateWork(viewer, node),
    canConnect: Boolean(connectHere),
  });

  return (
    <div className="sf-run-overview">
      <div className="sf-stack sf-agentdecision sf-run-overview__main">
        {run.parentRunId && <SpawnedFrom parentRunId={run.parentRunId} waitingOn={waitingOn} />}
        {diagnosis && <RootCauseCard diagnosis={diagnosis} onInspectTab={onTab} />}
        {run.readiness && <ReadinessHeadline readiness={run.readiness} />}

        {approval && plan && (
          <Section title="A plan is waiting for review">
            <p>
              The agent wrote a plan and stopped. Nothing is implemented until someone approves it.
            </p>
            <div className="sf-row-actions">
              <Link to="/runs/$runId/plan" params={{ runId: run.id }} className="sf-linkbutton">
                Review the plan
              </Link>
            </div>
            {!approvalAvailability(approval, caps).enabled && (
              <p className="sf-s" data-s="waiting" role="note">
                You can't decide this:{" "}
                {(approvalAvailability(approval, caps) as { reason: string }).reason}
              </p>
            )}
          </Section>
        )}

        {approval && !plan && (
          <Section title="You are approving">
            {artifact && (
              <div className="sf-bind">
                <dl>
                  {artifact.pr && (
                    <>
                      <dt>PR</dt>
                      <dd>
                        {safeHref(artifact.pr.url) ? (
                          <a href={safeHref(artifact.pr.url)} target="_blank" rel="noreferrer">
                            #{artifact.pr.number}
                          </a>
                        ) : (
                          `#${artifact.pr.number}`
                        )}{" "}
                        <code>@ {artifact.pr.headSha.slice(0, 7)}</code>
                      </dd>
                    </>
                  )}
                  <dt>artifact</dt>
                  <dd>
                    <Hash value={artifact.hash} />{" "}
                    <span className="sf-muted">
                      {artifact.type} · version {artifact.version}
                    </span>
                  </dd>
                  {artifact.base && (
                    <>
                      <dt>base</dt>
                      <dd>
                        <code>
                          {artifact.base.ref} @ {artifact.base.sha.slice(0, 7)}
                        </code>
                      </dd>
                    </>
                  )}
                </dl>
              </div>
            )}
            <DecisionControls
              key={approval.approvalId}
              availability={approvalAvailability(approval, caps)}
              rules={approval.rules}
              canWithdraw={mayWithdraw(approval, caps)}
              subject="this exact version"
              bindsTo={approval.bindsTo}
              busy={busy}
              onDecide={decide}
            />
          </Section>
        )}

        {run.state === "awaiting_input" && run.question && (
          <Section title="The agent asked a question">
            <AnswerForm
              question={run.question}
              busy={busy}
              asked={run.question.ownerId ? name(run.question.ownerId) : undefined}
              // The person asked, or the factory's owner on anyone's run (the engine's rule)
              availability={mayAnswer(run.question, { id: me.id, ownerId: client.ownerId }, caps)}
              onAnswer={(text) =>
                act(
                  { kind: "answer", text, questionId: run.question?.questionId },
                  "Answer sent; the agent continues",
                )
              }
            />
          </Section>
        )}

        {run.state === "blocked" && run.blocked && (
          <Section title={`Blocked: ${BLOCKED[run.blocked.reason].label}`}>
            <BlockedActions
              reason={run.blocked.reason}
              label={BLOCKED[run.blocked.reason].label}
              detail={run.blocked.detail}
              actions={blockedActions(run, caps.actions, gates)}
              {...(noRetryReason(run) ? { noRetry: noRetryReason(run) } : {})}
              {...(caps.why?.act ? { none: caps.why.act } : {})}
              {...(connectionHelp(run) ? { connect: connectionHelp(run) } : {})}
              busy={busy}
              onAction={(id) => {
                if (id === "retry") {
                  // outcome_unknown: the key shown on this block, or nothing (ADR-0018)
                  const retry = retryActionOf(run);
                  if (!retry) return;
                  return act(
                    retry,
                    run.blocked?.reason === "outcome_unknown"
                      ? "Checking first, then retrying under the same key"
                      : run.blocked?.reason === "needs_connection"
                        ? "Checking the connections again"
                        : "Queued to try again",
                  );
                }
                if (id === "guide") return setAsk(ASK.guide);
                if (id === "waive") return onTab("gates");
                return setAsk(ASK.cancel);
              }}
            />
            {connectHere ? (
              <ConnectHere
                server={connectHere}
                scope={connectScope}
                solo={viewer.mode === "solo"}
              />
            ) : null}
            {run.blocked.reason === "budget_exceeded" && run.blocked.budget && (
              <OverBudget
                block={run.blocked.budget}
                sentence={run.blocked.detail === run.blocked.reason}
                viewer={viewer}
                node={node}
                now={now}
                busy={busy}
                groups={groups}
                onStart={async (reason) => {
                  setBusy(true);
                  const r = await client.act(run.id, { kind: "retry", overBudget: { reason } });
                  setBusy(false);
                  if (r.ok)
                    toast.success("Started over budget", {
                      description: "Recorded with your reason",
                    });
                  else toast.error("Not started", { description: r.error });
                  return r.ok;
                }}
              />
            )}
          </Section>
        )}

        {merged && (
          <Section title={reverted ? "Merged, then reverted" : "Merged"}>
            <p data-merge-state={reverted ? "reverted" : "merged"}>
              {run.artifact?.pr ? `PR #${run.artifact.pr.number}` : "The change"} was merged
              {run.resolution?.by ? ` by ${run.resolution.by}` : ""}{" "}
              {relative(run.resolution?.at ?? 0, now)}.
              {reverted && (
                <>
                  {" "}
                  It was reverted{reverted.by ? ` by ${reverted.by}` : ""}{" "}
                  {relative(reverted.at, now)}.
                </>
              )}
            </p>
            {run.revert ? (
              <p
                className="sf-s"
                data-s={run.revert.state === "failed" ? "fail" : "waiting"}
                data-revert={run.revert.state}
              >
                {run.revert.state === "opened" ? (
                  <>
                    A revert pull request is open
                    {run.revert.url && (
                      <>
                        :{" "}
                        {safeHref(run.revert.url) ? (
                          <a href={safeHref(run.revert.url)} target="_blank" rel="noreferrer">
                            {run.revert.url.replace(/^https?:\/\//, "")}
                          </a>
                        ) : (
                          run.revert.url
                        )}
                      </>
                    )}
                  </>
                ) : run.revert.state === "failed" ? (
                  `The revert failed: ${run.revert.error ?? "no reason given"}`
                ) : (
                  "A revert was asked for; the bot is opening the pull request"
                )}
              </p>
            ) : (
              !reverted &&
              caps.actions.has("revert") && (
                <div className="sf-row-actions">
                  <Button variant="destructive" disabled={busy} onClick={() => setAsk(ASK.revert)}>
                    Revert
                  </Button>
                </div>
              )
            )}
          </Section>
        )}

        {!approval && !run.question && run.state !== "blocked" && !merged && !diagnosis && (
          <Section
            title={isFinal(run.state) ? "This run has ended" : "Nothing needs you right now"}
          >
            <p className="sf-muted">
              {/* The header says what the Wave 8 states mean; here, only what comes next */}
              {phase?.headline ??
                run.statusDetail ??
                (isFinal(run.state) ? "This run has finished." : "The run is moving on its own.")}
            </p>
          </Section>
        )}

        {spawned.length > 0 && <SpawnedChildren runs={spawned} />}

        {gates.length > 0 && (
          <Section
            title="Verified evidence"
            aside={
              <button type="button" className="sf-linkish" onClick={() => onTab("gates")}>
                All gate evidence
              </button>
            }
          >
            <ul className="sf-plain sf-gatelist">
              {gates.map((g) => (
                <li key={g.gate}>
                  <span className="sf-s" data-s={semanticOfGate(g.result, g.enforcement)}>
                    {g.result.replace("_", " ")}
                  </span>{" "}
                  <code>{g.gate}</code> <span className="sf-muted">{g.summary}</span>
                </li>
              ))}
            </ul>
            {run.claims.length > 0 && (
              <p className="sf-muted">
                The agent says (not verified): {run.claims.map((c) => c.text).join(" ")}
              </p>
            )}
          </Section>
        )}

        {run.request && (
          <Section title="The request">
            <p>
              <strong>{run.request.title}</strong>
            </p>
            {run.request.body && <p className="sf-request__body">{run.request.body}</p>}
            <p className="sf-muted">
              {safeHref(run.request.source.url) ? (
                <a href={safeHref(run.request.source.url)} target="_blank" rel="noreferrer">
                  {run.request.source.externalId ?? run.request.source.type}
                </a>
              ) : (
                (run.request.source.externalId ?? run.request.source.type)
              )}{" "}
              · requested by {name(run.request.requester.id)}
              {run.request.class && ` · triaged as ${run.request.class}`}
            </p>
          </Section>
        )}

        {(run.artifactViews?.length ?? 0) > 0 && (
          <Section title="What the run produced">
            <ul className="sf-plain sf-artifacts">
              {run.artifactViews?.map((a) => (
                <li key={`${a.name}:${a.hash}`} data-artifact-type={a.type}>
                  <code>{a.name}</code> <span className="sf-muted">{a.type}</span>{" "}
                  <Hash value={a.hash} />{" "}
                  <span className="sf-muted">
                    {a.stage.id}
                    {a.stage.attempt > 1 ? ` (attempt ${a.stage.attempt})` : ""}
                    {a.supersededBy ? " · replaced by a newer version" : ""}
                  </span>{" "}
                  {a.type === "text/spec" && (
                    <Link to="/runs/$runId/plan" params={{ runId: run.id }}>
                      Read the plan
                    </Link>
                  )}
                  {a.pullRequest &&
                    (safeHref(a.pullRequest.url) ? (
                      <a href={safeHref(a.pullRequest.url)} target="_blank" rel="noreferrer">
                        PR #{a.pullRequest.number}
                      </a>
                    ) : (
                      `PR #${a.pullRequest.number}`
                    ))}
                  {a.type === "factory/triage" && <TriageSummary hash={a.hash} />}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {run.estimate && (
          <Section title="Estimate and spend">
            <EstimateView estimate={run.estimate} spentUsd={run.costUsd} />
          </Section>
        )}

        {working && caps.actions.has("cancel") && (
          <div className="sf-row-actions">
            {run.state === "running" &&
              caps.actions.has("guide") &&
              // An attempt running now takes guidance into its session (ADR-0020): on the Sandbox tab
              (runningAttempts(run).length > 0 ? (
                <Button variant="ghost" onClick={() => onTab("sandbox")} data-guide-live>
                  Join and guide it live
                </Button>
              ) : (
                <Button variant="ghost" disabled={busy} onClick={() => setAsk(ASK.guide)}>
                  Guide the agent
                </Button>
              ))}
            <Button variant="ghost" disabled={busy} onClick={() => setAsk(ASK.cancel)}>
              Cancel the run
            </Button>
          </div>
        )}

        {ask && (
          <AskDialog
            ask={ask}
            busy={busy}
            onClose={() => setAsk(null)}
            onSend={(text) => {
              if (ask.kind === "guide") return act({ kind: "guide", text }, "Guidance sent");
              if (ask.kind === "revert")
                return act({ kind: "revert", reason: text }, "Revert asked for");
              return act(
                text ? { kind: "cancel", reason: text } : { kind: "cancel" },
                "Run canceled",
              );
            }}
          />
        )}
      </div>
      <RunDetailsRail run={run} people={people} now={now} onOpenLimits={() => onTab("sandbox")} />
    </div>
  );
}

/** The triage agent's result, read from its blob: class, risk and its one-paragraph summary. */
function TriageSummary({ hash }: { hash: string }) {
  const blob = useBlob(hash);
  if (blob.status !== "ready") return null;
  let parsed: { class?: unknown; risk?: unknown; summary?: unknown };
  try {
    parsed = JSON.parse(blob.blob.text) as typeof parsed;
  } catch {
    return null;
  }
  if (typeof parsed.summary !== "string") return null;
  return (
    <p className="sf-triage" data-triage>
      {typeof parsed.class === "string" && <code>{parsed.class}</code>}{" "}
      {typeof parsed.risk === "string" && (
        <span className="sf-muted">suggested risk {parsed.risk} · </span>
      )}
      {parsed.summary}
    </p>
  );
}

function AskDialog({
  ask,
  busy,
  onClose,
  onSend,
}: {
  ask: Ask;
  busy: boolean;
  onClose: () => void;
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState("");
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={ask.title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Back
          </Button>
          <Button
            variant={ask.kind === "guide" ? "primary" : "destructive"}
            disabled={busy || text.trim().length < ask.min}
            onClick={() => onSend(text.trim())}
          >
            {ask.send}
          </Button>
        </>
      }
    >
      {ask.min >= MIN_REASON ? (
        <ReasonInput
          label={ask.label}
          hint={ask.hint}
          value={text}
          onChange={setText}
          min={ask.min}
          onSubmitShortcut={(v) => !busy && onSend(v)}
        />
      ) : (
        <TextArea
          label={ask.label}
          hint={ask.hint}
          value={text}
          onChange={(e) => setText(e.target.value)}
          minRows={3}
          data-autofocus
        />
      )}
    </Dialog>
  );
}
