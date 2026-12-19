import type { SpawnStage, StageInstance } from "@agentrail/contracts";
import { iterationPath } from "../loop.ts";
import {
  checkTaskList,
  childCap,
  outputOf,
  SPAWN_LIMITS,
  SPAWN_RETRY_MS,
  SPAWN_TRIES,
  type SpawnResultBody,
  singleTask,
  spawnedIds,
  spawnKey,
  spawnTimerId,
  TASKS_TYPE,
  taskListOf,
} from "../spawn.ts";
import {
  authorizeSpawnHandoff,
  scopedSpawnStage,
  spawnOutputSensitivity,
} from "../spawn-inputs.ts";
import { stageCompleted } from "./artifacts.ts";
import type { RunCommand } from "./commands.ts";
import { type DecisionContext, emit } from "./context.ts";
import { block, setTimer, status } from "./status.ts";

/** Whether the run is a spawned child waiting for what it depends on, not yet started. */
export function waitsOnDependency(m: DecisionContext): boolean {
  const cur = m.s.current;
  return cur.kind === "blocked" && cur.reason === "waiting_on_dependency";
}

/**
 * The first run a spawned child depends on whose change hasn't merged, with the sentence its
 * block says; undefined when none is in its way. A child whose lineage the engine couldn't read
 * waits: it never starts ahead of a dependency it can't see.
 */
export function unmetDependency(
  m: DecisionContext,
): { workItemId?: string; sentence: string } | undefined {
  if (m.s.parentRunId === undefined) return undefined;
  const lineage = m.deps.lineage?.get(m.s.runId);
  if (!lineage)
    return {
      sentence: "What this spawned run depends on couldn't be read yet; it is looked at again.",
    };
  const first = lineage.dependencies.find((d) => d.state !== "merged");
  if (!first) return undefined;
  const name = `${first.title.slice(0, 120)} (${first.workItemId})`;
  return {
    workItemId: first.workItemId,
    sentence:
      first.state === "ended"
        ? `It depends on ${name}, whose run ended without merging its change.`
        : `It starts once ${name} has merged its change.`,
  };
}

/**
 * Starts a run's first stage, once nothing it depends on is in its way: a spawned child waits
 * blocked as `waiting_on_dependency`, naming the first dependency that hasn't merged, and is
 * looked at again whenever one of them merges or a person retries.
 */
export function startRun(m: DecisionContext) {
  const waiting = unmetDependency(m);
  if (!waiting) return m.advance(m, "");
  const cur = m.s.current;
  // Waiting on the same one as before: nothing new to say.
  if (
    cur.kind === "blocked" &&
    cur.reason === "waiting_on_dependency" &&
    cur.dependsOn === waiting.workItemId
  )
    return;
  block(m, "waiting_on_dependency", waiting.sentence.slice(0, 500), {
    blocked: waiting.workItemId === undefined ? {} : { dependsOn: waiting.workItemId },
  });
}

/** Asks for a planned stage's children to be created, `inMs` from now (domain.ts). */
function requestChildren(m: DecisionContext, instance: StageInstance, n: number, inMs: number) {
  setTimer(m, spawnTimerId(m.s.runId, instance, n), "wait", m.now + inMs, { stage: instance });
}

/**
 * Enters a spawn stage: its children are planned, whole, before any is created. The task list is
 * checked in this transaction (its schema, its ids, every `dependsOn`, cycles, the stage's cap,
 * each task's params against the child workflow's) with the lineage's depth; a list that fails
 * any of it creates nothing and blocks the run, saying why. A list that passes is recorded once
 * (`spawn.planned`), with the ids each child's dedupe key gives it, and its children are asked
 * of the outbox. A stage entered again (a retry after its children couldn't be created) asks for
 * the same plan's children again: it never plans twice.
 *
 * The plan pins what its children are made from (P2-F77, M4): the list by its hash, read from the
 * stage `from` names when it names one (`taskListOf`), and the child workflow by the version this
 * run's configuration resolved.
 */
