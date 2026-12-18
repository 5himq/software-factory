/**
 * CEL at run time: the variables an expression sees, and evaluation of conditions (`when`, risk
 * rules) and `{{ }}` templates (a stage's `profile`, an approval stage's `policy`, an effect's
 * `with`). The declarations follow the CLI's scopes (packages/cli/src/checks/cel-scope.ts), so an
 * expression `factory validate` accepted type-checks the same way here:
 *
 * - `work`: the WorkItem, typed from work-item.schema.json (`work.params` is a dynamic map);
 * - `change`: `{ paths, lines_changed, files_changed }` of the run's current change, or empty;
 * - `risk`: `{ tier }`; `run`: `{ id, status, reason, in_change_window }`;
 * - `params`: the workflow's params merged with the run's, typed as the defaults are written
 *   (`3` an `int`, `3.0` a `double`; `RunConfig.paramShape`), else from their values;
 * - each artifact declared with a `schema`, by name, once a stage has produced it and its JSON
 *   content is at hand.
 *
 * Evaluation is pure (cel-go in WASM, no clock, no I/O), so the run domain calls it while
 * deciding. Compiled programs are cached by expression and declarations.
 */
import {
  builtinVariables,
  type CelShape,
  type CheckedProgram,
  compile,
  evaluate,
  fromJsonSchema,
  fromValue,
  type JsonSchemaNode,
  type SchemaDocument,
  toVariables,
} from "@agentrail/cel";
import {
  type ArtifactSchema,
  loadSchemas,
  type RiskTier,
  type WorkItem,
} from "@agentrail/contracts";

/** What a change looks like to CEL. */
export type ChangeStats = { paths: string[]; linesChanged: number; filesChanged: number };

export const NO_CHANGE: ChangeStats = { paths: [], linesChanged: 0, filesChanged: 0 };

/**
 * A change whose paths and size couldn't be read (the forge didn't answer). It is not an empty
 * diff: CEL sees no `change` at all, so an expression that reads it fails, and a risk rule that
 * fails counts as matching (`classify` fails closed).
 */
export const UNKNOWN_CHANGE = "unknown" as const;

export type CelScope = {
  shapes: Record<string, CelShape>;
  bindings: Record<string, unknown>;
};

export type ScopeInput = {
  workItem: WorkItem;
  params?: Record<string, unknown>;
  /**
   * The CEL type the workflow's YAML gives its params (`RunConfig.paramShape`). A whole number
   * where it declares an `int` is an `int`; every other value is typed from itself.
   */
  paramShape?: CelShape;
  risk?: RiskTier;
  run?: { id: string; status: string; reason?: string };
  change?: ChangeStats | typeof UNKNOWN_CHANGE;
  /** Artifacts CEL may read: their declared schema and, when known, their JSON content. */
  artifacts?: Record<string, { schema?: ArtifactSchema; content?: unknown }>;
};

let work: CelShape | undefined;
function workShape(): CelShape {
  if (work === undefined) {
    const docs: SchemaDocument[] = loadSchemas().map((s) => ({ id: s.id, schema: s.schema }));
    const entry = docs.find((d) => d.id.endsWith("/work-item.schema.json"));
    work = entry ? fromJsonSchema(entry.schema, { base: entry.id, schemas: docs }) : "dyn";
  }
  return work;
}

/** Names the factory binds itself; an artifact with one of these names isn't readable. */
const RESERVED = new Set(["work", "change", "risk", "run", "params", "runner", "event"]);

/**
 * The shape a list declares for its items (`[item]`): undefined for any other shape, so a list
 * value overriding a record default isn't typed by the record's fields.
 */
function itemOf(shape: CelShape | undefined): CelShape | undefined {
  return Array.isArray(shape) && shape.length === 1 ? shape[0] : undefined;
}

/**
 * The shape a record declares for one field (`{ field: shape }`): undefined for any other shape,
 * so an object value overriding a list default isn't typed by the list's item.
 */
