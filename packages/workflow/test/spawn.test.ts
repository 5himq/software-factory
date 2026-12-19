/**
 * Spawn (P2-40b, spawn.ts): a `spawn` stage plans its children from a `factory/tasks` list,
 * checked whole before any is created, records the plan once (`spawn.planned`), and creates each
 * child through the coordinator (`WorkItemRequest.spawn`) with the parent's requester, initiator
 * and risk floor. A child waits blocked as `waiting_on_dependency` until what it depends on has
 * merged. A restart between two children creates none twice.
 *
 * The workflow engine, its coordinator and its scheduler run in one process with a scripted
 * executor; the "planner" agent's task list is what each test gives it.
 */
import type { EventEnvelope, FactoryEvent, Principal } from "@agentrail/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  type AgentStageExecutor,
  checkTaskList,
  compileFactory,
  type DomainDeps,
  decideRun,
  type FactoryDocument,
  foldLog,
  foldRun,
  inDependencyOrder,
  integersAsBigint,
  type Lineage,
  loadLineage,
  memoryBlobStore,
  memoryStore,
  type RunCommand,
  type RunView,
  runDomain,
  runIdFor,
  SPAWN_LIMITS,
  scriptedExecutor,
  spawnedIds,
  spawnKey,
  type WorkItemRequest,
  workItemIdFor,
} from "../src/index.ts";
import {
  factoryYaml,
  loadAgent,
  REPO,
  reviewer,
  runnerYaml,
  type SetupOptions,
  setup,
} from "./fixture.ts";

const PRIYA: Principal = { kind: "user", id: "priya" };

const ofType = (events: FactoryEvent[], type: string) => events.filter((e) => e.type === type);
const payloads = <T>(events: FactoryEvent[], type: string) =>
  ofType(events, type).map((e) => e.payload as T);

/** The envelope fields a redelivered event needs to look like a later event of the same stream. */
function later(events: readonly EventEnvelope[], event: EventEnvelope): EventEnvelope {
  const last = events.at(-1);
  if (!last) throw new Error("the run wrote no events");
  const at = Date.parse(last.occurredAt) + 1000;
  return {
    ...event,
    id: `${last.node}:${last.seq + 1}` as EventEnvelope["id"],
    seq: last.seq + 1,
    hlc: `${String(at).padStart(16, "0")}-0000000000-${last.node}`,
    occurredAt: new Date(at).toISOString(),
  };
}

/** Triage (so the parent has a risk tier), a planner that writes the task list, then the spawn. */
const planFlow = (spawn: Record<string, unknown> = {}): FactoryDocument => ({
  file: ".factory/workflows/plan.yaml",
  data: {
    apiVersion: "factory/v1beta1",
    kind: "WorkflowTemplate",
    metadata: { name: "acme.plan", version: 1 },
    spec: {
      artifacts: {
        triage: { type: "factory/triage" },
        tasks: { type: "factory/tasks" },
      },
      stages: [
        { id: "triage", kind: "agent", outputs: ["triage"] },
        { id: "plan", kind: "agent", agent: "planner", inputs: ["triage"], outputs: ["tasks"] },
        { id: "fan", kind: "spawn", template: "acme.task", from: "tasks", ...spawn },
      ],
    },
  },
});

/** What each child runs: a change, its review, and the merge that review allows. */
const taskFlow: FactoryDocument = {
  file: ".factory/workflows/task.yaml",
  data: {
    apiVersion: "factory/v1beta1",
    kind: "WorkflowTemplate",
    metadata: { name: "acme.task", version: 1 },
    spec: {
      params: { area: "" },
      artifacts: { change: { type: "git/change" } },
      approvals: { review: { approvers: { static: ["user:reviewer"] }, binds_to: "change" } },
      stages: [
        {
          id: "implement",
          kind: "agent",
          agent: "implementer",
          permissions: "workspace_write",
          outputs: ["change"],
        },
        { id: "review", kind: "approval", policy: "review" },
        { id: "merge", kind: "effect", effector: "github.merge_pull_request", input: "change" },
      ],
    },
  },
};

/**
 * The task workflow with an integer param, as its YAML reader gives it: `retries: 3` keeps its
 * integer type in the typed twin, so CEL and the coordinator type it `int`.
 */
const intTaskFlow: FactoryDocument = (() => {
  const data = taskFlow.data as { spec: Record<string, unknown> };
  const withRetries = { ...data, spec: { ...data.spec, params: { area: "", retries: 3 } } };
  return { ...taskFlow, data: withRetries, typed: integersAsBigint(withRetries) };
})();

const THREE = {
  tasks: [
    { id: "schema", title: "Add the settings table" },
    { id: "api", title: "Serve the settings", dependsOn: ["schema"], params: { area: "api" } },
    { id: "docs", title: "Document the settings", labels: ["docs"] },
  ],
};

/**
 * The scripted executor, with each `factory/tasks` output replaced by `list` (given the id of
 * the stage that writes it).
 */
