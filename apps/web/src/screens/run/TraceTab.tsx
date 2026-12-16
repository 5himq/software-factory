/**
 * Trace: what the agent did and what it cost. Agent runs show each stage attempt (from the run's
 * events) and, per attempt, the agent's transcript by turn: `RunDetailResponse.transcripts` names
 * one blob of harness events (JSON lines) per stage attempt, fetched from the blob route when it
 * is opened. A server from before Wave 8 links transcripts from evidence cards only; those show
 * as before. The older demo runs show a span waterfall (TraceWaterfall and
 * CostWaterfall).
 */
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { StageTranscripts } from "@/components/agent/StageTranscripts";
import { TranscriptView } from "@/components/agent/TranscriptView";
import { Hash, Section } from "@/components/bits";
import { type CostStep, CostWaterfall } from "@/components/ui/cost-waterfall";
import { Skeleton } from "@/components/ui/skeleton";
import { TraceWaterfall } from "@/components/ui/trace-waterfall";
import { useBlob, useViewer } from "@/data/react";
import { minutes, money } from "@/lib/format";
import { attemptKey, attemptTranscripts, parseTranscript } from "@/model/transcript";
import type { AttemptContextProvenance, EvidenceLink, RunDetail, TraceNode } from "@/model/types";

export function toCostSteps(node: TraceNode): CostStep {
  const step: CostStep = {
    id: node.id,
    name: node.name,
    kind: node.kind === "subagent" ? "agent" : node.kind,
    status: node.status,
  };
  if (node.model) step.model = node.model;
  if (node.detail && !node.model) step.detail = node.detail;
  if (node.tokensIn !== undefined) step.tokensIn = node.tokensIn;
  if (node.tokensOut !== undefined) step.tokensOut = node.tokensOut;
  if (node.cost !== undefined) step.cost = node.cost;
  if (node.end !== undefined) step.duration = node.end - node.start;
  if (node.error) step.error = node.error;
  if (node.children) step.children = node.children.map(toCostSteps);
  return step;
}

/** One transcript from the blob store, read by turn. */
function TranscriptBlob({ hash }: { hash: string }) {
  const blob = useBlob(hash);
  const transcript = useMemo(
    () => (blob.status === "ready" ? parseTranscript(blob.blob.text) : undefined),
    [blob],
  );
  return (
    <>
      {blob.status === "loading" && <Skeleton height={160} />}
      {blob.status === "failed" && <p className="sf-muted">Couldn't load it: {blob.error}</p>}
      {transcript && <TranscriptView transcript={transcript} />}
    </>
  );
}

/** A transcript an older server linked from an evidence card. */
function TranscriptPanel({ link }: { link: EvidenceLink }) {
  return (
    <Section title={link.label ?? "Agent transcript"} aside={<Hash value={link.hash} />}>
      <TranscriptBlob hash={link.hash} />
    </Section>
  );
}

const tokens = (n: number | undefined) =>
  n === undefined ? "–" : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

/** Each agent stage attempt from the run's events: harness, model, outcome, tokens and cost. */
function StageAttempts({ run }: { run: RunDetail }) {
  const attempts = run.stageRuns ?? [];
  if (attempts.length === 0) return null;
  return (
    <Section title="Agent stage attempts">
      <table className="sf-table">
        <thead>
          <tr>
            <th scope="col">Stage</th>
            <th scope="col">Harness · model</th>
            <th scope="col">Outcome</th>
            <th scope="col">Active</th>
            <th scope="col">Tokens in / out</th>
            <th scope="col">Cost</th>
          </tr>
        </thead>
        <tbody>
          {attempts.map((a) => (
            <tr key={attemptKey(a)} data-attempt={attemptKey(a)}>
              <th scope="row">
                <code>{a.stageId}</code>
                {a.branch && <span className="sf-muted"> branch {a.branch}</span>}
                {a.attempt > 1 && <span className="sf-muted"> attempt {a.attempt}</span>}
              </th>
              <td>
                {a.harness ?? "–"}
                {a.model && <span className="sf-muted"> · {a.model}</span>}
              </td>
              <td>
                <span
                  className="sf-s"
                  data-s={
                    a.state === "succeeded" ? "pass" : a.state === "running" ? "running" : "fail"
                  }
                >
                  {a.state}
                </span>
                {a.error && <span className="sf-muted"> · {a.error}</span>}
              </td>
              <td className="sf-mono">
                {a.activeMs === undefined ? "–" : minutes(Math.round(a.activeMs / 60_000))}
              </td>
              <td className="sf-mono">
                {tokens(a.inputTokens)} / {tokens(a.outputTokens)}
              </td>
              <td className="sf-mono">{a.costUsd === undefined ? "–" : money(a.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

function ContextProvenance({ attempts }: { attempts: AttemptContextProvenance[] }) {
  const viewer = useViewer();
  return (
    <Section title="Context provenance">
      <table className="sf-table">
        <thead>
          <tr>
            <th scope="col">Stage attempt</th>
            <th scope="col">Records in the context pack</th>
          </tr>
        </thead>
        <tbody>
          {attempts.map(({ stage, leaseId, records }) => (
            <tr key={leaseId}>
              <th scope="row">
                <code>{stage.id}</code> attempt {stage.attempt}
                {stage.iteration !== undefined && <span> · iteration {stage.iteration}</span>}
                {stage.branch && <span> · branch {stage.branch}</span>}
                <div className="sf-muted sf-mono">{leaseId}</div>
              </th>
              <td>
                <ul>
                  {records.map(({ id, revision }) => (
                    <li key={`${id}:${revision}`}>
                      {viewer.mode === "team" ? (
                        <Link to="/context/$recordId" params={{ recordId: id }}>
                          <code>{id}</code>
                        </Link>
                      ) : (
                        <code>{id}</code>
                      )}{" "}
                      · revision {revision}
                    </li>
                  ))}
                </ul>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

export function TraceTab({ run }: { run: RunDetail }) {
  const linked = run.transcripts ?? [];
  const perAttempt = run.stageTranscripts;
  const provenance = run.contextProvenance ?? [];
  if (
    !run.trace &&
    linked.length === 0 &&
    provenance.length === 0 &&
    (perAttempt?.length ?? 0) === 0 &&
    (run.stageRuns?.length ?? 0) === 0
  )
    return <p className="sf-muted">No trace recorded for this run yet.</p>;
  const steps = run.trace?.children?.map(toCostSteps) ?? [];
  return (
    <div className="sf-stack">
      <StageAttempts run={run} />
      {provenance.length > 0 && <ContextProvenance attempts={provenance} />}
      {perAttempt ? (
        <Section title="Transcripts, one per stage attempt">
          <StageTranscripts
            rows={attemptTranscripts(perAttempt, run.stageRuns)}
            renderTranscript={(hash) => <TranscriptBlob hash={hash} />}
          />
        </Section>
      ) : (
        <>
          {linked.map((t) => (
            <TranscriptPanel key={t.hash} link={t} />
          ))}
          {run.stageRuns && linked.length === 0 && (
            <p className="sf-muted">
              No transcript is linked to this run. This server sends no per-attempt transcripts (it
              is older than Wave 8), so only an evidence card's link would show here.
            </p>
          )}
        </>
      )}
      {run.trace && (
        <>
          <TraceWaterfall root={run.trace} startedAt={run.startedAt} title="Trace" />
          <CostWaterfall steps={steps} task={run.title} title="Cost by step" maxHeight={420} />
        </>
      )}
    </div>
  );
}
