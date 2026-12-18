/**
 * CEL types `3` as an `int` and `3.0` as a `double`, so a workflow's `params` take the type their
 * defaults are written as. Parsed YAML loses that (both are the number 3), and so does JSON. A
 * document's typed twin keeps it: the same data, with each integer written as an integer turned
 * into a `bigint`, which `fromValue` (@agentrail/cel) types `int`.
 *
 * `factory validate` (packages/cli) and `compileFactory` both read the twin through `typedYaml`,
 * so the two type an expression's params the same way.
 */
import { type Document, parseDocument, visit } from "yaml";

const INT_TAG = "tag:yaml.org,2002:int";
const FLOAT_TAG = "tag:yaml.org,2002:float";

/** Written as a float: a decimal point, an exponent, `.inf` or `.nan`. Hex digits aren't. */
const writtenAsFloat = (written: string) =>
  !/^[-+]?0x[0-9a-f]+$/i.test(written) && /[.e]|inf|nan/i.test(written);

/**
 * The document as plain data, with integers written as integers (`5`, `0x1e`, `0o17`) turned into
 * `bigint` and decimals (`5.0`, `0.03`, `1e3`) left as `number`. Integers beyond ±2^53 stay
 * `number`: CEL binds no more than that exactly.
 *
 * The data comes from yaml's own `toJS`, on a copy whose integer scalars hold a `bigint`. So
 * aliases resolve as they do in the document's data: each anchor converted once and shared, a
 * self-reference kept as a reference, and an alias expansion past yaml's `maxAliasCount` refused
 * with the same error.
 */
export function typedYaml(doc: Document): unknown {
  const copy = doc.clone();
  visit(copy, {
    Scalar(_, node) {
      const v = node.value;
      if (typeof v !== "number" || !Number.isSafeInteger(v) || node.tag === FLOAT_TAG) return;
      const written = typeof node.source === "string" ? node.source : String(v);
      if (node.tag === INT_TAG || !writtenAsFloat(written)) node.value = BigInt(v);
    },
  });
  return copy.toJS();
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
