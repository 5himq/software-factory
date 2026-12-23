/**
 * `factory simulate`: compile `.factory/`, build a work item from the flags, and walk the
 * workflow with the engine's `simulate` (@agentrail/workflow): the real engine, scheduler and
 * coordinator over an in-memory log with a fake clock, a scenario standing in for the agents,
 * gates, people and effects. Prints the stage path and the events a real run would record.
 * Nothing runs and nothing is written.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { approvalPolicies } from "@agentrail/approvals";
import { budgetPolicy } from "@agentrail/budgets";
import type { FactoryEvent } from "@agentrail/contracts";
import {
  type CompiledWorkflow,
  defaultSimulationRepo,
  defaultSimulationWorkflow,
  parseScenario,
  type Scenario,
  type SimulationResult,
  scenarioNameErrors,
  simulate,
} from "@agentrail/workflow";
import { builtinEntries } from "./checks/extends.ts";
import { defaultSeams } from "./defaults.ts";
import { formatHuman } from "./format.ts";
import type { CommandRuntime } from "./schemas-cmd.ts";
import type { Seams } from "./seams.ts";
import type { SimulateArgs } from "./simulate-args.ts";
import { isRec } from "./util.ts";
import { compileProblems, compileWorkspace, validateAndCompile } from "./validate.ts";
import { entriesOf, findFactoryDir, loadWorkspace } from "./workspace.ts";

export interface SimulateRuntime extends CommandRuntime {
  seams?: Seams;
}

/** The scenario file reader, shared with Config Studio's draft rehearsal (@agentrail/workflow). */
export { parseScenario };

// ---------------------------------------------------------------------------------------------
// The command

export interface SimulateOutput {
  ok: true;
  workflow: { name: string; version: number; file: string; configDigest: string };
  workItem: { title: string; body?: string; labels: string[]; repo: string };
  scenario: string | null;
  status: SimulationResult["status"];
  reason: string | null;
  path: { stage: string; attempt: number; kind: string | null; skipped: string | null }[];
  actions: SimulationResult["actions"];
  events: FactoryEvent[];
  replayMatches: boolean;
}

export async function simulateCommand(args: SimulateArgs, rt: SimulateRuntime): Promise<number> {
  let scenario: Scenario = {};
  if (args.scenario !== undefined) {
    let text: string;
    try {
      text = readFileSync(resolve(rt.cwd, args.scenario), "utf8");
    } catch {
      rt.err(`factory: cannot read the scenario ${args.scenario}\n`);
      return 2;
    }
    const parsed = parseScenario(text);
    if (!parsed.ok) {
      for (const e of parsed.error) rt.err(`factory: ${args.scenario}: ${e}\n`);
      return 2;
    }
    scenario = parsed.value;
  }

  const seams = rt.seams ?? defaultSeams();
  const found = findFactoryDir(args.dir, rt.cwd);
  if (!found.ok) {
    rt.err(`factory: ${found.error}\n`);
    return 1;
  }
  const report = await validateAndCompile({ dir: found.root, cwd: rt.cwd, seams });
  if (!report.ok) {
    rt.err(formatHuman(report));
    return 1;
  }
  const ws = loadWorkspace(found.root);
  const ref = args.workflow ?? defaultSimulationWorkflow(entriesOf(ws, "Factory")[0]?.data);
  const [name, version] = ref.split("@") as [string, string | undefined];
  // A built-in template the repository doesn't define is compiled when it is asked for.
  const builtin =
    builtinEntries().some((b) => b.name === name) &&
    !entriesOf(ws, "WorkflowTemplate").some((e) => e.name === name);
  const compiled = await compileWorkspace(ws, builtin ? { builtins: true } : {});
  if (!compiled.ok) {
    rt.err(
      formatHuman({
        ...report,
        ok: false,
        problems: compileProblems(ws, compiled.error),
        summary: { ...report.summary, errors: compiled.error.length, warnings: 0 },
      }),
    );
    return 1;
  }
  const workflow: CompiledWorkflow | undefined = compiled.value.get(
    name,
    version === undefined ? undefined : Number(version),
  );
  if (!workflow) {
    const names = compiled.value.workflows.map((w) => `${w.pin.name}@${w.pin.version}`).sort();
    rt.err(
      `factory: no workflow ${ref} in ${ws.rootDisplay}/workflows or the built-in templates${names.length ? ` (there are: ${names.join(", ")})` : ""}\n`,
    );
    return 1;
  }

  const repo =
    args.repo ??
    defaultSimulationRepo(entriesOf(ws, "Factory")[0]?.data, workflow.pin) ??
    "acme/app";
  const nameErrors = scenarioNameErrors(workflow, scenario);
  if (nameErrors.length > 0) {
    for (const e of nameErrors) rt.err(`factory: ${args.scenario ?? "scenario"}: ${e}\n`);
    return 2;
  }
  const result = await simulate(
    workflow,
    {
      title: args.title,
      ...(args.body === undefined ? {} : { body: args.body }),
      repo,
      ...(args.labels.length > 0 ? { labels: args.labels } : {}),
    },
    // What the live engine enforces (R2c SYS-16): the real approval and budget policies.
    { policies: approvalPolicies(), budget: budgetPolicy(), ...scenario },
  );

  const output: SimulateOutput = {
    ok: true,
    workflow: {
      name: workflow.pin.name,
      version: workflow.pin.version,
      file: workflow.source.file,
      configDigest: workflow.configDigest,
    },
    workItem: {
      title: args.title,
      ...(args.body === undefined ? {} : { body: args.body }),
      labels: args.labels,
      repo,
    },
    scenario: args.scenario ?? null,
    status: result.status,
    reason: result.reason ?? null,
    path: result.path.map((s) => ({
      stage: s.stage.id,
      attempt: s.stage.attempt,
      kind: s.kind ?? null,
      skipped: s.skipped ?? null,
    })),
    actions: result.actions,
    events: result.events,
    replayMatches: result.replayMatches,
  };
  rt.out(args.json ? `${JSON.stringify(output, null, 2)}\n` : formatSimulation(output));
  return 0;
}