export function startSpawn(
  m: DecisionContext,
  stage: SpawnStage,
  attempt: number,
): "started" | "blocked" {
  stage = scopedSpawnStage(stage, m.config.definition.spec.stages);
  const instance = { id: stage.id, attempt, ...(m.s.loop && { iteration: m.s.loop.iteration }) };
  status(m, "running", { reason: "stage_started", stage: instance });
  emit(m, "stage.started", { runId: m.s.runId, stage: instance, kind: "spawn" });
  const refused = (detail: string): "blocked" => {
    const message = detail.slice(0, 500);
    stageCompleted(m, instance, "failed", undefined, { code: "spawn_refused", message });
    block(m, "policy_denied", message, { stage: instance });
    return "blocked";
  };
  // The list the stage names: for `<stage>.<output>`, the one that stage wrote, whatever a later
  // stage wrote under the same name (P2-F77, M4).
  const list = stage.from === undefined ? undefined : taskListOf(m.s, stage.from);
  const planned = m.s.spawned?.[iterationPath(instance)];
  if (planned) {
    if (planned.tasks !== list?.hash)
      return refused(
        `${stage.id} planned its children from another version of ${stage.from ?? "its work item"}; a stage plans once.`,
      );
    requestChildren(m, instance, 1, 0);
    return "started";
  }
  // How deep the lineage is already: a run intake started is at 0.
  const depth = m.s.parentRunId === undefined ? 0 : m.deps.lineage?.get(m.s.runId)?.depth;
  if (depth === undefined)
    return refused(`${stage.id} can't spawn: this run's lineage couldn't be read. Retry.`);
  if (depth >= SPAWN_LIMITS.maxDepth)
    return refused(
      `${stage.id} can't spawn: this run is ${depth} spawns deep, and a lineage goes at most ${SPAWN_LIMITS.maxDepth} deep.`,
    );
  let tasks: ReturnType<typeof singleTask>[];
  if (stage.from === undefined) tasks = [singleTask(m.s, stage)];
  else {
    if (!list || list.type !== TASKS_TYPE)
      return refused(`${stage.id} spawns from ${stage.from}, and the run has no such task list.`);
    const checked = checkTaskList(
      m.deps.contents.get(list.hash),
      childCap(stage),
      m.config.spawns?.[stage.id]?.params,
      m.config.spawns?.[stage.id]?.paramShape,
    );
    if (!checked.ok)
      return refused(
        `${stage.id} creates no child: ${checked.problems.slice(0, 3).join("; ")}${checked.problems.length > 3 ? `; and ${checked.problems.length - 3} more` : ""}.`,
      );
    tasks = checked.tasks;
  }
  const target = m.config.spawns?.[stage.id];
  const template = target?.workflow ?? stage.template;
  const inherited = spawnOutputSensitivity(m.s.inputs);
  if (inherited === "restricted" && !target?.inputs?.length)
    return refused("A restricted run requires typed handoffs for its children.");
  const inputs =
    target?.inputs?.map((input) => ({
      ...input,
      sensitivity: spawnOutputSensitivity(m.s.inputs, input.sensitivity),
    })) ?? [];
  if (stage.inputs?.length && !target?.inputs?.length)
    return refused("Missing compiled spawn inputs.");
  const children = [];
  for (const task of tasks) {
    const ids = spawnedIds(spawnKey(m.s.runId, iterationPath(instance), task.id));
    const bindings = authorizeSpawnHandoff(
      m.deps.handoffs,
      {
        parentRunId: m.s.runId,
        childRunId: ids.runId,
        workflow: template,
        caller: m.s.workItem.requester,
      },
      inputs,
      (input) => outputOf(m.s, input.ref),
    );
    if (!bindings.ok) return refused(bindings.error.message);
    const { bindings: approved, destination } = bindings.value;
    if (
      destination &&
      !m.directory?.owners(destination.repo).some((group) => group.id === destination.teamId)
    )
      return refused("The destination team does not own the handoff repository.");
    children.push({
      ...ids,
      task: task.id,
      title: approved.length ? task.id : task.title.slice(0, 200) || task.id,
      dependsOn: [...(task.dependsOn ?? [])],
      ...(approved.length && { inputs: approved }),
    });
  }
  emit(m, "spawn.planned", {
    runId: m.s.runId,
    stage: instance,
    template,
    ...(list === undefined ? {} : { tasks: list.hash }),
    children,
  });
  requestChildren(m, instance, 1, 0);
  return "started";
}

/**
 * The creation's answer: every planned child exists (the stage completes, and the run goes on:
 * it doesn't wait for its children), or it couldn't run and is asked for again, or it can't be
 * done as planned and the run blocks, saying why.
 */
export function onSpawned(m: DecisionContext, cmd: Extract<RunCommand, { type: "spawn_result" }>) {
  const cur = m.s.current;
  if (cur.kind !== "spawn") return;
  const plan = m.s.spawned?.[iterationPath(cur.stage)];
  const request = plan?.request;
  if (!plan || !request || request.timer !== cmd.timerId) return;
  const r: SpawnResultBody = cmd.result ?? {
    ok: false,
    error: { code: "invalid_result", message: "the creation gave no answer" },
    retryable: true,
  };
  if ("skipped" in r) return;
  const made = r.ok ? new Set(r.children.map((c) => c.runId)) : undefined;
  const missing = made ? plan.children.filter((c) => !made.has(c.runId)) : [];
  if (r.ok && missing.length === 0) {
    stageCompleted(m, cur.stage, "succeeded");
    return m.advance(m, cur.stage.id);
  }
  const error = r.ok
    ? { code: "spawn_incomplete", message: `${missing.length} planned children weren't created` }
    : r.error;
  const again = r.ok || r.retryable;
  if (again && request.n < SPAWN_TRIES)
    return requestChildren(m, cur.stage, request.n + 1, SPAWN_RETRY_MS * 2 ** (request.n - 1));
  const detail =
    `The children of ${cur.stage.id} couldn't be created: ${error.message}. Retry asks for them again.`.slice(
      0,
      500,
    );
  stageCompleted(m, cur.stage, "failed", undefined, { code: error.code, message: detail });
  block(m, "policy_denied", detail, { stage: cur.stage });
}
