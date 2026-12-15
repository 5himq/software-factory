import type {
  Actor,
  CostEstimate,
  FactoryEvent,
  Principal,
  RiskTier,
  Sha256,
  WorkflowsResponse,
} from "@agentrail/contracts";
import type { CatalogFact } from "@agentrail/server";
import type { BlobStore, WorkItemRequest } from "@agentrail/workflow";
import { type Change, type Gate, type GateResult, gates, type Task } from "./executor.ts";
import { type ModelKey, now } from "./model.ts";
import { digest } from "./storage.ts";

const reviewPolicy = {
  count: 1,
  decisions: ["approve", "reject", "request_changes"],
  channels: ["web", "mobile_push"],
  exclude: ["agent"],
};
export const config = JSON.stringify({
  approvals: {
    review: reviewPolicy,
    review_medium: { ...reviewPolicy, require: { view_artifact: true } },
    review_high: { ...reviewPolicy, channels: ["web"], require: { view_artifact: true } },
  },
});
const stages = [
  { id: "triage", kind: "agent" },
  { id: "implement", kind: "agent" },
  { id: "verify", kind: "gate", gates: [...gates] },
  { id: "review", kind: "approval", approval: "review" },
  { id: "apply", kind: "effect" },
];
export const workflows: WorkflowsResponse = ["dev.issue-to-pr"].map((name) => ({
  name,
  version: 1,
  digest: digest(config),
  source: { path: `workflows/${name}.yaml` },
  stages,
  intake: [{ source: "web" }],
}));
export const stage = (id: string, attempt = 1) => ({ id, attempt });
export function estimate(key: Pick<ModelKey, "authKind" | "provider" | "label">): CostEstimate {
  const usd = key.authKind === "subscription" ? 0 : 0.16;
  return {
    usd: { low: usd / 4, expected: usd, high: usd * 4 },
    minutes: { low: 1, expected: 4, high: 9 },
    basis: {
      kind: "prices",
      note: `Planning estimate for ${key.provider} (${key.label}, ${key.authKind}). Provider billing is direct. Platform markup $0.`,
    },
    byStage: [{ stage: "implement", usd, minutes: 4 }],
  };
}
export function batch(runId: string) {
  const facts: CatalogFact[] = [];
  const add = <T extends FactoryEvent["type"]>(
    type: T,
    payload: Extract<FactoryEvent, { type: T }>["payload"],
    actor: Actor = { kind: "system", component: "coordinator" },
  ) => {
    facts.push({ stream: `run:${runId}`, type, typeVersion: 1, actor, payload });
  };
  return { facts, add };
}
export type Batch = ReturnType<typeof batch>;
export function intake(b: Batch, task: Task, wi: string, req: WorkItemRequest, cost: CostEstimate) {
  const runId = task.runId;
  b.add("work_item.created", {
    workItem: {
      id: wi,
      title: req.title,
      ...(req.body && { body: req.body }),
      source: { type: req.source.type },
      requester: req.requester,
      repo: task.repo,
      domain: "software",
      createdAt: now(),
      dedupeKey: req.dedupeKey,
      ...(req.labels && { labels: req.labels }),
    },
  });
  b.facts[0]!.stream = `work_item:${wi}`;
  b.add("run.created", {
    runId,
    workItemId: wi,
    template: { name: req.workflow ?? "dev.issue-to-pr", version: 1, digest: digest(config) },
    configDigest: digest(config),
    initiator: req.requester,
    params: {
      estimate: cost,
      executorMode: task.executorMode,
      modelKeyId: task.modelKeyId,
      repoId: task.repoId,
    },
  });
  b.add("run.status_changed", { runId, from: "queued", to: "running", stage: stage("triage") });
  b.add("stage.started", { runId, stage: stage("triage"), kind: "agent" });
  b.add("stage.completed", { runId, stage: stage("triage"), outcome: "succeeded" });
}
export async function gatePass(
  b: Batch,
  task: Task,
  blobs: BlobStore,
  hash: string,
  passId: string,
  checks: readonly { gate: Gate; result: GateResult; evidence: string }[],
  baseSha?: string,
) {
  const base = {
    runId: task.runId,
    stage: stage("verify", task.revision),
    artifactHash: hash,
    passId,
  };
  const plan = checks.map(({ gate }) => ({
    gate,
    kind: "command" as const,
    enforcement: "hard_mandatory" as const,
    tier: "execution" as const,
  }));
  b.add("gate.pass_started", {
    ...base,
    trigger: "submit",
    gates: plan.map((p) => p.gate),
    plan,
    ...(baseSha && { baseSha }),
  });
  for (const { gate, result, evidence: log } of checks) {
    if (!log?.trim() || !["pass", "fail", "error", "inconclusive", "skipped"].includes(result))
      throw Error("Missing gate evidence");
    const hash = await blobs.put(log, "text/plain");
    b.add(
      "gate.result_recorded",
      {
        ...base,
        gate,
        kind: "command",
        enforcement: "hard_mandatory",
        result: result === "skipped" ? "inconclusive" : result,
        ...(baseSha && { baseSha }),
        definitionDigest: digest(gate),
        cached: false,
        execution: 1,
        summary: log.split("\n")[0]?.slice(0, 256) ?? gate,
        evidence: [{ hash, kind: "log", label: `${gate} log` }],
      },
      { kind: "system", component: "verifier" },
    );
  }
  const stopped =
    checks.find((c) => c.result === "fail") ??
    checks.find((c) => c.result === "error") ??
    checks.find((c) => c.result !== "pass");
  b.add(
    "gate.pass_completed",
    stopped
      ? {
          ...base,
          outcome:
            stopped.result === "fail"
              ? "failed"
              : stopped.result === "error"
                ? "error"
                : "inconclusive",
          stoppedAt: stopped.gate,
        }
      : { ...base, outcome: "satisfied" },
  );
}
export type ReviewChange = Change & { riskTier?: RiskTier };