function planner(
  blobs: ReturnType<typeof memoryBlobStore>,
  list: (stage: string) => unknown,
  triage: { risk: "low" | "medium" | "high" } = { risk: "high" },
): AgentStageExecutor {
  const inner = scriptedExecutor({ blobs, triage });
  return {
    async run(req, hooks) {
      const out = await inner.run(req, hooks);
      if (out.kind !== "submitted") return out;
      const artifacts = [];
      for (const a of out.artifacts) {
        if (a.type !== "factory/tasks") {
          artifacts.push(a);
          continue;
        }
        const text = JSON.stringify(list(req.stage.id));
        const hash = await blobs.put(text, "application/json");
        artifacts.push({ ...a, hash, mediaType: "application/json", sizeBytes: text.length });
      }
      return { ...out, artifacts };
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;

/** A factory with the plan and task workflows, on a store and blobs a restart can share. */
async function world(
  options: {
    list?: unknown;
    /** The list each stage writes, by its id, where two stages write one (instead of `list`). */
    listFor?: (stage: string) => unknown;
    spawn?: Record<string, unknown>;
    docs?: FactoryDocument[];
    store?: SetupOptions["store"];
    blobs?: ReturnType<typeof memoryBlobStore>;
    clock?: { now: number };
  } = {},
) {
  const blobs = options.blobs ?? memoryBlobStore();
  const store = options.store ?? memoryStore();
  const t = await setup({
    docs: options.docs ?? [planFlow(options.spawn), taskFlow],
    blobs,
    store,
    ...(options.clock ? { clock: options.clock } : {}),
    scheduler: {
      executor: planner(blobs, (stage) => options.listFor?.(stage) ?? options.list ?? THREE),
    },
  });
  const start = async (extra: Partial<WorkItemRequest> = {}) => {
    const runId = await t.submit({
      workflow: "acme.plan",
      requester: PRIYA,
      dedupeKey: `${REPO}#77`,
      ...extra,
    });
    await t.drain();
    return runId;
  };
  /** The planned children of the parent's `fan` stage, by task. */
  const children = async (runId: string) =>
    Object.fromEntries(
      ((await t.view(runId)).spawned?.fan?.children ?? []).map((c) => [c.task, c]),
    );
  /** Every run a spawn created: those whose `run.created` names a parent. */
  const spawned = async () =>
    payloads<{ runId: string; parentRunId?: string }>(await t.events(), "run.created").filter(
      (p) => p.parentRunId !== undefined,
    );
  return { t, blobs, store, start, children, spawned };
}

const blockedOf = (v: RunView) =>
  v.current.kind === "blocked"
    ? { reason: v.current.reason, dependsOn: v.current.dependsOn }
    : null;

describe("a three-task list with one dependency", () => {
  it("plans once, creates every child through the coordinator, and holds the dependent back", async () => {
    const { t, start, children, spawned } = await world();
    const parent = await start();
    const events = await t.events(parent);
    const kids = await children(parent);
    // One plan, with the ids each child's dedupe key gives it.
    const planned = payloads<{
      stage: unknown;
      template: string;
      tasks?: string;
      children: {
        task: string;
        title: string;
        workItemId: string;
        runId: string;
        dependsOn: string[];
      }[];
    }>(events, "spawn.planned");
    expect(planned).toHaveLength(1);
    expect(planned[0]).toMatchObject({
      stage: { id: "fan", attempt: 1 },
      // The child workflow as compile resolved it, version and all (P2-F77, M4).
      template: "acme.task@1",
      tasks: (await t.view(parent)).artifacts.tasks?.hash,
    });
    expect(planned[0]?.children).toEqual(
      THREE.tasks.map((task) => {
        const key = spawnKey(parent, "fan", task.id);
        return {
          task: task.id,
          title: task.title,
          workItemId: workItemIdFor(key),
          runId: runIdFor(key),
          dependsOn: task.dependsOn ?? [],
        };
      }),
    );
    // The parent doesn't wait for its children: the stage completes once they exist.
    expect((await t.view(parent)).status).toBe("succeeded");
    expect((await t.view(parent)).spawned?.fan?.created).toBe(true);
    expect((await spawned()).map((p) => p.runId).sort()).toEqual(
      Object.values(kids)
        .map((k) => k.runId)
        .sort(),
    );
    // Each child's work item says where it came from, and carries its task.
    const api = await t.view(kids.api?.runId ?? "");
    expect(api.workItem).toMatchObject({
      id: kids.api?.workItemId,
      title: "Serve the settings",
      source: { type: "factory.spawn", externalId: `${parent}:fan:api` },
      parent: { workItemId: (await t.view(parent)).workItem.id, runId: parent },
      params: { area: "api" },
      repo: REPO,
    });
    expect((await t.view(kids.docs?.runId ?? "")).workItem.labels).toEqual(["docs"]);
    expect(api.template.name).toBe("acme.task");
    // The two with nothing in their way run to their review; the dependent waits, named so.
    expect((await t.view(kids.schema?.runId ?? "")).status).toBe("awaiting_approval");
    expect((await t.view(kids.docs?.runId ?? "")).status).toBe("awaiting_approval");
    expect(api.status).toBe("blocked");
    expect(blockedOf(api)).toEqual({
      reason: "waiting_on_dependency",
      dependsOn: kids.schema?.workItemId,
    });
    const blocked = payloads<{ to: string; detail?: string; blocked?: unknown }>(
      await t.events(kids.api?.runId),
      "run.status_changed",
    ).find((p) => p.to === "blocked");
    expect(blocked?.blocked).toEqual({ dependsOn: kids.schema?.workItemId });
    expect(blocked?.detail).toContain("Add the settings table");
    // Nothing of the dependent started: no stage, no attempt.
    expect((await t.types(kids.api?.runId ?? "")).includes("stage.started")).toBe(false);
    // Having begun to wait, it looks once more with its dependency's row read afresh: the block
    // asks the outbox for that look, and the look is a `dependency_check`.
    const waited = ofType(await t.events(kids.api?.runId), "run.status_changed").find(
      (e) => (e.payload as { to: string }).to === "blocked",
    ) as FactoryEvent;
    const domain = runDomain(t.engine.deps);
    const recheck = { spawn: "recheck", runId: kids.api?.runId };
    expect(domain.intents?.(waited).effects).toEqual([
      { key: `recheck@${waited.id}`, request: recheck },
    ]);
    expect(
      domain.completed?.(
        {
          key: `recheck@${waited.id}`,
          request: recheck as never,
          cause: waited.id,
          stream: waited.stream,
        },
        { ok: true },
      ),
    ).toMatchObject({ stream: waited.stream, body: { type: "dependency_check" } });
    expect((await t.checkLog()).matches).toBe(true);
  });

  it("starts the dependent when its dependency's change has merged, not before", async () => {
    const { t, start, children } = await world();
    const parent = await start();
    const kids = await children(parent);
    const [schema, api, docs] = [kids.schema, kids.api, kids.docs].map((k) => k?.runId ?? "");
    // Another child merging changes nothing for it.
    expect((await t.decide(docs as string, "approve")).ok).toBe(true);
    await t.drain();
    expect((await t.view(docs as string)).merged).toBeDefined();
    expect((await t.view(api as string)).status).toBe("blocked");
    // A person's retry says what it still waits for.
    expect(await t.act(api as string, { kind: "retry" }, PRIYA)).toMatchObject({
      ok: false,
      error: { code: "not_applicable", message: expect.stringContaining("Add the settings table") },
    });
    // Its dependency merges: it starts, with no one's help.
    expect((await t.decide(schema as string, "approve")).ok).toBe(true);
    await t.drain();
    expect((await t.view(schema as string)).status).toBe("succeeded");
    const after = await t.view(api as string);
    expect(after.status).toBe("awaiting_approval");
    expect(await t.types(api as string)).toContain("stage.started");
    expect((await t.decide(api as string, "approve")).ok).toBe(true);
    await t.drain();
    expect((await t.view(api as string)).status).toBe("succeeded");
    expect((await t.checkLog()).matches).toBe(true);
  });

  it("starts a dependent at once when its dependency merged before it was created", async () => {
    const w = await world();
    // The first try creates only the first child (schema); the rest are asked for again later.
    let n = 0;
    w.t.engine.spawnThrough(async (request) => {
      n += 1;
      if (n === 2) throw new Error("the store is busy");
      return w.t.coordinator.submitWorkItem(request);
    });
    const parent = await w.start();
    const kids = await w.children(parent);
    const [schema, api] = [kids.schema?.runId ?? "", kids.api?.runId ?? ""];
    expect((await w.spawned()).map((p) => p.runId)).toEqual([schema]);
    // Meanwhile the dependency is reviewed and merges, before its dependent exists.
    expect((await w.t.decide(schema, "approve")).ok).toBe(true);
    await w.t.drain();
    expect((await w.t.view(schema)).merged).toBeDefined();
    expect(await w.t.engine.view(api)).toBeNull();
    // The creation is tried again: the dependent has nothing to wait for, and starts.
    w.t.clock.now += 10_000;
    await w.t.drain();
    const v = await w.t.view(api);
    expect(v.status).toBe("awaiting_approval");
    expect(
      payloads<{ to: string }>(await w.t.events(api), "run.status_changed").some(
        (p) => p.to === "blocked",
      ),
    ).toBe(false);
    expect((await w.t.checkLog()).matches).toBe(true);
  });

  it("waits when its dependencies can't be seen, and starts at its next look once they have merged", async () => {
    const { t, start, children } = await world();
    const parent = await start();
    const kids = await children(parent);
    const api = await t.view(kids.api?.runId ?? "");
    const stream = `run:${api.runId}`;
    const actor = { kind: "system", component: "intake" } as const;
    const now = t.clock.now;
    const lineage = (state: "merged" | "open" | undefined) => ({
      ...t.engine.deps,
      lineage: {
        get: (): Lineage | undefined =>
          state === undefined
            ? undefined
            : {
                depth: 1,
                dependencies: [
                  {
                    task: "schema",
                    title: "Add the settings table",
                    workItemId: kids.schema?.workItemId ?? "",
                    runId: kids.schema?.runId ?? "",
                    state,
                  },
                ],
              },
      },
    });
    const { createdAt: _at, ...workItem } = api.workItem;
    const submit: RunCommand = {
      type: "submit",
      runId: api.runId,
      workItem,
      template: api.template,
      configDigest: api.configDigest,
      initiator: api.initiator,
      spawn: {
        parentRunId: parent,
        parentWorkItemId: (await t.view(parent)).workItem.id,
        stage: { id: "fan", attempt: 1 },
        task: "api",
        dependsOn: [kids.schema?.workItemId ?? ""],
        depth: 1,
      },
    };
    /** Decides `command` on `view` with what the engine read, and folds what it records. */
    const decide = (command: RunCommand, view: RunView | null, deps: DomainDeps) => {
      const decision = decideRun(command, view, stream, actor, now, deps);
      if (!("facts" in decision)) throw new Error(decision.refusal.message);
      let next = view;
      decision.facts.forEach((fact, seq) => {
        next = foldRun(next, {
          id: `test:${seq + 1}`,
          node: "test",
          seq: seq + 1,
          hlc: "",
          type: fact.type,
          typeVersion: 1,
          stream,
          actor,
          occurredAt: new Date(now).toISOString(),
          payload: fact.payload,
        });
      });
      return { view: next as RunView | null, types: decision.facts.map((f) => f.type) };
    };
    // Its dependencies' rows couldn't be read when it was created: it waits, never starts blind.
    const unseen = decide(submit, null, lineage(undefined));
    expect(unseen.view?.status).toBe("blocked");
    expect(blockedOf(unseen.view as RunView)).toEqual({
      reason: "waiting_on_dependency",
      dependsOn: undefined,
    });
    // Its next look sees one still open, and says which; the one after sees it merged.
    const open = decide({ type: "dependency_check" }, unseen.view, lineage("open"));
    expect(blockedOf(open.view as RunView)).toEqual({
      reason: "waiting_on_dependency",
      dependsOn: kids.schema?.workItemId,
    });
    expect(decide({ type: "dependency_check" }, open.view, lineage("open")).types).toEqual([]);
    const merged = decide({ type: "dependency_check" }, open.view, lineage("merged"));
    expect(merged.types).toContain("run.status_changed");
    expect(merged.view?.status).toBe("queued");
    expect(merged.view?.current).toMatchObject({ kind: "agent", stage: { id: "implement" } });
    // Created with its dependency already merged, it never waits at all.
    const direct = decide(submit, null, lineage("merged"));
    expect(direct.view?.current).toMatchObject({ kind: "agent", stage: { id: "implement" } });
  });

  it("leaves the dependent blocked when its dependency ends without merging", async () => {
    const { t, start, children } = await world();
    const parent = await start();
    const kids = await children(parent);
    const [schema, api] = [kids.schema?.runId ?? "", kids.api?.runId ?? ""];
    expect((await t.decide(schema, "reject", reviewer, "Not this way.")).ok).toBe(true);
    await t.drain();
    expect((await t.view(schema)).status).toBe("rejected");
    expect((await t.view(api)).status).toBe("blocked");
    // For a person to retry (it still can't start) or cancel.
    expect(await t.act(api, { kind: "retry" }, PRIYA)).toMatchObject({
      ok: false,
      error: { code: "not_applicable", message: expect.stringContaining("ended without merging") },
    });
    expect((await t.act(api, { kind: "cancel" }, PRIYA)).ok).toBe(true);
    expect((await t.view(api)).status).toBe("canceled");
  });
});

describe("a child keeps the parent's requester, initiator and risk floor", () => {
  it("records them from the parent's row, and its tier never goes below the parent's", async () => {
    const { t, start, children } = await world();
    const parent = await start();
    const kids = await children(parent);
    const child = kids.docs?.runId ?? "";
    const v = await t.view(child);
    const parentView = await t.view(parent);
    expect(parentView.risk?.tier).toBe("high");
    expect(v.workItem.requester).toEqual(PRIYA);
    expect(v.initiator).toEqual(parentView.initiator);
    const created = payloads<{ parentRunId?: string; riskFloor?: string; initiator: Principal }>(
      await t.events(child),
      "run.created",
    )[0];
    expect(created).toMatchObject({ parentRunId: parent, riskFloor: "high", initiator: PRIYA });
    expect(v.riskFloor).toBe("high");
    // The child's own rules would say low (a twelve-line change); the floor holds.
    const tiers = payloads<{ tier: string }>(await t.events(child), "run.risk_classified");
    expect(tiers.map((p) => p.tier)).toEqual(["high", "high"]);
    expect(v.risk?.tier).toBe("high");
    // Separation of duties treats it as the parent's work: its requester can't approve it.
    expect(await t.decide(child, "approve", PRIYA)).toMatchObject({
      ok: false,
      error: { code: "separation_of_duties" },
    });
    expect((await t.decide(child, "approve", reviewer)).ok).toBe(true);
  });

  it("takes none of it from the request: only a child the parent's log planned is created", async () => {
    const { t, start, children } = await world();
    const parent = await start();
    const kids = await children(parent);
    const docs = kids.docs;
    const forged = (extra: Partial<WorkItemRequest>): WorkItemRequest => ({
      ...t.request(),
      workflow: "acme.task",
      requester: { kind: "user", id: "mallory" },
      dedupeKey: spawnKey(parent, "fan", "extra"),
      spawn: {
        parentRunId: parent,
        parentWorkItemId: "w_forged",
        stage: { id: "fan", attempt: 1 },
        task: "extra",
        riskFloor: "low",
        dependsOn: [],
        depth: 1,
      },
      ...extra,
    });
    // A child the parent never planned.
    expect(await t.coordinator.submitWorkItem(forged({}))).toMatchObject({
      ok: false,
      error: { code: "spawn_refused" },
    });
    // A planned child's key, once the parent has left its spawn stage: nothing more is created
    // in its name, and the child that exists is untouched.
    expect(
      await t.coordinator.submitWorkItem(forged({ dedupeKey: spawnKey(parent, "fan", "docs") })),
    ).toMatchObject({ ok: false, error: { code: "spawn_refused" } });
    // A run that doesn't exist, and a stage that planned nothing.
    expect(
      await t.coordinator.submitWorkItem(
        forged({
          spawn: {
            parentRunId: "r_nobody",
            parentWorkItemId: "w_forged",
            stage: { id: "fan", attempt: 1 },
            task: "extra",
            dependsOn: [],
            depth: 1,
          },
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "spawn_refused" } });
    expect((await t.view(docs?.runId ?? "")).workItem.requester).toEqual(PRIYA);
    expect((await t.events()).filter((e) => e.type === "run.created")).toHaveLength(4);
  });
});

describe("a planned child's key is the spawn's alone (RT4-03)", () => {
  it("refuses a request without spawn under a spawned child's key, before and after the plan", async () => {
    const w = await world();
    const parentId = runIdFor(`${REPO}#77`);
    const squat = (task: string): WorkItemRequest => ({
      ...w.t.request(),
      workflow: "acme.task",
      requester: { kind: "user", id: "mallory" },
      title: "Not the planned task",
      dedupeKey: spawnKey(parentId, "fan", task),
    });
    expect(await w.t.coordinator.submitWorkItem(squat("schema"))).toMatchObject({
      ok: false,
      error: { code: "spawn_refused" },
    });
    // Any key in the spawn's form, whatever it names.
    expect(
      await w.t.coordinator.submitWorkItem({ ...squat("x"), dedupeKey: "spawn:anything" }),
    ).toMatchObject({ ok: false, error: { code: "spawn_refused" } });
    expect(ofType(await w.t.events(), "run.created")).toEqual([]);
    const parent = await w.start();
    expect(parent).toBe(parentId);
    expect((await w.t.view(parent)).status).toBe("succeeded");
    const kids = await w.children(parent);
    for (const task of ["schema", "api", "docs"]) {
      const child = await w.t.view(kids[task]?.runId ?? "");
      expect(child.workItem.parent?.runId).toBe(parent);
      expect(child.workItem.requester).toEqual(PRIYA);
    }
    // A planned child's key once it exists, too: the coordinator refuses before it looks.
    expect(await w.t.coordinator.submitWorkItem(squat("docs"))).toMatchObject({
      ok: false,
      error: { code: "spawn_refused" },
    });
    // A key that only mentions spawn elsewhere is an ordinary one.
    expect(
      (await w.t.coordinator.submitWorkItem({ ...squat("x"), dedupeKey: `${REPO}#spawn:1` })).ok,
    ).toBe(true);
  });

  it("fails the spawn when a run under a child's key isn't that child: a squat from before the coordinator's check", async () => {
    const w = await world();
    const parentId = runIdFor(`${REPO}#77`);
    const key = spawnKey(parentId, "fan", "schema");
    // A store written before the coordinator refused such keys: an ordinary run under the
    // child's key. Its submit is made as the coordinator would have made it then.
    const handle = w.t.engine.handle.bind(w.t.engine);
    const spy = vi.spyOn(w.t.engine, "handle").mockImplementation(async (command, ...rest) => {
      const body = command.body as { type?: string; workItem?: Record<string, unknown> };
      if (body.type !== "submit" || body.workItem?.dedupeKey !== `${REPO}#squat`)
        return handle(command, ...rest);
      const ids = spawnedIds(key);
      return handle(
        {
          ...command,
          key: `submit:${key}:squat`,
          stream: `run:${ids.runId}`,
          body: {
            ...body,
            runId: ids.runId,
            workItem: { ...body.workItem, id: ids.workItemId, dedupeKey: key },
          } as unknown as typeof command.body,
        },
        ...rest,
      );
    });
    const squatted = await w.t.coordinator.submitWorkItem({
      ...w.t.request(),
      workflow: "acme.task",
      requester: { kind: "user", id: "mallory" },
      title: "Not the planned task",
      dedupeKey: `${REPO}#squat`,
    });
    spy.mockRestore();
    expect(squatted.ok).toBe(true);
    const ids = spawnedIds(key);
    expect((await w.t.view(ids.runId)).workItem.requester).toEqual({ kind: "user", id: "mallory" });
    const parent = await w.start();
    expect(parent).toBe(parentId);
    const v = await w.t.view(parent);
    // The squatter's run isn't taken for the planned child: the spawn fails, naming it.
    expect(v.status).toBe("blocked");
    expect(v.current).toMatchObject({ kind: "blocked", reason: "policy_denied" });
    expect(JSON.stringify(await w.t.events(parent))).toContain("spawn_mismatch");
    expect((await w.t.view(ids.runId)).workItem.parent).toBeUndefined();
    expect(await w.spawned()).toEqual([]);
  });
});

describe("a planned child is created only as its plan and its task list give it (P2-F77, M3)", () => {
  /** Another workflow of the factory, which the plan never named. */
  const otherFlow: FactoryDocument = {
    file: ".factory/workflows/other.yaml",
    data: {
      apiVersion: "factory/v1beta1",
      kind: "WorkflowTemplate",
      metadata: { name: "acme.other", version: 1 },
      spec: {
        params: { area: "" },
        artifacts: { change: { type: "git/change" } },
        stages: [
          {
            id: "implement",
            kind: "agent",
            agent: "implementer",
            permissions: "workspace_write",
            outputs: ["change"],
          },
        ],
      },
    },
  };

  /**
   * A parent held at its spawn stage, its children planned and none created: every creation is
   * turned away as busy, and what the engine asked for is kept.
   */
  async function pending(spawn: Record<string, unknown> = {}) {
    const w = await world({ docs: [planFlow(spawn), taskFlow, otherFlow] });
    const asked: WorkItemRequest[] = [];
    w.t.engine.spawnThrough(async (request) => {
      asked.push(request);
      return { ok: false, error: { code: "busy", message: "not now" } };
    });
    const parent = await w.start();
    expect((await w.t.view(parent)).current).toMatchObject({ kind: "spawn" });
    expect(await w.spawned()).toEqual([]);
    const genuine = asked[0] as WorkItemRequest;
    return { ...w, parent, genuine, kids: await w.children(parent) };
  }

  it("refuses a pending child's request whose workflow or task content isn't the planned one, and creates no child", async () => {
    const { t, parent, genuine, kids, spawned } = await pending({ params: { area: "web" } });
    // What the engine itself asks for: the first child in dependency order, as the list has it.
    expect(genuine).toMatchObject({
      dedupeKey: spawnKey(parent, "fan", "schema"),
      workflow: "acme.task@1",
      title: "Add the settings table",
      params: { area: "web" },
      repo: REPO,
    });
    const refused = async (extra: Partial<WorkItemRequest>) => {
      const answer = await t.coordinator.submitWorkItem({ ...genuine, ...extra });
      expect(answer).toMatchObject({ ok: false, error: { code: "spawn_refused" } });
      return answer.ok ? "" : answer.error.message;
    };
    // Another workflow than the plan's, under the planned child's key.
    expect(await refused({ workflow: "acme.other" })).toContain("workflow");
    expect(await refused({ workflow: "acme.task" })).toContain("workflow");
    // Other work than the task says: its title, body, params, labels, repository, source.
    expect(await refused({ title: "Drop the settings table" })).toContain("title");
    expect(await refused({ body: "Something the planner never wrote." })).toContain("body");
    expect(await refused({ params: { area: "billing" } })).toContain("params");
    expect(await refused({ labels: ["urgent"] })).toContain("labels");
    expect(await refused({ repo: "acme/elsewhere" })).toContain("repo");
    expect(
      await refused({ source: { ...genuine.source, url: "https://example.test/elsewhere" } }),
    ).toContain("source");
    // Another planned task's content under this child's key.
    await refused({ title: "Document the settings", labels: ["docs"] });
    // No child came of any of it.
    expect(await spawned()).toEqual([]);
    for (const k of Object.values(kids)) expect(await t.engine.view(k.runId)).toBeNull();
    // The planned request is created, as the list has it.
    expect(await t.coordinator.submitWorkItem(genuine)).toEqual({
      ok: true,
      value: {
        workItemId: kids.schema?.workItemId,
        runId: kids.schema?.runId,
        duplicate: false,
      },
    });
    const child = await t.view(kids.schema?.runId ?? "");
    expect(child.workItem).toMatchObject({
      title: "Add the settings table",
      params: { area: "web" },
      repo: REPO,
    });
    expect(child.template).toMatchObject({ name: "acme.task", version: 1 });
    expect((await spawned()).map((p) => p.runId)).toEqual([kids.schema?.runId]);
  });

  it("still takes the requester, the risk floor and the dependencies from the parent's row", async () => {
    const { t, genuine, kids } = await pending();
    // What the request says of them changes nothing: the child is the parent's work.
    const said: WorkItemRequest = {
      ...genuine,
      requester: { kind: "user", id: "mallory" },
      spawn: {
        ...(genuine.spawn as NonNullable<WorkItemRequest["spawn"]>),
        parentWorkItemId: "w_forged",
        riskFloor: "low",
        dependsOn: ["w_forged"],
        depth: 9,
      },
    };
    expect((await t.coordinator.submitWorkItem(said)).ok).toBe(true);
    const child = await t.view(kids.schema?.runId ?? "");
    expect(child.workItem.requester).toEqual(PRIYA);
    expect(child.riskFloor).toBe("high");
    expect(
      payloads<{ parentRunId?: string; riskFloor?: string }>(
        await t.events(child.runId),
        "run.created",
      )[0],
    ).toMatchObject({ riskFloor: "high" });
  });

  it("checks the one child of a stage without a list against the parent's own work item", async () => {
    const single: FactoryDocument = {
      file: ".factory/workflows/hand-on.yaml",
      data: {
        apiVersion: "factory/v1beta1",
        kind: "WorkflowTemplate",
        metadata: { name: "acme.hand-on", version: 1 },
        spec: { stages: [{ id: "next", kind: "spawn", template: "acme.task" }] },
      },
    };
    const w = await world({ docs: [single, taskFlow, otherFlow] });
    const asked: WorkItemRequest[] = [];
    w.t.engine.spawnThrough(async (request) => {
      asked.push(request);
      return { ok: false, error: { code: "busy", message: "not now" } };
    });
    const parent = await w.start({ workflow: "acme.hand-on" });
    const genuine = asked[0] as WorkItemRequest;
    expect(genuine.title).toBe((await w.t.view(parent)).workItem.title);
    for (const extra of [{ title: "Something else" }, { workflow: "acme.other" }])
      expect(await w.t.coordinator.submitWorkItem({ ...genuine, ...extra })).toMatchObject({
        ok: false,
        error: { code: "spawn_refused" },
      });
    expect(await w.spawned()).toEqual([]);
    expect((await w.t.coordinator.submitWorkItem(genuine)).ok).toBe(true);
    expect(await w.spawned()).toHaveLength(1);
  });
});

describe("a plan pins its list by the stage that wrote it, and its children's workflow by version (P2-F77, M4)", () => {
  const LATER = { tasks: [{ id: "rewrite", title: "Rewrite everything" }] };
  const listFor = (stage: string) => (stage === "plan" ? THREE : LATER);

  /** Two stages write `tasks`, `plan` and then `revise`; the spawn reads `from`. */
  const twoPlans = (from: string): FactoryDocument => ({
    file: ".factory/workflows/replan.yaml",
    data: {
      apiVersion: "factory/v1beta1",
      kind: "WorkflowTemplate",
      metadata: { name: "acme.replan", version: 1 },
      spec: {
        artifacts: {
          triage: { type: "factory/triage" },
          tasks: { type: "factory/tasks" },
        },
        stages: [
          { id: "triage", kind: "agent", outputs: ["triage"] },
          { id: "plan", kind: "agent", agent: "planner", inputs: ["triage"], outputs: ["tasks"] },
          { id: "revise", kind: "agent", agent: "planner", inputs: ["triage"], outputs: ["tasks"] },
          { id: "fan", kind: "spawn", template: "acme.task", from },
        ],
      },
    },
  });

  /** A newer version of the child workflow, as a later deployment adds it. */
  const taskV2: FactoryDocument = {
    file: ".factory/workflows/task-2.yaml",
    data: {
      ...(taskFlow.data as Record<string, unknown>),
      metadata: { name: "acme.task", version: 2 },
    },
  };

  type Planned = { template: string; tasks?: string; children: { task: string }[] };
  const listOf = (v: RunView, stage: string) =>
    v.versions.filter((a) => a.name === "tasks" && a.stage.id === stage).at(-1)?.hash;

  it("plans from the list the stage it names wrote, whatever a later stage wrote under the same name", async () => {
    const w = await world({ docs: [twoPlans("plan.tasks"), taskFlow], listFor });
    const parent = await w.start({ workflow: "acme.replan" });
    const v = await w.t.view(parent);
    // The run's latest `tasks` is the later stage's; the spawn names the first stage's.
    expect(v.artifacts.tasks?.stage.id).toBe("revise");
    expect(listOf(v, "plan")).not.toBe(v.artifacts.tasks?.hash);
    const planned = payloads<Planned>(await w.t.events(parent), "spawn.planned");
    expect(planned).toHaveLength(1);
    expect(planned[0]?.tasks).toBe(listOf(v, "plan"));
    expect(planned[0]?.children.map((c) => c.task)).toEqual(["schema", "api", "docs"]);
    expect(v.status).toBe("succeeded");
    // The children are that list's: three of them, each with its task's title.
    const kids = await w.children(parent);
    expect(await w.spawned()).toHaveLength(3);
    expect((await w.t.view(kids.docs?.runId ?? "")).workItem.title).toBe("Document the settings");
    expect((await w.t.checkLog()).matches).toBe(true);
  });

  it("reads the later stage's list when the spawn names that stage, and the latest when it names none", async () => {
    for (const from of ["revise.tasks", "tasks"]) {
      const w = await world({ docs: [twoPlans(from), taskFlow], listFor });
      const parent = await w.start({ workflow: "acme.replan" });
      const v = await w.t.view(parent);
      const planned = payloads<Planned>(await w.t.events(parent), "spawn.planned");
      expect(planned[0]?.tasks).toBe(listOf(v, "revise"));
      expect(planned[0]?.children.map((c) => c.task)).toEqual(["rewrite"]);
    }
  });

  it("records the child workflow's resolved version, and a restart that finds a newer one creates the rest at the planned version", async () => {
    const blobs = memoryBlobStore();
    const store = memoryStore();
    const clock = { now: Date.parse("2026-11-27T12:00:00.000Z") };
    const docs = [twoPlans("plan.tasks"), taskFlow];
    const first = await world({ blobs, store, clock, docs, listFor });
    // The first process dies while its second child is being created.
    let reached!: () => void;
    const stuck = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let submits = 0;
    first.t.engine.spawnThrough(async (request) => {
      submits += 1;
      if (submits < 2) return first.t.coordinator.submitWorkItem(request);
      reached();
      return new Promise(() => {});
    });
    const parent = await first.t.submit({
      workflow: "acme.replan",
      requester: PRIYA,
      dedupeKey: `${REPO}#77`,
    });
    void first.t.drain().catch(() => {});
    await stuck;
    expect(await first.spawned()).toHaveLength(1);
    const planned = payloads<Planned>(await first.t.events(parent), "spawn.planned")[0];
    // The selector was `acme.task`; the plan keeps what compile resolved it to.
    expect(planned?.template).toBe("acme.task@1");
    expect(planned?.tasks).toBe(listOf(await first.t.view(parent), "plan"));

    // A deployment between two children: a newer version of the child workflow is there now.
    const second = await world({ blobs, store, clock, docs: [...docs, taskV2], listFor });
    expect(second.t.factory.get("acme.task")?.pin.version).toBe(2);
    await second.t.drain();
    clock.now += 300_001;
    await second.t.drain();
    expect((await second.t.view(parent)).status).toBe("succeeded");
    const kids = Object.values(await second.children(parent));
    expect(kids.map((k) => k.task)).toEqual(["schema", "api", "docs"]);
    // Every sibling runs the version the plan recorded, the one made before the restart included.
    for (const k of kids)
      expect((await second.t.view(k.runId)).template).toMatchObject({
        name: "acme.task",
        version: 1,
      });
    expect(ofType(await second.t.events(), "spawn.planned")).toHaveLength(1);
    expect((await second.t.checkLog()).matches).toBe(true);
  });
});

describe("a list an earlier stage wrote, read after a restart (P2-F77, M4)", () => {
  // The engine loads the `factory/tasks` versions of `RunView.versions` before it decides
  // (`prepare`), so a list a later stage replaced can still be read in a new process.
  it("a retry in a new process still reads the list of the stage the spawn names", async () => {
    const blobs = memoryBlobStore();
    const store = memoryStore();
    const clock = { now: Date.parse("2026-11-27T12:00:00.000Z") };
    const LATER = { tasks: [{ id: "rewrite", title: "Rewrite everything" }] };
    const docs: FactoryDocument[] = [
      {
        file: ".factory/workflows/replan.yaml",
        data: {
          apiVersion: "factory/v1beta1",
          kind: "WorkflowTemplate",
          metadata: { name: "acme.replan", version: 1 },
          spec: {
            artifacts: { tasks: { type: "factory/tasks" } },
            stages: [
              { id: "plan", kind: "agent", agent: "planner", outputs: ["tasks"] },
              { id: "revise", kind: "agent", agent: "planner", outputs: ["tasks"] },
              // Three tasks in `plan`'s list, and a cap of two: refused, and retried below.
              {
                id: "fan",
                kind: "spawn",
                template: "acme.task",
                from: "plan.tasks",
                max_children: 2,
              },
            ],
          },
        },
      },
      taskFlow,
    ];
    const listFor = (stage: string) => (stage === "plan" ? THREE : LATER);
    const first = await world({ blobs, store, clock, docs, listFor });
    const parent = await first.start({ workflow: "acme.replan" });
    expect((await first.t.view(parent)).status).toBe("blocked");
    // A new process: nothing of the first one's memory is left.
    const second = await world({ blobs, store, clock, docs, listFor });
    expect((await second.t.act(parent, { kind: "retry" }, PRIYA)).ok).toBe(true);
    await second.t.drain();
    const detail = payloads<{ to: string; detail?: string }>(
      await second.t.events(parent),
      "run.status_changed",
    ).at(-1)?.detail;
    // The same list, refused for the same reason: it was read.
    expect(detail).toContain("the list has 3 tasks, and this stage creates at most 2");
    expect(await second.spawned()).toEqual([]);
  });
});

describe("a stage whose list repeats another's is still its producer (P2-R1b 5)", () => {
  /** `plan` and then `revise` write `tasks`, the same list; the spawn reads `revise.tasks`. */
  const samePlans = (spawn: Record<string, unknown> = {}): FactoryDocument => ({
    file: ".factory/workflows/replan.yaml",
    data: {
      apiVersion: "factory/v1beta1",
      kind: "WorkflowTemplate",
      metadata: { name: "acme.replan", version: 1 },
      spec: {
        artifacts: { tasks: { type: "factory/tasks" } },
        stages: [
          { id: "plan", kind: "agent", agent: "planner", outputs: ["tasks"] },
          { id: "revise", kind: "agent", agent: "planner", outputs: ["tasks"] },
          { id: "fan", kind: "spawn", template: "acme.task", from: "revise.tasks", ...spawn },
        ],
      },
    },
  });

  it("plans from the later stage's list when its content is the earlier one's", async () => {
    const w = await world({ docs: [samePlans(), taskFlow], list: THREE });
    const parent = await w.start({ workflow: "acme.replan" });
    const v = await w.t.view(parent);
    // One version: the content was recorded once, by the first stage that wrote it.
    expect(v.versions.filter((a) => a.name === "tasks").map((a) => a.stage.id)).toEqual(["plan"]);
    expect(v.produced?.revise?.tasks).toBe(v.artifacts.tasks?.hash);
    const planned = payloads<{ tasks?: string; children: { task: string }[] }>(
      await w.t.events(parent),
      "spawn.planned",
    );
    expect(planned).toHaveLength(1);
    expect(planned[0]?.tasks).toBe(v.artifacts.tasks?.hash);
    expect(planned[0]?.children.map((c) => c.task)).toEqual(["schema", "api", "docs"]);
    expect(await w.spawned()).toHaveLength(3);
    expect((await w.t.checkLog()).matches).toBe(true);
  });

  it("reads that list in a new process too", async () => {
    const blobs = memoryBlobStore();
    const store = memoryStore();
    const clock = { now: Date.parse("2026-11-27T12:00:00.000Z") };
    // Three tasks and a cap of two: refused once the list is read, and retried below.
    const docs = [samePlans({ max_children: 2 }), taskFlow];
    const first = await world({ blobs, store, clock, docs, list: THREE });
    const parent = await first.start({ workflow: "acme.replan" });
    expect((await first.t.view(parent)).status).toBe("blocked");
    const second = await world({ blobs, store, clock, docs, list: THREE });
    expect((await second.t.act(parent, { kind: "retry" }, PRIYA)).ok).toBe(true);
    await second.t.drain();
    const detail = payloads<{ to: string; detail?: string }>(
      await second.t.events(parent),
      "run.status_changed",
    ).at(-1)?.detail;
    // Read in the new process: refused for its size, not as a list the run doesn't have.
    expect(detail).toContain("the list has 3 tasks, and this stage creates at most 2");
    expect(await second.spawned()).toEqual([]);
    expect((await second.t.checkLog()).matches).toBe(true);
  });
});

describe("a list that can't be planned creates nothing", () => {
  const nothingSpawned = async (w: World, parent: string) => {
    expect(ofType(await w.t.events(parent), "spawn.planned")).toEqual([]);
    expect(await w.spawned()).toEqual([]);
  };

  it("a cycle is refused when the planner submits it", async () => {
    const list = {
      tasks: [
        { id: "a", title: "First", dependsOn: ["c"] },
        { id: "b", title: "Second", dependsOn: ["a"] },
        { id: "c", title: "Third", dependsOn: ["b"] },
      ],
    };
    const w = await world({ list });
    const parent = await w.start();
    const v = await w.t.view(parent);
    expect(v.status).toBe("failed");
    const failed = payloads<{ stage: { id: string }; error?: { code: string; message: string } }>(
      await w.t.events(parent),
      "stage.completed",
    ).filter((p) => p.stage.id === "plan" && p.error);
    expect(failed.at(-1)?.error).toMatchObject({
      code: "invalid_output",
      message: expect.stringContaining("a → c → b → a"),
    });
    await nothingSpawned(w, parent);
  });

  it("a cap is refused when the stage plans", async () => {
    const w = await world({ spawn: { max_children: 2 } });
    const parent = await w.start();
    const v = await w.t.view(parent);
    expect(v.status).toBe("blocked");
    expect(v.current).toMatchObject({
      kind: "blocked",
      reason: "policy_denied",
      stage: { id: "fan", attempt: 1 },
    });
    const blocked = payloads<{ to: string; detail?: string }>(
      await w.t.events(parent),
      "run.status_changed",
    ).at(-1);
    expect(blocked?.detail).toContain("the list has 3 tasks, and this stage creates at most 2");
    await nothingSpawned(w, parent);
    // A retry plans from the same list, and refuses it the same way.
    expect((await w.t.act(parent, { kind: "retry" }, PRIYA)).ok).toBe(true);
    await w.t.drain();
    expect((await w.t.view(parent)).status).toBe("blocked");
    await nothingSpawned(w, parent);
    expect((await w.t.checkLog()).matches).toBe(true);
  });

  it("a task's params the child workflow doesn't declare are refused before any child exists", async () => {
    const list = {
      tasks: [
        { id: "one", title: "Fine", params: { area: "api" } },
        { id: "two", title: "Not fine", params: { priority: 1 } },
      ],
    };
    const w = await world({ list });
    const parent = await w.start();
    expect((await w.t.view(parent)).status).toBe("blocked");
    const blocked = payloads<{ detail?: string }>(
      await w.t.events(parent),
      "run.status_changed",
    ).at(-1);
    expect(blocked?.detail).toContain(
      "task two: the child workflow declares no parameter priority",
    );
    await nothingSpawned(w, parent);
  });

  it("a fraction for a child's integer param is refused before any child exists", async () => {
    // The first child would be created and the second refused by the coordinator (`paramsFor`)
    // if planning checked only the JSON type.
    const list = {
      tasks: [
        { id: "one", title: "Fine", params: { retries: 2 } },
        { id: "two", title: "Not fine", params: { retries: 2.5 } },
      ],
    };
    const w = await world({ list, docs: [planFlow(), intTaskFlow] });
    const parent = await w.start();
    expect((await w.t.view(parent)).status).toBe("blocked");
    const blocked = payloads<{ detail?: string }>(
      await w.t.events(parent),
      "run.status_changed",
    ).at(-1);
    expect(blocked?.detail).toContain(
      "task two: parameter retries must be a whole number, as its default is written",
    );
    await nothingSpawned(w, parent);
  });

  it("depth is refused: a run three spawns deep can't spawn", async () => {
    const link = (n: number, template: string): FactoryDocument => ({
      file: `.factory/workflows/d${n}.yaml`,
      data: {
        apiVersion: "factory/v1beta1",
        kind: "WorkflowTemplate",
        metadata: { name: `acme.d${n}`, version: 1 },
        spec: { stages: [{ id: "next", kind: "spawn", template }] },
      },
    });
    const w = await world({
      docs: [
        link(0, "acme.d1"),
        link(1, "acme.d2"),
        link(2, "acme.d3"),
        link(3, "acme.task"),
        taskFlow,
      ],
    });
    const top = await w.start({ workflow: "acme.d0" });
    // Each run hands its work item on to the next workflow, one child each.
    const chain = [top];
    for (let depth = 1; depth <= SPAWN_LIMITS.maxDepth; depth++) {
      const view = await w.t.view(chain.at(-1) as string);
      expect(view.status).toBe("succeeded");
      const child = view.spawned?.next?.children[0];
      expect(child?.runId).toBe(spawnedIds(spawnKey(view.runId, "next", "next")).runId);
      chain.push(child?.runId as string);
    }
    expect(chain).toHaveLength(4);
    // The run three spawns deep keeps the top's requester, and may not spawn again.
    const deepest = await w.t.view(chain[3] as string);
    expect(deepest.template.name).toBe("acme.d3");
    expect(deepest.workItem.requester).toEqual(PRIYA);
    expect(deepest.status).toBe("blocked");
    expect(deepest.current).toMatchObject({ kind: "blocked", reason: "policy_denied" });
    const detail = payloads<{ detail?: string }>(
      await w.t.events(deepest.runId),
      "run.status_changed",
    ).at(-1)?.detail;
    expect(detail).toContain("this run is 3 spawns deep, and a lineage goes at most 3 deep");
    expect(ofType(await w.t.events(deepest.runId), "spawn.planned")).toEqual([]);
    expect(await w.spawned()).toHaveLength(3);
    expect((await w.t.checkLog()).matches).toBe(true);
  });
});

describe("one spawn.planned, and children not created twice", () => {
  it("a restart between creating two children picks up where it stopped", async () => {
    const blobs = memoryBlobStore();
    const store = memoryStore();
    const clock = { now: Date.parse("2026-11-27T12:00:00.000Z") };
    const first = await world({ blobs, store, clock });
    // The first process dies while its second child is being created: that submit never answers.
    let reached!: () => void;
    const stuck = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let submits = 0;
    first.t.engine.spawnThrough(async (request) => {
      submits += 1;
      if (submits < 2) return first.t.coordinator.submitWorkItem(request);
      reached();
      return new Promise(() => {});
    });
    const parent = await first.t.submit({
      workflow: "acme.plan",
      requester: PRIYA,
      dedupeKey: `${REPO}#77`,
    });
    void first.t.drain().catch(() => {});
    await stuck;
    const before = await first.spawned();
    expect(before).toHaveLength(1);
    expect((await first.t.view(parent)).current).toMatchObject({ kind: "spawn" });

    // A new process on the same store: the creation is delivered again once its claim lapses.
    const second = await world({ blobs, store, clock });
    await second.t.drain();
    // Until the dead process's claim on the job lapses (five minutes), nothing more is made.
    expect(await second.spawned()).toHaveLength(1);
    clock.now += 300_001;
    await second.t.drain();
    const events = await second.t.events();
    expect(ofType(events, "spawn.planned")).toHaveLength(1);
    const created = payloads<{ runId: string; parentRunId?: string }>(events, "run.created").filter(
      (p) => p.parentRunId === parent,
    );
    expect(created).toHaveLength(3);
    expect(new Set(created.map((p) => p.runId)).size).toBe(3);
    // The child the first process made is that same run, made once.
    expect(created.map((p) => p.runId)).toContain(before[0]?.runId);
    for (const { runId } of created)
      expect(ofType(await second.t.events(runId), "work_item.created")).toHaveLength(1);
    expect((await second.t.view(parent)).status).toBe("succeeded");
    expect((await second.t.checkLog()).matches).toBe(true);
  });

  it("a creation asked for again creates no child twice, and plans nothing again", async () => {
    const w = await world();
    // No coordinator attached: the stage plans, can't create, and blocks.
    w.t.engine.spawnThrough(undefined);
    const parent = await w.start();
    expect((await w.t.view(parent)).status).toBe("blocked");
    expect(ofType(await w.t.events(parent), "spawn.planned")).toHaveLength(1);
    expect(await w.spawned()).toEqual([]);
    // A coordinator that creates one child and then fails for good: blocked again, one child.
    let n = 0;
    w.t.engine.spawnThrough(async (request) => {
      n += 1;
      return n === 1
        ? w.t.coordinator.submitWorkItem(request)
        : { ok: false, error: { code: "unknown_workflow", message: "no such workflow" } };
    });
    expect((await w.t.act(parent, { kind: "retry" }, PRIYA)).ok).toBe(true);
    await w.t.drain();
    expect((await w.t.view(parent)).status).toBe("blocked");
    expect(await w.spawned()).toHaveLength(1);
    // The real coordinator again: the rest are created, the first one isn't made again.
    w.t.engine.spawnThrough((request) => w.t.coordinator.submitWorkItem(request));
    expect((await w.t.act(parent, { kind: "retry" }, PRIYA)).ok).toBe(true);
    await w.t.drain();
    expect((await w.t.view(parent)).status).toBe("succeeded");
    const events = await w.t.events();
    expect(ofType(events, "spawn.planned")).toHaveLength(1);
    expect((await w.spawned()).map((p) => p.runId).sort()).toEqual(
      Object.values(await w.children(parent))
        .map((c) => c.runId)
        .sort(),
    );
    expect(ofType(events, "work_item.created")).toHaveLength(4);
    expect((await w.t.checkLog()).matches).toBe(true);
  });

  it("a creation that couldn't run is asked for again by itself", async () => {
    const w = await world();
    let n = 0;
    w.t.engine.spawnThrough(async (request) => {
      n += 1;
      if (n === 2) throw new Error("the store is busy");
      return w.t.coordinator.submitWorkItem(request);
    });
    const parent = await w.start();
    // The retry waits a few seconds: nothing asked a person for anything.
    expect((await w.t.view(parent)).status).toBe("running");
    expect(await w.spawned()).toHaveLength(1);
    w.t.clock.now += 10_000;
    await w.t.drain();
    expect((await w.t.view(parent)).status).toBe("succeeded");
    expect(await w.spawned()).toHaveLength(3);
    expect(ofType(await w.t.events(parent), "spawn.planned")).toHaveLength(1);
  });
});

describe("a plan delivered twice", () => {
  it("keeps the creation request its children are asked for", async () => {
    const w = await world();
    // No coordinator: the stage plans its children and asks for them, then blocks.
    w.t.engine.spawnThrough(undefined);
    const parent = await w.start();
    const events = (await w.t.events(parent)) as EventEnvelope[];
    const planned = events.find((e) => e.type === "spawn.planned");
    if (!planned) throw new Error("missing spawn.planned in the log");

    const once = foldLog(events).get(parent);

    if (!once) throw new Error("no state for the run");
    expect(once.spawned?.fan?.request).toBeDefined();

    // The plan recorded again, as a commit replayed into another node or an event merged back
    // would: the creation the outbox was asked for is the one it must still find.
    const twice = foldLog([...events, later(events, planned)]).get(parent);

    if (!twice) throw new Error("no state for the run");
    expect(twice.spawned?.fan?.request).toEqual(once.spawned?.fan?.request);
  }, 60_000);
});

describe("compile: spawn stages", () => {
  const compile = (docs: FactoryDocument[]) =>
    compileFactory([factoryYaml(), runnerYaml, ...docs], { loadAgent });
  const errorsOf = async (docs: FactoryDocument[]) => {
    const r = await compile(docs);
    return r.ok ? [] : r.error.map((e) => [e.file, e.path, e.code]);
  };
  const flow = (name: string, stages: unknown[], spec: Record<string, unknown> = {}) => ({
    file: `.factory/workflows/${name}.yaml`,
    data: {
      apiVersion: "factory/v1beta1",
      kind: "WorkflowTemplate",
      metadata: { name: `acme.${name}`, version: 1 },
      spec: { stages, ...spec },
    },
  });

  it("accepts a spawn stage, and pins the child workflow's declared params", async () => {
    const compiled = await compile([planFlow(), taskFlow]);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.error));
    const plan = compiled.value.get("acme.plan");
    expect(plan?.definition.spec.stages.map((s) => s.kind)).toEqual(["agent", "agent", "spawn"]);
    expect(plan?.spawns).toEqual({ fan: { workflow: "acme.task@1", params: { area: "string" } } });
    // The pin is part of the run's configuration: another child workflow is another digest.
    const data = taskFlow.data as { spec: Record<string, unknown> };
    const other = await compile([
      planFlow(),
      { ...taskFlow, data: { ...data, spec: { ...data.spec, params: { area: "", tier: 1 } } } },
    ]);
    if (!other.ok) throw new Error(JSON.stringify(other.error));
    expect(other.value.get("acme.plan")?.configDigest).not.toBe(plan?.configDigest);
    expect(compiled.value.get("acme.task")?.spawns).toBeUndefined();
  });

  it("refuses a workflow that isn't the factory's, a from that is no task list, inputs and params", async () => {
    expect(await errorsOf([planFlow({ template: "acme.missing" }), taskFlow])).toEqual([
      [".factory/workflows/plan.yaml", "/spec/stages/2/template", "unknown-workflow"],
    ]);
    expect(await errorsOf([planFlow({ template: "acme.task@7" }), taskFlow])).toEqual([
      [".factory/workflows/plan.yaml", "/spec/stages/2/template", "unknown-workflow"],
    ]);
    expect(await errorsOf([planFlow({ from: "triage" }), taskFlow])).toEqual([
      [".factory/workflows/plan.yaml", "/spec/stages/2/from", "spawn-from"],
    ]);
    // A task list no earlier agent stage writes, by name or by `<stage>.<output>`.
    expect(await errorsOf([planFlow({ from: "triage.tasks" }), taskFlow])).toEqual([
      [".factory/workflows/plan.yaml", "/spec/stages/2/from", "spawn-from"],
    ]);
    expect(await errorsOf([planFlow({ from: "plan.tasks" }), taskFlow])).toEqual([]);
    expect(await errorsOf([planFlow({ inputs: ["triage"] }), taskFlow])).toEqual([
      [".factory/workflows/plan.yaml", "/spec/stages/2/inputs", "unsupported-spawn-inputs"],
    ]);
    expect(await errorsOf([planFlow({ params: { area: "api" } }), taskFlow])).toEqual([]);
    expect(await errorsOf([planFlow({ params: { area: 3 } }), taskFlow])).toEqual([
      [".factory/workflows/plan.yaml", "/spec/stages/2/params", "spawn-params"],
    ]);
    expect(await errorsOf([planFlow({ params: { owner: "x" } }), taskFlow])).toEqual([
      [".factory/workflows/plan.yaml", "/spec/stages/2/params", "spawn-params"],
    ]);
  });

  it("pins a child's integer params, and refuses a fraction for one in the stage's own params", async () => {
    const compiled = await compile([planFlow(), intTaskFlow]);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.error));
    expect(compiled.value.get("acme.plan")?.spawns).toEqual({
      fan: {
        workflow: "acme.task@1",
        params: { area: "string", retries: "number" },
        paramShape: { area: "string", retries: "int" },
      },
    });
    expect(await errorsOf([planFlow({ params: { retries: 2 } }), intTaskFlow])).toEqual([]);
    const refused = await compile([planFlow({ params: { retries: 2.5 } }), intTaskFlow]);
    expect(refused.ok ? [] : refused.error.map((e) => [e.path, e.code, e.message])).toEqual([
      [
        "/spec/stages/2/params",
        "spawn-params",
        "acme.task@1 is spawned with params: parameter retries must be a whole number, as its default is written",
      ],
    ]);
  });

  it("refuses workflows that spawn each other in a cycle, and one that spawns itself", async () => {
    const spawn = (template: string) => [{ id: "next", kind: "spawn", template }];
    const cycle = await compile([
      flow("a", spawn("acme.b")),
      flow("b", spawn("acme.c")),
      flow("c", spawn("acme.a")),
      flow("d", spawn("acme.a")),
    ]);
    expect(cycle.ok).toBe(false);
    const errors = cycle.ok ? [] : cycle.error.filter((e) => e.code === "spawn-cycle");
    // Each stage on the cycle, with the cycle it closes; `d` only leads into it.
    expect(errors.map((e) => [e.file, e.path])).toEqual([
      [".factory/workflows/a.yaml", "/spec/stages/0/template"],
      [".factory/workflows/b.yaml", "/spec/stages/0/template"],
      [".factory/workflows/c.yaml", "/spec/stages/0/template"],
    ]);
    expect(errors[0]?.message).toContain("acme.a@1 → acme.b@1 → acme.c@1 → acme.a@1");
    expect(await errorsOf([flow("self", spawn("acme.self"))])).toEqual([
      [".factory/workflows/self.yaml", "/spec/stages/0/template", "spawn-cycle"],
    ]);
    // A chain that ends is fine, however long: the depth limit is the run's, not compile's.
    expect(
      await errorsOf([
        flow("a", spawn("acme.b")),
        flow("b", spawn("acme.c")),
        flow("c", spawn("acme.task")),
        taskFlow,
      ]),
    ).toEqual([]);
  });
});