// ---------------------------------------------------------------------------------------------
// Output

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** One line about an event: what it says, beyond its type. */
export function describeEvent(e: FactoryEvent): string {
  const p = (isRec(e.payload) ? e.payload : {}) as Record<string, unknown>;
  const stage = isRec(p.stage) ? `${str(p.stage.id) ?? "?"}#${String(p.stage.attempt ?? "?")}` : "";
  switch (e.type) {
    case "run.status_changed":
      return `${str(p.from) ?? "?"} → ${str(p.to) ?? "?"}${str(p.reason) ? ` (${str(p.reason)})` : ""}`;
    case "run.risk_classified":
      return `risk ${str(p.tier) ?? "?"}${str(p.previousTier) ? ` (was ${str(p.previousTier)})` : ""}`;
    case "work_item.classified":
      return [str(p.class), str(p.riskTier)].filter(Boolean).join(", ");
    case "stage.skipped":
      return `${stage} (${str(p.reason) ?? "skipped"})`;
    case "stage.completed":
      return `${stage} ${str(p.outcome) ?? ""}`.trim();
    case "stage.retry_scheduled":
      return `${stage} (${str(p.cause) ?? "retry"}${str(p.gate) ? `: ${str(p.gate)}` : ""})`;
    case "artifact.recorded": {
      const m = isRec(p.manifest) ? p.manifest : {};
      return `${str(m.name) ?? "?"} (${str(m.type) ?? "?"})`;
    }
    case "gate.result_recorded":
      return `${str(p.gate) ?? "?"}: ${str(p.result) ?? "?"}`;
    case "gate.pass_completed":
      return `${stage} ${str(p.outcome) ?? ""}`.trim();
    case "approval.requested":
      return `${stage} ${str(p.policy) ?? ""}`.trim();
    case "approval.decided": {
      const actor = e.actor as { kind: string; id?: string };
      return `${str(p.decision) ?? "?"}${actor.id ? ` by ${actor.id}` : ""}`;
    }
    case "timer.set":
      return `${str(p.purpose) ?? ""}`;
    case "effect.requested":
    case "effect.started":
    case "effect.succeeded":
    case "effect.failed":
      return str(p.effect) ?? "";
    default:
      return stage;
  }
}

function formatSimulation(o: SimulateOutput): string {
  const lines: string[] = [];
  lines.push(
    `factory simulate: ${o.workflow.name}@${o.workflow.version} (${o.workflow.file}). Nothing runs and nothing is written.`,
  );
  lines.push(
    `work item: ${JSON.stringify(o.workItem.title)} in ${o.workItem.repo}${o.workItem.labels.length ? `, labels ${o.workItem.labels.join(", ")}` : ""}`,
  );
  lines.push(
    `scenario: ${o.scenario ?? "none (triage says low risk; every gate passes, every approval approves, every effect succeeds)"}`,
  );
  lines.push("");
  lines.push("Stages:");
  const width = Math.max(...o.path.map((s) => `${s.stage}#${s.attempt}`.length), 8);
  o.path.forEach((s, i) => {
    const label = s.skipped ? `(${s.stage})` : `${s.stage}#${s.attempt}`;
    const what = s.skipped ? `skipped: ${s.skipped}` : (s.kind ?? "");
    lines.push(`  ${String(i + 1).padStart(2)}. ${label.padEnd(width + 2)}  ${what}`.trimEnd());
  });
  if (o.actions.length > 0) {
    lines.push("");
    lines.push("People:");
    for (const a of o.actions)
      lines.push(
        `  ${a.kind}${a.stage ? ` at ${a.stage}` : ""}${a.detail ? ` (${a.detail})` : ""}`,
      );
  }
  lines.push("");
  lines.push(`Result: ${o.status}${o.reason ? ` (${o.reason})` : ""}`);
  lines.push("");
  lines.push(`Events a real run would record (${o.events.length}):`);
  const typeWidth = Math.max(...o.events.map((e) => e.type.length), 10);
  o.events.forEach((e, i) => {
    const detail = describeEvent(e);
    lines.push(`  ${String(i + 1).padStart(3)}. ${e.type.padEnd(typeWidth)}  ${detail}`.trimEnd());
  });
  lines.push("");
  lines.push(
    o.replayMatches
      ? "replay: folding the log again gives the same run."
      : "replay: folding the log again gives a different run. This is an engine bug; please report it.",
  );
  return `${lines.join("\n")}\n`;
}
