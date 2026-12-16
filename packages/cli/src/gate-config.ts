/**
 * Loads a `.factory/` directory into the plain `FactoryConfig` the verify pipeline runs under,
 * with `factory validate`'s own functions: the same schema, reference and CEL checks, and the
 * same `extends:` resolution. A directory that doesn't validate is refused, so a broken base
 * configuration is an error, never a silently weaker gate set.
 *
 * `factory gate run` passes this to `baseConfigLoader`, which hands it `.factory/` as it is at the
 * pull request's base commit.
 */
import type { FactorySpec, GateSpec, RunnerSpec } from "@agentrail/contracts";
import type { FactoryConfig, LoadConfigResult } from "@agentrail/verify";
import { resolveExtends } from "./checks/extends.ts";
import { defaultSeams } from "./defaults.ts";
import { Reporter } from "./report.ts";
import type { Seams } from "./seams.ts";
import { isRec } from "./util.ts";
import { validateFactory } from "./validate.ts";
import { type DocEntry, entriesOf, loadWorkspace } from "./workspace.ts";

const specOf = (entry: DocEntry) =>
  isRec(entry.data) && isRec(entry.data.spec) ? entry.data.spec : undefined;

export function loadFactoryConfig(
  factoryDir: string,
  seams: Seams = defaultSeams(),
): LoadConfigResult {
  const report = validateFactory({ dir: factoryDir, cwd: factoryDir, seams });
  if (!report.ok) {
    const first = report.problems
      .filter((p) => p.severity === "error")
      .slice(0, 3)
      .map((p) => `${p.file}${p.line === null ? "" : `:${p.line}`}: ${p.message}`);
    return {
      ok: false,
      error: `.factory/ at the base revision does not validate (${report.summary.errors} error${report.summary.errors === 1 ? "" : "s"}): ${first.join("; ")}`,
    };
  }
  const ws = loadWorkspace(factoryDir);
  const reporters = new Map(ws.entries.map((e) => [e, new Reporter([])] as const));
  const effective = resolveExtends(ws, reporters);

  const factoryEntry = entriesOf(ws, "Factory")[0];
  const factory = factoryEntry ? specOf(factoryEntry) : undefined;
  if (!factory)
    return { ok: false, error: ".factory/factory.yaml is missing at the base revision" };

  const config: FactoryConfig = {
    factory: factory as FactorySpec,
    workflows: [],
    gates: {},
    runners: {},
  };
  for (const entry of entriesOf(ws, "WorkflowTemplate")) {
    const eff = effective.get(entry);
    const meta = isRec(entry.data) && isRec(entry.data.metadata) ? entry.data.metadata : {};
    if (!eff || entry.name === undefined) continue;
    config.workflows.push({
      name: entry.name,
      version: typeof meta.version === "number" ? meta.version : Number(meta.version ?? 0),
      spec: eff.spec,
      complete: eff.complete,
    });
  }
  for (const entry of entriesOf(ws, "Gate")) {
    const spec = specOf(entry);
    if (spec && entry.name) config.gates[entry.name] = spec as GateSpec;
  }
  for (const entry of entriesOf(ws, "Runner")) {
    const spec = specOf(entry);
    if (spec && entry.name) config.runners[entry.name] = spec as RunnerSpec;
  }
  return { ok: true, config };
}

/** `--isolation local` runs every gate on this machine, so each runner also permits `direct`. */
export function allowDirect(runners: FactoryConfig["runners"]): FactoryConfig["runners"] {
  return Object.fromEntries(
    Object.entries(runners).map(([name, spec]) => [
      name,
      spec.isolation?.includes("direct")
        ? spec
        : { ...spec, isolation: [...(spec.isolation ?? []), "direct" as const] },
    ]),
  );
}
