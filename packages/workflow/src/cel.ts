/**
 * CEL at run time: the variables an expression sees, and evaluation of conditions (`when`, risk
 * rules) and `{{ }}` templates (a stage's `profile`, an approval stage's `policy`, an effect's
 * `with`). The declarations follow the CLI's scopes (packages/cli/src/checks/cel-scope.ts), so an
 * expression `factory validate` accepted type-checks the same way here:
 *
 * - `work`: the WorkItem, typed from work-item.schema.json (`work.params` is a dynamic map);
 * - `change`: `{ paths, lines_changed, files_changed }` of the run's current change, or empty;
 * - `risk`: `{ tier }`; `run`: `{ id, status, reason, in_change_window }`;
 * - `params`: the workflow's params merged with the run's, typed from their values;
 * - each artifact declared with a `schema`, by name, once a stage has produced it and its JSON
 *   content is at hand. A `null` field counts as absent (`has()` is false), and an expression
 *   is bound only the artifacts it reads, so content it doesn't read can't fail it.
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
  /**
   * The variables that are artifacts. Their content is an agent's, so an expression is bound
   * only those it reads: content it doesn't read can't fail it. Every other variable is bound.
   */
  artifacts?: readonly string[];
};

export type ScopeInput = {
  workItem: WorkItem;
  params?: Record<string, unknown>;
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
    params: fromValue(params),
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
  const artifacts: string[] = [];
  for (const [name, artifact] of Object.entries(input.artifacts ?? {})) {
    if (RESERVED.has(name) || artifact.schema === undefined) continue;
    const shape = fromJsonSchema(artifact.schema as JsonSchemaNode);
    shapes[name] = shape;
    artifacts.push(name);
    if (artifact.content !== undefined) bindings[name] = withoutNulls(artifact.content, shape);
  }
  return { shapes, bindings, ...(artifacts.length > 0 && { artifacts }) };
}

// ─── Artifact content and its declared shape ─────────────────────────────────────────────────────

type Shape = CelShape | undefined;
const isList = (s: Shape): s is readonly [CelShape] => Array.isArray(s) && s.length === 1;
const isMap = (s: Shape): s is readonly ["map", CelShape] =>
  Array.isArray(s) && s.length === 2 && s[0] === "map";
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The shape a record, a map or a record with extras declares for one of its fields. */
function fieldShape(s: Shape, key: string): Shape {
  if (isMap(s)) return s[1];
  if (Array.isArray(s) && s.length === 3 && s[0] === "record") {
    const [, fields, extra] = s as readonly ["record", Record<string, CelShape>, CelShape];
    return Object.hasOwn(fields, key) ? fields[key] : extra;
  }
  if (s === undefined || typeof s === "string" || Array.isArray(s)) return undefined;
  return Object.hasOwn(s, key) ? (s as Record<string, CelShape>)[key] : undefined;
}

const isRecordShape = (s: Shape) =>
  s !== undefined && typeof s !== "string" && (!Array.isArray(s) || s.length === 3);

/**
 * The content with each `null` field of a typed object field left out. An artifact `schema` can't
 * declare a nullable field, so an agent's `null` means "no value": CEL sees the field as absent
 * (`has()` is false) instead of failing to bind it. A `dyn` field keeps its `null`.
 */
function withoutNulls(value: unknown, shape: Shape): unknown {
  if (shape === undefined || shape === "dyn") return value;
  if (isList(shape))
    return Array.isArray(value) ? value.map((v) => withoutNulls(v, shape[0])) : value;
  if (!isObject(value) || !(isMap(shape) || isRecordShape(shape))) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    const field = fieldShape(shape, key);
    if (v === null && field !== undefined && field !== "dyn") continue;
    out[key] = withoutNulls(v, field);
  }
  return out;
}

const expected: Record<string, string> = {
  string: "a string",
  bool: "true or false",
  int: "a whole number",
  double: "a number",
};

function described(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "a list";
  if (typeof v === "object") return "an object";
  if (typeof v === "string")
    return `the string ${JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v)}`;
  return `${typeof v === "number" ? "the number " : ""}${String(v)}`;
}

