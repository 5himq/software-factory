import { fromValue } from "@agentrail/cel";
import {
  type Limits,
  type LoopStage,
  loopBranchKeys,
  type Stage,
  type StageInstance,
} from "@agentrail/contracts";
import { parseDuration } from "@agentrail/gates";
import type { CelScope } from "./cel.ts";
import { producedBy } from "./spawn.ts";
import type { RunView } from "./state.ts";

/** Body stage paths live in execution records. The pinned template retains its local ids. */
export function loopBody(loop: LoopStage): Stage[] {
  const ref = (value: string) =>
    loop.body.some((s) => value.startsWith(s.id + ".")) ? loop.id + "." + value : value;
  return loop.body.map((stage) => {
    const id = loop.id + "." + stage.id;
    const agent = <T extends { agent?: string; inputs?: string[] }>(body: T) => ({
      ...body,
      agent: body.agent ?? stage.id,
      ...(body.inputs && { inputs: body.inputs.map(ref) }),
    });
    if (stage.kind === "agent")
      return {
        ...agent(stage),
        id,
        ...(stage.on_gate_fail && {
          on_gate_fail: {
            ...stage.on_gate_fail,
            feedback_to: loop.id + "." + stage.on_gate_fail.feedback_to,
          },
        }),
      };
    if (stage.kind === "fanout") return { ...stage, id, stage: agent(stage.stage) };
    if (stage.kind === "gate" && stage.input) return { ...stage, id, input: ref(stage.input) };
    return { ...stage, id };
  });
}

export function executionStages(stages: readonly Stage[]) {
  return stages.flatMap((stage) => (stage.kind === "loop" ? [stage, ...loopBody(stage)] : [stage]));
}

export function loopBranch(runId: string, stage: StageInstance) {
  if (stage.iteration === undefined || !stage.branch) return undefined;
  const loopId = stage.id.split(".")[0] as string;
  return { runId, loopId, iteration: stage.iteration, branch: Number(stage.branch.slice(1)) };
}

export function branchResources(runId: string, stage: StageInstance) {
  const identity = loopBranch(runId, stage);
  return identity && loopBranchKeys(identity);
}

export function iterationPath(stage: StageInstance) {
  return stage.iteration === undefined ? stage.id : stage.id + ".i" + stage.iteration;
}

export function loopScope(
  scope: CelScope,
  id: string,
  generation: number,
  withoutGain: number,
): CelScope {
  const progress = { generation, generations_without_gain: withoutGain };
  return {
    shapes: { ...scope.shapes, [id]: fromValue(progress) },
    bindings: { ...scope.bindings, [id]: progress },
    ...(scope.artifacts && { artifacts: scope.artifacts.filter((name) => name !== id) }),
  };
}

export function loopLimits(loop: LoopStage, parent: Limits) {
  const totalUsd = Math.min(
    parent.max_cost_usd ?? Infinity,
    loop.total_budget?.max_cost_usd ?? Infinity,
  );
  const totalMs = Math.min(
    (parent.max_hours ?? Infinity) * 3600000,
    (parent.max_minutes ?? Infinity) * 60000,
    parseDuration(loop.total_budget?.max_duration ?? "") ?? Infinity,
  );
  return {
    totalUsd,
    totalMs,
    iterationUsd: Math.min(totalUsd, loop.iteration_budget?.max_cost_usd ?? Infinity),
    iterationMs: Math.min(
      totalMs,
      parseDuration(loop.iteration_budget?.max_duration ?? "") ?? Infinity,
    ),
  };
}

export function splitOutputRef(ref: string) {
  const dot = ref.lastIndexOf(".");
  return dot < 0 ? { name: ref } : { producer: ref.slice(0, dot), name: ref.slice(dot + 1) };
}
export function loopOutput(view: RunView, ref: string) {
  const { producer, name } = splitOutputRef(ref);
  if (producer && name === "best" && view.loopResults?.[producer]) {
    const best = view.loopResults[producer]?.best;
    return view.versions.find((a) => a.hash === best?.hash && a.name === best?.name);
  }
  return producer ? producedBy(view, producer, name) : view.artifacts[name];
}
