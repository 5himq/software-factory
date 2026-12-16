/**
 * Timeline: narrative (AgentTrail over the stages), compact (one line per event), or raw
 * (the events as JSON).
 */
import { useState } from "react";
import { AgentTrail, type TrailStep } from "@/components/ui/agent-trail";
import { CodeBlock } from "@/components/ui/code-block";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { clock } from "@/lib/format";
import type { RunDetail, StageSummary, TimelineEntry } from "@/model/types";

type View = "narrative" | "compact" | "raw";

function belongsTo(stage: StageSummary, e: TimelineEntry): boolean {
  if (e.actor === stage.id) return true;
  if (stage.kind === "gate" && e.kind === "gate") return true;
  if (stage.kind === "approval" && (e.kind === "approval" || e.kind === "human")) return true;
  if (stage.kind === "loop" && e.kind === "gate") return false;
  return false;
}

export function toTrail(run: RunDetail): TrailStep[] {
  return run.stages.map((s) => {
    const entries = run.timeline.filter((e) => belongsTo(s, e));
    const state: TrailStep["state"] =
      s.state === "skipped"
        ? "declined"
        : s.state === "waiting"
          ? "waiting"
          : s.state === "failed"
            ? "failed"
            : s.state === "running"
              ? "running"
              : s.state === "done"
                ? "done"
                : "pending";
    const step: TrailStep = {
      id: s.id,
      title: `${s.id}${s.note ? ` · ${s.note}` : ""}`,
      state,
      gate: s.kind === "approval",
      substeps: entries.map((e) => ({ id: e.id, title: e.text, detail: clock(e.at) })),
    };
    if (state === "running") {
      step.status = s.kind === "loop" ? "Searching" : "Working";
      step.startedAt = run.updatedAt;
    }
    if (state === "waiting" && s.kind === "approval")
      step.ask = `Approve ${run.artifact?.type ?? "the artifact"} version ${run.artifact?.version ?? ""}`;
    return step;
  });
}

export function TimelineTab({ run }: { run: RunDetail }) {
  // A verify-only run has one stage; its events read better one per line
  const [view, setView] = useState<View>(run.verifyOnly ? "compact" : "narrative");
  return (
    <div className="sf-timeline">
      <SegmentedControl<View>
        size="sm"
        aria-label="Timeline view"
        value={view}
        onChange={setView}
        options={[
          { value: "narrative", label: "Narrative" },
          { value: "compact", label: "Compact", count: run.timeline.length },
          { value: "raw", label: "Raw" },
        ]}
      />
      {view === "narrative" && (
        <AgentTrail
          title={run.title}
          agent={{ name: run.template.name }}
          steps={toTrail(run)}
          labels={{ waiting: "Needs a person", approval: "Approval" }}
        />
      )}
      {view === "compact" && (
        <ol className="sf-events">
          {run.timeline.map((e) => (
            <li key={e.id} data-kind={e.kind}>
              <time className="sf-mono sf-muted">{clock(e.at)}</time>
              <span className="sf-events__actor">{e.actor}</span>
              <span>
                {e.text}
                {e.detail && <span className="sf-muted"> · {e.detail}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
      {view === "raw" && (
        <CodeBlock
          language="json"
          filename={`${run.id}.events.json`}
          maxHeight={480}
          code={JSON.stringify(
            run.timeline.map((e) => ({
              type: e.event,
              stream: `run:${run.id}`,
              occurredAt: new Date(e.at).toISOString(),
              actor: e.actor,
              payload: { text: e.text, detail: e.detail },
            })),
            null,
            2,
          )}
        />
      )}
    </div>
  );
}