function fieldOf(shape: CelShape | undefined, key: string): CelShape | undefined {
  if (shape === undefined || typeof shape === "string" || Array.isArray(shape)) return undefined;
  return Object.hasOwn(shape, key) ? (shape as Record<string, CelShape>)[key] : undefined;
}

/**
 * `value` with each whole number that `declared` types `int` as a `bigint`, so `fromValue` types
 * it `int` too. The bindings keep the plain numbers: CEL binds a whole number to an `int`.
 */
function asDeclared(value: unknown, declared: CelShape | undefined): unknown {
  if (declared === undefined) return value;
  if (declared === "int")
    return typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : value;
  if (Array.isArray(value)) return value.map((item) => asDeclared(item, itemOf(declared)));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, asDeclared(v, fieldOf(declared, k))]),
    );
  return value;
}

/**
 * Where `value` holds a number that isn't a whole one (or is beyond ±2^53) at a place `declared`
 * types `int`: its path (`retries`, `limits.max`, `steps[2]`). Undefined when there is none.
 */
export function inexactInteger(
  value: unknown,
  declared: CelShape | undefined,
  path = "",
): string | undefined {
  if (declared === undefined) return undefined;
  if (declared === "int")
    return typeof value === "number" && !Number.isSafeInteger(value) ? path : undefined;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = inexactInteger(item, itemOf(declared), `${path}[${i}]`);
      if (found !== undefined) return found;
    }
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      const found = inexactInteger(v, fieldOf(declared, k), path === "" ? k : `${path}.${k}`);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

export function scopeOf(input: ScopeInput): CelScope {
  const unknown = input.change === UNKNOWN_CHANGE;
  const change: ChangeStats =
    input.change === undefined || input.change === UNKNOWN_CHANGE ? NO_CHANGE : input.change;
  const params = input.params ?? {};
  const shapes: Record<string, CelShape> = {
    work: workShape(),
    change: builtinVariables.change,
    risk: builtinVariables.risk,
    run: builtinVariables.run,
    params: fromValue(asDeclared(params, input.paramShape)),
  };
  const bindings: Record<string, unknown> = {
    work: input.workItem,
    change: {
      paths: change.paths,
      lines_changed: change.linesChanged,
      files_changed: change.filesChanged,
    },
    risk: { tier: input.risk ?? "low" },
    run: {
      id: input.run?.id ?? "",
      status: input.run?.status ?? "queued",
      reason: input.run?.reason ?? "",
      in_change_window: false,
    },
    params,
  };
  if (unknown) delete bindings.change;
  for (const [name, artifact] of Object.entries(input.artifacts ?? {})) {
    if (RESERVED.has(name) || artifact.schema === undefined) continue;
    shapes[name] = fromJsonSchema(artifact.schema as JsonSchemaNode);
    if (artifact.content !== undefined) bindings[name] = artifact.content;
  }
  return { shapes, bindings };
}

const programs = new Map<string, CheckedProgram | { error: string }>();

function program(expression: string, scope: CelScope, expect: "bool" | "any") {
  const { variables } = toVariables(scope.shapes);
  const key = `${expect}\u0000${expression}\u0000${JSON.stringify(variables)}`;
  let cached = programs.get(key);
  if (cached === undefined) {
    const checked = compile(expression, { variables, expect });
    cached = checked.ok
      ? checked.program
      : { error: checked.errors.map((e) => `${e.line}:${e.column}: ${e.message}`).join("; ") };
    if (programs.size > 2048) programs.clear();
    programs.set(key, cached);
  }
  return cached;
}

export type CelResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Type-checks an expression in a scope without evaluating it (compile uses this). */
export function checkCel(expression: string, scope: CelScope, expect: "bool" | "any" = "bool") {
  const p = program(expression, scope, expect);
  return "error" in p ? ({ ok: false, error: p.error } as const) : ({ ok: true } as const);
}

function toJson(value: unknown): unknown {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(toJson);
  if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [k, toJson(v)]));
  return value;
}

