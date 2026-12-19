import type {
  GateRow,
  MobileWorkspaceSummary,
  RunActionRequest,
  RunDetailResponse,
  RunSummary,
} from "@agentrail/contracts";
import { isTerminalRunStatus } from "../model/navigation.ts";

export type OperatorAction = Exclude<RunActionRequest, { kind: "decide" | "revert" }>;
export function canOperate(role?: MobileWorkspaceSummary["role"]) {
  return role === "maintainer" || role === "admin" || role === "owner";
}

export function overrideFor(gate: GateRow, run: RunSummary) {
  if (gate.state !== "done" || isTerminalRunStatus(run.status)) return;
  if (gate.result === "inconclusive") return "resolve_gate";
  if (
    run.status === "blocked" &&
    gate.enforcement === "soft_mandatory" &&
    (gate.result === "fail" || gate.result === "error")
  )
    return "waive_gate";
}

export function permits(
  detail: RunDetailResponse,
  action: OperatorAction,
  viewed: readonly string[],
) {
  const { run, question } = detail;
  switch (action.kind) {
    case "retry":
      return run.status === "blocked" || run.status === "failed";
    case "cancel":
      return !isTerminalRunStatus(run.status);
    case "answer":
      return question?.questionId === action.questionId && !!action.text.trim();
    case "guide":
      return (
        (run.status === "running" || run.status === "blocked") &&
        (!action.live || run.status === "running") &&
        !!action.message.trim() &&
        action.message.length <= 4000
      );
    case "rerun_gate":
      return detail.evidence[0]?.gates.some((g) => g.name === action.gate && g.state === "done");
    case "resolve_gate":
    case "waive_gate":
      return (
        action.reason.trim().length >= 10 &&
        (run.riskTier === "low" ||
          (run.riskTier === "medium" && viewed.includes(action.artifactHash))) &&
        detail.evidence[0]?.gates.some(
          (g) =>
            g.name === action.gate &&
            g.artifactHash === action.artifactHash &&
            overrideFor(g, run) === action.kind,
        )
      );
  }
}

export function previewTarget(detail: RunDetailResponse) {
  const change = detail.artifacts?.findLast(
    (a) => !a.supersededBy && !a.stage.branch && a.type === "git/change",
  );
  if (change?.git) return { artifactHash: change.hash, headSha: change.git.headSha };
  const artifact = detail.run.artifact;
  if (artifact?.git) return { artifactHash: artifact.hash, headSha: artifact.git.commit };
}

export function browserUrl(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password)
      return url.href;
  } catch {
    return;
  }
}

type TraceSpan = { label: string; start: number; end: number };
export function eventTrace(events: RunDetailResponse["events"]) {
  const spans: TraceSpan[] = [];
  const active = new Map<string, TraceSpan>();
  for (const { occurredAt, type, payload } of events) {
    const at = Date.parse(occurredAt);
    if (!Number.isFinite(at) || !("stage" in payload) || !payload.stage) continue;
    const stage = payload.stage;
    if (typeof stage !== "object" || !("id" in stage)) continue;
    const label = [
      stage.id,
      stage.branch,
      `#${stage.attempt}`,
      stage.iteration && `iteration ${stage.iteration}`,
    ]
      .filter(Boolean)
      .join(" ");
    if (type === "stage.started") {
      const span = { label, start: at, end: at };
      active.set(label, span);
      spans.push(span);
    } else {
      const span = active.get(label);
      if (span) span.end = Math.max(span.end, at);
      if (type === "stage.completed" || type === "stage.submitted") active.delete(label);
    }
  }
  return spans;
}

// Harness sequences are ordinal, not timestamps. Never infer elapsed time from token counts.
export function transcriptTrace(text: string) {
  const spans: TraceSpan[] = [];
  const active = new Map<string, TraceSpan>();
  for (const line of text.split("\n")) {
    try {
      const e = JSON.parse(line);
      if (!e || !Number.isSafeInteger(e.seq) || !Number.isSafeInteger(e.turn)) continue;
      const key = `${e.turn}/${e.callId ?? ""}`;
      if (e.type === "turn.started" || e.type === "tool.started") {
        const label =
          e.type === "turn.started" ? `Turn ${e.turn}` : String(e.name ?? "Tool").slice(0, 100);
        const span = { label, start: e.seq, end: e.seq };
        spans.push(span);
        active.set(key, span);
      } else if (
        e.type === "turn.completed" ||
        e.type === "tool.completed" ||
        e.type === "turn.failed"
      ) {
        const span = active.get(key);
        if (span) span.end = Math.max(e.seq, span.start);
        active.delete(key);
      }
    } catch {
      /* A truncated final line is not a complete event. */
    }
  }
  return spans;
}
