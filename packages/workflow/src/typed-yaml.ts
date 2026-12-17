/**
 * CEL types `3` as an `int` and `3.0` as a `double`, so a workflow's `params` take the type their
 * defaults are written as. Parsed YAML loses that (both are the number 3), and so does JSON. A
 * document's typed twin keeps it: the same data, with each integer written as an integer turned
 * into a `bigint`, which `fromValue` (@agentrail/cel) types `int`.
 *
 * `factory validate` (packages/cli) and `compileFactory` both read the twin through `typedYaml`,
 * so the two type an expression's params the same way.
 */
import { type Document, isAlias, isMap, isScalar, isSeq, parseDocument } from "yaml";

/**
 * The document as plain data, with integers written as integers (`5`) turned into `bigint` and
 * decimals (`5.0`, `0.03`, `1e3`) left as `number`. Integers beyond ±2^53 stay `number`: CEL
 * binds no more than that exactly.
 */
export function typedYaml(doc: Document): unknown {
  const go = (node: unknown, depth: number): unknown => {
    if (depth > 64) return undefined;
    if (isAlias(node)) return go(node.resolve(doc), depth + 1);
    if (isMap(node)) {
      const out: Record<string, unknown> = {};
      for (const pair of node.items) {
        const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
        out[key] = go(pair.value, depth + 1);
      }
      return out;
    }
    if (isSeq(node)) return node.items.map((n) => go(n, depth + 1));
    if (isScalar(node)) {
      const v = node.value;
      if (typeof v === "number" && Number.isSafeInteger(v)) {
        const written = typeof node.source === "string" ? node.source : String(v);
        return /[.eE]|inf|nan/i.test(written) ? v : BigInt(v);
      }
      return v;
    }
    return undefined;
  };
  return go(doc.contents, 0);
}

/**
 * Parses one YAML document as `parse` from `yaml` does (its warnings go to the process, its first
 * error is thrown), and returns the data with its typed twin (`typedYaml`).
 */
export function parseTypedYaml(text: string): { data: unknown; typed: unknown } {
  const doc = parseDocument(text);
  for (const warning of doc.warnings) process.emitWarning(warning);
  if (doc.errors.length > 0) throw doc.errors[0];
  return { data: doc.toJS(), typed: typedYaml(doc) };
}

/**
 * A JSON value's typed twin: each safe integer as a `bigint`. JSON writes a whole number without
 * a decimal point, so this is what `typedYaml` gives the same value written as YAML, as the
 * built-in templates are (their JSON is generated from YAML, and `factory validate` reads them back
 * as YAML).
 */
export function integersAsBigint(value: unknown): unknown {
  if (typeof value === "number") return Number.isSafeInteger(value) ? BigInt(value) : value;
  if (Array.isArray(value)) return value.map(integersAsBigint);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, integersAsBigint(item)]),
    );
  return value;
}