export function evalCel(
  expression: string,
  scope: CelScope,
  expect: "bool" | "any" = "bool",
): CelResult<unknown> {
  const p = program(expression, scope, expect);
  if ("error" in p) return { ok: false, error: p.error };
  const result = evaluate(p, scope.bindings);
  return result.ok
    ? { ok: true, value: toJson(result.value) }
    : { ok: false, error: result.error.message };
}

export function evalCondition(expression: string, scope: CelScope): CelResult<boolean> {
  const result = evalCel(expression, scope, "bool");
  if (!result.ok) return result;
  return typeof result.value === "boolean"
    ? { ok: true, value: result.value }
    : { ok: false, error: `expected a bool, got ${typeof result.value}` };
}

export function isTemplate(text: string): boolean {
  const start = text.indexOf("{{");
  return start !== -1 && text.includes("}}", start + 2);
}

/**
 * Renders a `{{ <CEL> }}` template. A string that is one template gives the expression's value;
 * text around templates makes the result a string.
 */
export function renderTemplate(text: string, scope: CelScope): CelResult<unknown> {
  const whole = /^\s*\{\{([\s\S]*?)\}\}\s*$/.exec(text);
  if (whole) return evalCel((whole[1] ?? "").trim(), scope, "any");
  let out = "";
  let last = 0;
  while (last < text.length) {
    const start = text.indexOf("{{", last);
    if (start === -1) break;
    const end = text.indexOf("}}", start + 2);
    if (end === -1) break;
    const value = evalCel(text.slice(start + 2, end).trim(), scope, "any");
    if (!value.ok) return value;
    out += text.slice(last, start) + String(value.value);
    last = end + 2;
  }
  return { ok: true, value: out + text.slice(last) };
}

/** Renders every string in a JSON value. */
export function renderValue(value: unknown, scope: CelScope): CelResult<unknown> {
  if (typeof value === "string")
    return isTemplate(value) ? renderTemplate(value, scope) : { ok: true, value };
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const r = renderValue(item, scope);
      if (!r.ok) return r;
      out.push(r.value);
    }
    return { ok: true, value: out };
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const r = renderValue(v, scope);
      if (!r.ok) return r;
      out[k] = r.value;
    }
    return { ok: true, value: out };
  }
  return { ok: true, value };
}

const ORDER: Record<RiskTier, number> = { low: 0, medium: 1, high: 2 };

export function maxTier(a: RiskTier, b: RiskTier): RiskTier {
  return ORDER[b] > ORDER[a] ? b : a;
}

export function tierAbove(a: RiskTier, b: RiskTier): boolean {
  return ORDER[a] > ORDER[b];
}

export type Classification = {
  tier: RiskTier;
  /**
   * The rule that set the tier, `default`, or what set the floor when the floor won (`triage`
   * for the triage agent's own tier).
   */
  rule: number | "default" | "triage";
  /** Rules that failed to evaluate. They count as matching: classification fails closed. */
  errors: { rule: number; error: string }[];
};

/**
 * Every rule is evaluated and the highest matching tier wins (risk.schema). `floor` is a tier the
 * result can't go below: the triage agent's suggestion, or the run's tier before.
 */
export function classify(
  risk: { classify?: { when: string; tier: RiskTier }[]; default: RiskTier } | undefined,
  scope: CelScope,
  floor?: RiskTier,
  /** What set the floor: `triage` (the agent's own tier) or the rule an earlier pass found. */
  floorRule: Classification["rule"] = "default",
): Classification {
  let tier: RiskTier = risk?.default ?? "low";
  let rule: Classification["rule"] = "default";
  const errors: Classification["errors"] = [];
  (risk?.classify ?? []).forEach((r, i) => {
    const matched = evalCondition(r.when, scope);
    if (!matched.ok) errors.push({ rule: i, error: matched.error });
    if ((!matched.ok || matched.value) && tierAbove(r.tier, tier)) {
      tier = r.tier;
      rule = i;
    }
  });
  if (floor !== undefined && tierAbove(floor, tier)) {
    tier = floor;
    rule = floorRule;
  }
  return { tier, rule, errors };
}