/** What CEL's binder would refuse in `value` at `path`, mirroring go/cel-wasm `bind`. */
function bindProblem(value: unknown, shape: Shape, path: string): string | undefined {
  if (shape === undefined || shape === "dyn") return undefined;
  const fits =
    shape === "string"
      ? typeof value === "string"
      : shape === "bool"
        ? typeof value === "boolean"
        : shape === "int"
          ? typeof value === "number" && Number.isSafeInteger(value)
          : shape === "double"
            ? typeof value === "number" && Number.isFinite(value)
            : typeof shape === "string"
              ? true // a type artifact schemas don't declare: left to CEL
              : isList(shape)
                ? Array.isArray(value)
                : isObject(value);
  if (!fits) {
    const want =
      typeof shape === "string" ? expected[shape] : isList(shape) ? "a list" : "an object";
    return `${path} must be ${want}, not ${described(value)}`;
  }
  if (isList(shape) && Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const problem = bindProblem(item, shape[0], `${path}[${i}]`);
      if (problem) return problem;
    }
  } else if (isObject(value)) {
    for (const [key, v] of Object.entries(value)) {
      const problem = bindProblem(v, fieldShape(shape, key), `${path}.${key}`);
      if (problem) return problem;
    }
  }
  return undefined;
}

/**
 * Why CEL couldn't read an artifact's JSON content as its declared `schema` describes it, naming
 * the field (`hypotheses.needs_code_fix must be true or false, not the string "yes"`); undefined
 * when it can. A `null` field counts as absent, and fields the schema doesn't name are ignored,
 * as when the content is bound.
 */
export function artifactProblem(name: string, content: unknown, schema: ArtifactSchema) {
  const shape = fromJsonSchema(schema as JsonSchemaNode);
  return bindProblem(withoutNulls(content, shape), shape, name);
}

const programs = new Map<string, CheckedProgram | { error: string }>();

/** An expression's declarations, and the key its program and the artifacts it reads are cached by. */
function declarations(expression: string, scope: CelScope, expect: "bool" | "any") {
  const { variables } = toVariables(scope.shapes);
  return { variables, key: `${expect}\u0000${expression}\u0000${JSON.stringify(variables)}` };
}

function program(
  expression: string,
  scope: CelScope,
  expect: "bool" | "any",
  { variables, key } = declarations(expression, scope, expect),
) {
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

const reads = new Map<string, ReadonlySet<string>>();
const spellings = new Map<string, RegExp>();

/** Matches `name` written as a whole identifier. */
function spelling(name: string): RegExp {
  let pattern = spellings.get(name);
  if (pattern === undefined) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(`(^|[^A-Za-z0-9_])${escaped}($|[^A-Za-z0-9_])`);
    if (spellings.size > 2048) spellings.clear();
    spellings.set(name, pattern);
  }
  return pattern;
}

/**
 * The artifacts of `scope` an expression reads. A name the expression doesn't spell can't be one,
 * so most expressions cost nothing more; for one it does (it may be a field or sit in a string),
 * CEL's checker decides: the expression reads it if it no longer compiles without it.
 */
function readArtifacts(
  expression: string,
  scope: CelScope,
  expect: "bool" | "any",
  { variables, key }: ReturnType<typeof declarations>,
) {
  const spelledOut = (scope.artifacts ?? []).filter((name) => spelling(name).test(expression));
  if (spelledOut.length === 0) return new Set<string>();
  let names = reads.get(key);
  if (names === undefined) {
    const found = new Set<string>();
    for (const name of spelledOut) {
      const without: Record<string, unknown> = { ...variables };
      delete without[name];
      const checked = compile(expression, { variables: without as typeof variables, expect });
      if (!checked.ok) found.add(name);
    }
    names = found;
    if (reads.size > 2048) reads.clear();
    reads.set(key, names);
  }
  return names;
}

export function evalCel(
  expression: string,
  scope: CelScope,
  expect: "bool" | "any" = "bool",
): CelResult<unknown> {
  const declared = declarations(expression, scope, expect);
  const p = program(expression, scope, expect, declared);
  if ("error" in p) return { ok: false, error: p.error };
  // Only the artifacts the expression reads are bound, so content it doesn't read can't fail it.
  const artifacts = new Set(scope.artifacts);
  const read =
    artifacts.size === 0 ? artifacts : readArtifacts(expression, scope, expect, declared);
  const bindings =
    artifacts.size === 0
      ? scope.bindings
      : Object.fromEntries(
          Object.entries(scope.bindings).filter(([name]) => !artifacts.has(name) || read.has(name)),
        );
  const result = evaluate(p, bindings);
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