describe("the pure parts", () => {
  it("checks a task list whole", () => {
    const problems = (content: unknown, cap?: number) => {
      const r = checkTaskList(content, cap);
      return r.ok ? [] : r.problems;
    };
    expect(checkTaskList(THREE)).toEqual({ ok: true, tasks: THREE.tasks });
    expect(problems(undefined)).toEqual(["the task list couldn't be read as JSON"]);
    // The schema: its fields, their shapes, at least one task.
    expect(problems({ tasks: [] })[0]).toContain("/tasks");
    expect(problems({ tasks: [{ id: "a" }] })[0]).toContain("title");
    expect(problems({ tasks: [{ id: "Not An Id", title: "x" }] })[0]).toContain("/tasks/0/id");
    expect(problems({ tasks: [{ id: "a", title: "x", priority: 1 }] })).toHaveLength(1);
    expect(problems([{ id: "a", title: "x" }])).toHaveLength(1);
    // Ids, dependencies and cycles.
    expect(
      problems({
        tasks: [
          { id: "a", title: "x" },
          { id: "a", title: "y" },
        ],
      }),
    ).toEqual(["task id a is used twice"]);
    expect(problems({ tasks: [{ id: "a", title: "x", dependsOn: ["b"] }] })).toEqual([
      "task a depends on b, which isn't a task",
    ]);
    expect(problems({ tasks: [{ id: "a", title: "x", dependsOn: ["a"] }] })).toEqual([
      "task a depends on itself",
    ]);
    expect(
      problems({
        tasks: [
          { id: "a", title: "x", dependsOn: ["b"] },
          { id: "b", title: "y", dependsOn: ["a"] },
        ],
      }),
    ).toEqual(["the tasks depend on each other in a cycle: a → b → a"]);
    // The cap, and the child workflow's params.
    expect(problems(THREE, 2)).toEqual(["the list has 3 tasks, and this stage creates at most 2"]);
    expect(problems(THREE, 3)).toEqual([]);
    const typed = checkTaskList(THREE, 50, { area: "number" });
    expect(typed.ok ? [] : typed.problems).toEqual([
      "task api: parameter area must be number, not string",
    ]);
    // With the child's paramShape, a fraction where it declares an int, as the coordinator.
    const steps = {
      tasks: [
        { id: "a", title: "A", params: { retries: 2, limits: { max: 4 } } },
        { id: "b", title: "B", params: { retries: 1, limits: { max: 4.5 } } },
      ],
    };
    const declared = { retries: "number", limits: "object" };
    expect(checkTaskList(steps, 50, declared).ok).toBe(true);
    const shaped = checkTaskList(steps, 50, declared, { retries: "int", limits: { max: "int" } });
    expect(shaped.ok ? [] : shaped.problems).toEqual([
      "task b: parameter limits.max must be a whole number, as its default is written",
    ]);
  });

  it("gives a child the ids the coordinator gives its dedupe key", () => {
    const key = spawnKey("r_parent", "fan", "api");
    expect(key).toBe("spawn:r_parent:fan:api");
    expect(spawnedIds(key)).toEqual({ workItemId: workItemIdFor(key), runId: runIdFor(key) });
  });

  it("orders children with each after what it depends on", () => {
    const order = (list: { task: string; dependsOn: string[] }[]) =>
      inDependencyOrder(list).map((c) => c.task);
    expect(
      order([
        { task: "api", dependsOn: ["schema"] },
        { task: "docs", dependsOn: ["api"] },
        { task: "schema", dependsOn: [] },
      ]),
    ).toEqual(["schema", "api", "docs"]);
    expect(
      order([
        { task: "a", dependsOn: [] },
        { task: "b", dependsOn: [] },
      ]),
    ).toEqual(["a", "b"]);
  });

  it("reads a spawned run's depth and where its dependencies stand", async () => {
    const run = (runId: string, extra: Partial<RunView> = {}, parent?: string): RunView =>
      ({
        runId,
        status: "running",
        workItem: { id: `w_${runId}`, ...(parent ? { parent: { runId: parent } } : {}) },
        ...extra,
      }) as unknown as RunView;
    const plan = {
      fan: {
        stage: { id: "fan", attempt: 1 },
        template: "acme.task",
        children: [
          { task: "a", title: "A", workItemId: "w_a", runId: "r_a", dependsOn: [] },
          { task: "b", title: "B", workItemId: "w_b", runId: "r_b", dependsOn: [] },
          { task: "c", title: "C", workItemId: "w_c", runId: "r_c", dependsOn: [] },
          {
            task: "d",
            title: "D",
            workItemId: "w_d",
            runId: "r_d",
            dependsOn: ["a", "b", "c", "e"],
          },
          { task: "e", title: "E", workItemId: "w_e", runId: "r_e", dependsOn: [] },
        ],
      },
    };
    const runs: Record<string, RunView> = {
      r_top: run("r_top"),
      r_mid: run("r_mid", {}, "r_top"),
      r_parent: run("r_parent", { spawned: plan }, "r_mid"),
      r_a: run("r_a", { merged: { sha: "1", headSha: "2", at: "t" } }, "r_parent"),
      r_b: run("r_b", { status: "canceled" }, "r_parent"),
      r_c: run("r_c", {}, "r_parent"),
    };
    const read = async (id: string) => runs[id] ?? null;
    const states = (l: Lineage) => l.dependencies.map((d) => [d.task, d.state]);
    const d = await loadLineage(read, "r_d", "r_parent");
    expect(d.depth).toBe(3);
    expect(states(d)).toEqual([
      ["a", "merged"],
      ["b", "ended"],
      ["c", "open"],
      ["e", "pending"],
    ]);
    expect((await loadLineage(read, "r_mid", "r_top")).depth).toBe(1);
    expect(states(await loadLineage(read, "r_a", "r_parent"))).toEqual([]);
    // An ancestor that can't be read counts as too deep, so nothing spawns under it.
    expect((await loadLineage(read, "r_x", "r_gone")).depth).toBe(SPAWN_LIMITS.maxDepth + 1);
  });
});
