/**
 * Decision view (docs/ui/mockups-v0.html, frame 2): you approve a hash, not a PR title. Gate
 * evidence sits above the agent's own claims, which are labeled unverified. Friction follows the
 * risk tier, through model/approval.ts.
 */
import { useEffect, useState } from "react";
import { RootCauseCard } from "../../components/agent/RootCauseCard.tsx";
import { DiffView, GateRow, Hash, Section } from "../../components/bits.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Dialog } from "../../components/ui/dialog.tsx";
import { Kbd } from "../../components/ui/kbd.tsx";
import { TextArea } from "../../components/ui/text-area.tsx";
import { toast } from "../../components/ui/toaster.tsx";
import { NOT_AVAILABLE } from "../../data/client.ts";
import { useCaps, useDiffViewed, useFactory, useMe, usePeople } from "../../data/react.tsx";
import { plural } from "../../lib/format.ts";
import {
  bindingOf,
  checkApproval,
  currentEvidence,
  describeFriction,
  explainBinding,
  frictionFor,
  hardBlockers,
  latestDecisions,
  quorumStatus,
} from "../../model/approval.ts";
import { short } from "../../model/events.ts";
import { diagnoseRun } from "../../model/failure.ts";
import type { Decision, RunDetail } from "../../model/types.ts";
import type { RunTab } from "./tabs.ts";

const DECIDED: Record<Decision, string> = {
  approve: "approved",
  request_changes: "requested changes on",
  reject: "rejected",
};

type Modal = "diff" | "approve" | "request_changes" | "reject" | null;