export function usageFields(telemetry: Change["telemetry"]) {
  if (!telemetry) return {};
  const { harness: _h, model: _m, ...usage } = telemetry;
  return { usage };
}

export async function recordTranscript(
  b: Batch,
  blobs: BlobStore,
  runId: string,
  revision: number,
  transcript?: string,
) {
  if (!transcript) return;
  const mediaType = "application/x-ndjson";
  b.add("artifact.recorded", {
    manifest: {
      name: "transcript",
      type: "harness/transcript",
      hash: await blobs.put(transcript, mediaType),
      mediaType,
      createdAt: now(),
      schemaVersion: 1,
      sensitivity: "restricted",
      derivedFrom: [],
      producedBy: { runId, stage: stage("implement", revision) },
      sizeBytes: Buffer.byteLength(transcript),
    },
  });
}

export async function review(
  b: Batch,
  task: Task,
  blobs: BlobStore,
  change: ReviewChange,
  reviewers: Principal[],
  requester: Principal | undefined,
  started = false,
  leaseId?: string,
  independent = reviewers.length > 1,
  supersedes?: Readonly<Record<string, Sha256>>,
) {
  const { runId, revision } = task,
    impl = stage("implement", revision),
    verify = stage("verify", revision),
    deadline = new Date(Date.now() + 7 * 86400000).toISOString();
  if (!started)
    b.add("stage.started", {
      runId,
      stage: impl,
      kind: "agent",
      runner: task.executorMode,
      isolation:
        task.executorMode === "e2b" || task.executorMode === "vercel" ? "microvm" : "direct",
      ...(change.telemetry && { harness: change.telemetry.harness }),
      ...(change.telemetry?.model && { model: change.telemetry.model }),
    });
  await recordTranscript(b, blobs, runId, revision, change.transcript);
  const bindsTo = [];
  const artifacts = [
    ["change", "text/diff", change.diff, "text/plain"],
    ["spec", "text/spec", change.summary, "text/markdown"],
  ] as [string, string, string, string][];
  if (change.baseSha && change.treeSha) {
    artifacts.push([
      "verification",
      "application/json",
      JSON.stringify({
        repoId: task.repoId,
        hash: digest(change.diff),
        baseSha: change.baseSha,
        treeSha: change.treeSha,
      }),
      "application/json",
    ]);
  }
  for (const [name, type, text, mediaType] of artifacts) {
    const hash = await blobs.put(text, mediaType);
    const previous = supersedes?.[name];
    b.add("artifact.recorded", {
      manifest: {
        name,
        type,
        hash,
        mediaType,
        createdAt: now(),
        schemaVersion: 1,
        sensitivity: "normal",
        derivedFrom: [],
        ...(previous && previous !== hash ? { supersedes: previous } : {}),
        producedBy: { runId, stage: impl },
        sizeBytes: Buffer.byteLength(text),
      },
    });
    bindsTo.push({ name, hash });
  }
  b.add("stage.submitted", { runId, stage: impl, artifacts: bindsTo });
  b.add("stage.completed", {
    runId,
    stage: impl,
    outcome: "succeeded",
    ...usageFields(change.telemetry),
  });
  if (leaseId) b.add("lease.released", { runId, leaseId, epoch: 1, reason: "completed" });
  b.add("run.status_changed", { runId, from: "running", to: "verifying", stage: verify });
  b.add("stage.started", { runId, stage: verify, kind: "gate" });
  await gatePass(
    b,
    task,
    blobs,
    bindsTo[0]!.hash,
    `${runId}-pass-${revision}`,
    gates.map((gate) => ({ gate, result: change.results[gate], evidence: change.evidence[gate] })),
    change.baseSha,
  );
  b.add("stage.completed", { runId, stage: verify, outcome: "succeeded" });
  const barred = independent && requester?.kind === "user" ? requester : undefined;
  const eligible = barred ? reviewers.filter((r) => r.id !== barred.id) : reviewers;
  b.add("run.risk_classified", {
    runId,
    tier: change.riskTier ?? "low",
    rule: change.riskTier ? "triage" : "default",
  });
  b.add("approval.requested", {
    runId,
    stage: stage("review", revision),
    approvalId: `${runId}-review-${revision}`,
    policy: change.riskTier && change.riskTier !== "low" ? `review_${change.riskTier}` : "review",
    bindsTo,
    quorum: [{ group: "reviewers", required: 1, eligible }],
    excluded: barred ? [barred] : [],
    expiresAt: deadline,
  });
  const pending = {
    runId,
    from: "verifying",
    to: "awaiting_approval",
    stage: stage("review", revision),
    reason: "approval_required",
  } as const;
  if (!eligible.length) {
    b.add("run.status_changed", {
      ...pending,
      waiting: { owner: { kind: "system", id: "coordinator" }, deadline },
      detail: "Waiting for a workspace admin to add an independent reviewer after signup.",
    });
    return;
  }
  b.add("run.status_changed", {
    ...pending,
    waiting: { owner: eligible[0] ?? requester ?? { kind: "system", id: "coordinator" }, deadline },
    detail: gates.every((g) => change.results[g] === "pass")
      ? "Review the plan and verified diff."
      : "Mandatory checks are unresolved. Request changes or rerun verification.",
  });
}