export function DecisionTab({ run, onTab }: { run: RunDetail; onTab: (t: RunTab) => void }) {
  const me = useMe();
  const people = usePeople();
  const { client } = useFactory();
  const caps = useCaps(run.requesterId);
  const diagnosis = diagnoseRun(run, caps.actions);
  const viewed = useDiffViewed(run.id);
  const [modal, setModal] = useState<Modal>(null);
  const [reason, setReason] = useState("");

  const artifact = run.artifact;
  const friction = frictionFor(run.risk);
  const check = checkApproval({
    user: me,
    run,
    seenHash: artifact?.hash,
    diffOpenedHashes: viewed.data ?? [],
    reason,
    channel: "web",
  });
  // On the decision screen the reason is typed in the confirm step, so leave it out of "can I start?"
  const blockersBeforeReason = check.ok
    ? []
    : check.blockers.filter((b) => b.code !== "reason_required");
  const hard = hardBlockers(check);
  const diffMissing = blockersBeforeReason.some((b) => b.code === "diff_not_opened");
  // API v0 has no decisions yet: the buttons stay visible but disabled, with the reason
  const canDecide = caps.decide;
  const canStart = canDecide && hard.length === 0 && !diffMissing;
  const canSendBack = canDecide && (run.policy?.eligible.includes(me.id) ?? false);
  const waiting = run.state === "awaiting_approval";
  const myLatest = latestDecisions(run.approvals).find((a) => a.approverId === me.id);
  const myStale =
    myLatest &&
    artifact &&
    myLatest.decision === "approve" &&
    bindingOf(myLatest, artifact) === "stale";
  const q =
    run.policy && artifact ? quorumStatus(run, run.policy, run.approvals, artifact, people) : null;

  const openDiff = async () => {
    setModal("diff");
    if (artifact) await client.recordDiffViewed(run.id, artifact.hash);
  };

  const decide = async (decision: Decision, why?: string) => {
    if (!artifact) return;
    const r = await client.decide({
      runId: run.id,
      decision,
      artifactHash: artifact.hash,
      reason: why,
    });
    if (r.ok) {
      setModal(null);
      setReason("");
      toast.success(
        decision === "approve"
          ? "Approved"
          : decision === "reject"
            ? "Rejected"
            : "Changes requested",
        {
          description:
            decision === "approve" ? `Bound to ${short(artifact.hash)}` : "Sent back to the agent",
        },
      );
    } else toast.error("Not recorded", { description: r.error });
  };

  const startApprove = () => {
    if (!canStart) return;
    if (friction.requireReason) setModal("approve");
    else decide("approve");
  };

  // A approve · R request changes · D view diff, when no dialog or field has the keys
  // biome-ignore lint/correctness/useExhaustiveDependencies: handlers read the latest render's state
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (
        t?.closest("input, textarea, select, [role='grid']") ||
        document.querySelector("dialog[open]")
      )
        return;
      const k = e.key.toLowerCase();
      if (k === "a" && waiting) {
        e.preventDefault();
        if (canStart) startApprove();
        else
          toast.info("Can't approve yet", {
            description: canDecide ? blockersBeforeReason[0]?.message : NOT_AVAILABLE,
          });
      } else if (k === "r" && waiting && canSendBack) {
        e.preventDefault();
        setModal("request_changes");
      } else if (k === "d" && run.files.length > 0) {
        e.preventDefault();
        openDiff();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canStart, canDecide, canSendBack, waiting, run, me.id, friction, artifact]);

  const evidence = artifact ? currentEvidence(run.evidence, artifact.hash) : [];
  const added = run.files.reduce((s, f) => s + f.added, 0);
  const removed = run.files.reduce((s, f) => s + f.removed, 0);

  return (
    <div className="sf-decision">
      <div className="sf-decision__grid">
        <div className="sf-col">
          {diagnosis && (
            <div className="sf-decision-diagnosis">
              <RootCauseCard diagnosis={diagnosis} onInspectTab={onTab} />
            </div>
          )}
          {artifact ? (
            <Section title="You are approving">
              <div className="sf-bind">
                <dl>
                  {artifact.pr && (
                    <>
                      <dt>PR</dt>
                      <dd>
                        <code>
                          #{artifact.pr.number} @ {artifact.pr.headSha.slice(0, 7)}
                        </code>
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
                <p className="sf-muted sf-bind__note">
                  If any of these change, your approval goes stale and the item comes back to you
                  with an interdiff.
                </p>
              </div>
            </Section>
          ) : (
            <Section title="Nothing to approve yet">
              <p className="sf-muted">This run hasn't produced an artifact.</p>
            </Section>
          )}

          {run.interdiff &&
            artifact &&
            (myStale ||
              run.approvals.some(
                (a) =>
                  a.artifactHash === run.interdiff?.fromHash && bindingOf(a, artifact) === "stale",
              )) && (
              <Section title={myStale ? "Changed since you approved" : "Changed since an approval"}>
                <div className="sf-interdiff">
                  <p>
                    <span className="sf-s" data-s="stale">
                      ↻ Approval of <code>{short(run.interdiff.fromHash)}</code> no longer counts.
                    </span>{" "}
                    Now <code>{short(run.interdiff.toHash)}</code>: {run.interdiff.why}.{" "}
                    <span className="sf-mono">
                      +{run.interdiff.added} −{run.interdiff.removed} in{" "}
                      {plural(run.interdiff.files, "file")}
                    </span>
                  </p>
                  {run.interdiff.diff && <DiffView diff={run.interdiff.diff} />}
                </div>
              </Section>
            )}

          <Section
            title="Evidence · verified in a fresh sandbox"
            aside={
              <button type="button" className="sf-link" onClick={() => onTab("gates")}>
                All gates
              </button>
            }
          >
            {evidence.length === 0 ? (
              <p className="sf-muted">No gate results for this version yet.</p>
            ) : (
              evidence.map((e) => <GateRow key={e.gate} card={e} />)
            )}
          </Section>
        </div>

        <div className="sf-col">
          <Section title="Agent says · unverified">
            {run.claims.length === 0 ? (
              <p className="sf-muted">The agent made no claims.</p>
            ) : (
              run.claims.map((c) => (
                <blockquote key={c.text} className="sf-claim">
                  {c.text}
                </blockquote>
              ))
            )}
          </Section>

          {run.files.length > 0 && (
            <Section
              title={`Files · +${added} −${removed}`}
              aside={
                <button type="button" className="sf-link" onClick={openDiff}>
                  View diff
                </button>
              }
            >
              <ul className="sf-files">
                {run.files.map((f) => (
                  <li key={f.path}>
                    <span>
                      <code>{f.path}</code>
                      {f.protected && (
                        <span className="sf-s" data-s="waiting">
                          {" "}
                          protected
                        </span>
                      )}
                    </span>
                    <span className="sf-mono">
                      <span className="sf-s" data-s="pass">
                        +{f.added}
                      </span>{" "}
                      {f.removed > 0 && (
                        <span className="sf-s" data-s="fail">
                          −{f.removed}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {run.attempts.length > 0 && (
            <Section title="History">
              <ol className="sf-attempts">
                {run.attempts.map((a) => (
                  <li key={a.n}>
                    <span
                      className="sf-s"
                      data-s={
                        a.outcome === "passed"
                          ? "pass"
                          : a.outcome === "running"
                            ? "running"
                            : "fail"
                      }
                    >
                      Attempt {a.n}
                    </span>{" "}
                    {a.summary}
                    {a.feedbackSent && <span className="sf-muted"> → feedback sent</span>}
                  </li>
                ))}
              </ol>
            </Section>
          )}

          {q && (
            <Section title={`Approvals · ${q.have} of ${q.need}`}>
              <ul className="sf-approvals">
                {latestDecisions(run.approvals).map((a) => {
                  const b = artifact ? bindingOf(a, artifact) : "stale";
                  return (
                    <li key={a.id} data-binding={b}>
                      <span className={b === "stale" ? "sf-struck" : undefined}>
                        {people.get(a.approverId)?.name ?? a.approverId} {DECIDED[a.decision]}{" "}
                        <code>{short(a.artifactHash)}</code>
                      </span>
                      {b === "stale" && artifact && (
                        <span className="sf-s" data-s="stale" title={explainBinding(a, artifact)}>
                          {" "}
                          {explainBinding(a, artifact)}
                        </span>
                      )}
                      {b === "carried_over" && artifact && (
                        <span className="sf-muted"> {explainBinding(a, artifact)}</span>
                      )}
                    </li>
                  );
                })}
                {run.approvals.length === 0 && <li className="sf-muted">No decisions yet.</li>}
              </ul>
            </Section>
          )}
        </div>
      </div>

      {waiting && artifact && (
        <div className="sf-acts">
          {canDecide && hard.length === 0 && diffMissing && (
            <p className="sf-approval-next" aria-live="polite">
              Next: View the diff of this version to unlock approval
            </p>
          )}
          <Button variant="primary" onClick={startApprove} disabled={!canStart}>
            {friction.requireReason ? "Approve…" : "Approve"} <Kbd>A</Kbd>
          </Button>
          <Button
            variant="secondary"
            onClick={() => setModal("request_changes")}
            disabled={!canSendBack}
          >
            Request changes <Kbd>R</Kbd>
          </Button>
          {run.files.length > 0 && (
            <Button variant={diffMissing ? "primary" : "secondary"} onClick={openDiff}>
              View diff <Kbd>D</Kbd>
            </Button>
          )}
          <Button variant="ghost" onClick={() => setModal("reject")} disabled={!canSendBack}>
            Reject
          </Button>
          <div className="sf-acts__why" aria-live="polite">
            {!canDecide ? (
              <span className="sf-s" data-s="neutral">
                {NOT_AVAILABLE}
              </span>
            ) : hard[0]?.code === "already_approved" && q && !q.complete ? (
              <span className="sf-s" data-s="pass">
                You approved this version · waiting for {q.need - q.have} more of{" "}
                {run.policy?.groupLabel}
              </span>
            ) : hard.length > 0 ? (
              <span className="sf-s" data-s="blocked">
                {hard[0]?.message}
              </span>
            ) : !diffMissing && q && q.need > 1 ? (
              <span>
                needs {q.need} of {run.policy?.groupLabel}:{" "}
                {q.have > 0 ? `${q.have} approved, ` : ""}you + {Math.max(0, q.need - q.have - 1)}{" "}
                more
              </span>
            ) : null}
            <span className="sf-policy">{describeFriction(run.risk)}</span>
          </div>
        </div>
      )}

      {modal === "diff" && (
        <Dialog
          open
          onOpenChange={(o) => !o && setModal(null)}
          title={`Diff · version ${artifact?.version ?? ""}`}
          description={
            artifact ? `${short(artifact.hash)} against ${artifact.base?.ref ?? "base"}` : undefined
          }
          size="lg"
        >
          {run.files.map((f) =>
            f.diff ? (
              <DiffView key={f.path} path={f.path} diff={f.diff} />
            ) : (
              <p key={f.path} className="sf-muted">
                <code>{f.path}</code>: +{f.added} −{f.removed} (no diff body; see the Artifact tab)
              </p>
            ),
          )}
        </Dialog>
      )}

      {modal === "approve" && (
        <Dialog
          open
          onOpenChange={(o) => !o && setModal(null)}
          title="Approve a high-risk change"
          description={`You approve ${artifact ? short(artifact.hash) : ""} exactly. ${q ? `${q.need} people must approve; this is ${q.have + 1} of ${q.need}.` : ""}`}
          footer={
            <>
              <Button variant="secondary" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!check.ok}
                onClick={() => decide("approve", reason)}
              >
                Approve
              </Button>
            </>
          }
        >
          <TextArea
            label="Why is this safe to apply?"
            hint={`Recorded with your approval. At least ${friction.minReasonLength} characters.`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onSubmitShortcut={() => check.ok && decide("approve", reason)}
            minRows={3}
            data-autofocus
          />
        </Dialog>
      )}

      {(modal === "request_changes" || modal === "reject") && (
        <ReasonDialog
          kind={modal}
          onClose={() => setModal(null)}
          onSend={(text) => decide(modal === "reject" ? "reject" : "request_changes", text)}
        />
      )}
    </div>
  );
}

function ReasonDialog({
  kind,
  onClose,
  onSend,
}: {
  kind: "request_changes" | "reject";
  onClose: () => void;
  onSend: (t: string) => void;
}) {
  const [text, setText] = useState("");
  const changes = kind === "request_changes";
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={changes ? "Request changes" : "Reject this work"}
      description={
        changes
          ? "Your comments go back to the implement stage as one more attempt."
          : "The run ends as rejected. The reason goes to the ledger."
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={changes ? "primary" : "destructive"}
            disabled={text.trim().length === 0}
            onClick={() => onSend(text)}
          >
            {changes ? "Send to the agent" : "Reject"}
          </Button>
        </>
      }
    >
      <TextArea
        label={changes ? "What should change?" : "Why reject it?"}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onSubmitShortcut={(v) => v.trim() && onSend(v)}
        minRows={3}
        data-autofocus
      />
    </Dialog>
  );
}
