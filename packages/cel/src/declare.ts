/**
 * Builds CEL declarations from the things a factory definition already says about its data:
 * JSON Schemas (artifacts, the work item) and literal values (workflow params, runner config).
 *
 * The result is a `CelShape`, which can say `dyn` where the source leaves the type open.
 * Shapes are engine declarations. `toDeclaration` also reports the paths typed as `dyn`.
 */
import type { CelDeclaration, CelVariables } from "./env.ts";

export type CelShape = CelDeclaration;

export type JsonSchemaNode = boolean | { readonly [keyword: string]: unknown };

/** A set of schemas, found by `$id`, so `$ref`s between files resolve. */
export interface SchemaDocument {
  readonly id: string;
  readonly schema: { readonly [keyword: string]: unknown };
}

const MAX_DEPTH = 16;
/**
 * How many times one `$ref` may expand inside itself before the inner copy is `dyn`. A schema
 * that refers to itself k times would otherwise grow as k^(MAX_DEPTH / 2) (P1-R1b CEL-02).
 * With 2, `node.parent.parent` is still typed and `node.parent.parent.parent` is `dyn`.
 */
const MAX_RECURSION = 2;
/** Shapes one schema may expand into; past this, objects and arrays are `dyn`. */
const MAX_SHAPES = 2048;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isRecordShape = (s: CelShape): s is CelVariables =>
  typeof s === "object" && !Array.isArray(s);

const isListShape = (s: CelShape): s is readonly [CelShape] => Array.isArray(s) && s.length === 1;

const isMapShape = (s: CelShape): s is readonly ["map", CelShape] =>
  Array.isArray(s) && s[0] === "map";

const isOpenRecordShape = (s: CelShape): s is readonly ["record", CelVariables, CelShape] =>
  Array.isArray(s) && s[0] === "record";

const same = (a: CelShape, b: CelShape) => JSON.stringify(a) === JSON.stringify(b);

function pointerGet(root: unknown, pointer: string): unknown {
  if (pointer === "") return root;
  if (!pointer.startsWith("/")) return undefined;
  let node = root;
  for (const raw of pointer.slice(1).split("/")) {
    if (/~(?![01])/.test(raw)) return undefined;
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(node)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(key)) return undefined;
      const index = Number(key);
      if (index >= node.length || !Object.hasOwn(node, index)) return undefined;
      node = node[index];
    } else if (isObject(node)) {
      if (!Object.hasOwn(node, key)) return undefined;
      node = node[key];
    } else {
      return undefined;
    }
  }
  return node;
}

/** Resolves `$ref` against `base`. Returns the node and the `$id` its own refs resolve against. */
function resolveRef(
  ref: string,
  base: string,
  docs: readonly SchemaDocument[],
): { node: unknown; base: string; key: string } | undefined {
  let url: URL;
  try {
    url = new URL(ref, base);
  } catch {
    return undefined;
  }
  const id = `${url.origin}${url.pathname}`;
  const doc = docs.find((d) => d.id === id);
  if (!doc) return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(url.hash.replace(/^#/, ""));
  } catch {
    return undefined;
  }
  const node = pointerGet(doc.schema, pointer);
  return node === undefined ? undefined : { node, base: id, key: `${id}#${pointer}` };
}

function scalarOf(value: unknown): CelShape {
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "bigint") return "int";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "double";
  return "dyn";
}

/**
 * The CEL shape of the values a JSON Schema allows.
 *
 * | JSON Schema | CEL |
 * | --- | --- |
 * | `string` (any pattern, format or enum of strings) | `string` |
 * | `integer` | `int` |
 * | `number` | `double` |
 * | `boolean` | `bool` |
 * | `array` with `items` | `list(<items>)` |
 * | `object` with `properties` | a record of those properties, with a fallback for explicit additional properties |
 * | `object` with free keys | `map(string, <additional property type>)` |
 * | `const` / `enum` | the type of the values, when they share one |
 * | `allOf` | the records merged |
 * | `oneOf` / `anyOf` | the branches' type when they all agree |
 * | `{}`, `true`, mixed types | `dyn` (open) |
 */
export function fromJsonSchema(
  schema: JsonSchemaNode,
  options: { base?: string; schemas?: readonly SchemaDocument[] } = {},
): CelShape {
  const docs = options.schemas ?? [];
  let shapes = 0;
  /** `path` holds the `$ref` targets being expanded around this node, outermost first. */
  const visit = (
    node: unknown,
    base: string,
    depth: number,
    path: readonly string[] = [],
  ): CelShape => {
    if (depth > MAX_DEPTH || !isObject(node)) return "dyn";
    shapes++;
    if (typeof node.$ref === "string") {
      const target = resolveRef(node.$ref, base, docs);
      if (!target) return "dyn";
      const expanding = path.filter((key) => key === target.key).length;
      if (expanding >= MAX_RECURSION) return "dyn";
      return visit(target.node, target.base, depth + 1, [...path, target.key]);
    }
    if ("const" in node) return scalarOf(node.const);
    if (Array.isArray(node.enum)) {
      const shapes = node.enum.map(scalarOf);
      return unifyAll(shapes);
    }
    for (const key of ["oneOf", "anyOf"] as const) {
      const branches = node[key];
      if (Array.isArray(branches) && node.type === undefined && node.properties === undefined) {
        const branchShapes = branches.map((b) => visit(b, base, depth + 1, path));
        const first = branchShapes[0];
        return first !== undefined && branchShapes.every((s) => same(s, first)) ? first : "dyn";
      }
    }
    let type = node.type;
    if (Array.isArray(type)) {
      const nonNull = type.filter((t) => t !== "null");
      if (nonNull.length === 2 && nonNull.includes("integer") && nonNull.includes("number")) {
        type = "number";
      } else {
        type = nonNull.length === 1 ? nonNull[0] : undefined;
        if (type === undefined) return "dyn";
      }
    }
    if (
      type === undefined &&
      (isObject(node.properties) || "additionalProperties" in node || Array.isArray(node.allOf))
    ) {
      type = "object";
    }
    if ((depth === MAX_DEPTH || shapes > MAX_SHAPES) && (type === "array" || type === "object"))
      return "dyn";
    switch (type) {
      case "string":
        return "string";
      case "integer":
        return "int";
      case "number":
        return "double";
      case "boolean":
        return "bool";
      case "array":
        return [node.items === undefined ? "dyn" : visit(node.items, base, depth + 1, path)];
      case "object": {
        const fields: Record<string, CelShape> = Object.create(null);
        let additional: CelShape | undefined;
        for (const part of Array.isArray(node.allOf) ? node.allOf : []) {
          const shape = visit(part, base, depth + 1, path);
          if (isRecordShape(shape)) {
            Object.assign(fields, shape);
          } else if (isOpenRecordShape(shape)) {
            Object.assign(fields, shape[1]);
            additional = shape[2];
          } else if (isMapShape(shape)) {
            additional = shape[1];
          }
        }
        if (isObject(node.properties)) {
          for (const [name, sub] of Object.entries(node.properties)) {
            fields[name] = visit(sub, base, depth + 1, path);
          }
        }
        if (node.additionalProperties === false) return fields;
        if (node.additionalProperties !== undefined) {
          additional = visit(node.additionalProperties, base, depth + 1, path);
        }
        if (Object.keys(fields).length === 0) return ["map", additional ?? "dyn"];
        return additional === undefined ? fields : ["record", fields, additional];
      }
      default:
        return "dyn";
    }
  };
  return visit(schema, options.base ?? "https://schemas.invalid/inline.schema.json", 0);
}

/**
 * The CEL shape of a literal value. A `bigint` is an `int` and a `number` is a `double`, the way
 * `evaluate` returns them. Callers that read YAML turn integer literals (`5`) into `bigint` and
 * keep decimal ones (`5.0`, `0.03`) as `number`, so the type follows how the value is written.
 * A list's items are unified: records merge their fields, and `int` widens to `double`.
 */
export function fromValue(value: unknown): CelShape {
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "bigint") return "int";
  if (typeof value === "number") return "double";
  if (Array.isArray(value)) return [value.length === 0 ? "dyn" : unifyAll(value.map(fromValue))];
  if (isObject(value)) {
    const fields: Record<string, CelShape> = Object.create(null);
    for (const [k, v] of Object.entries(value)) fields[k] = fromValue(v);
    return fields;
  }
  return "dyn";
}

/** The shape that holds values of either shape: records gain fields, numbers widen. */
export function unify(a: CelShape, b: CelShape): CelShape {
  if (same(a, b)) return a;
  if ((a === "int" && b === "double") || (a === "double" && b === "int")) return "double";
  if (isListShape(a) && isListShape(b)) return [unify(a[0], b[0])];
  if (isMapShape(a) && isMapShape(b)) return ["map", unify(a[1], b[1])];
  if (isRecordShape(a) && isRecordShape(b)) {
    const out: Record<string, CelShape> = Object.create(null);
    for (const [k, v] of Object.entries(a)) out[k] = v;
    for (const [k, v] of Object.entries(b)) {
      out[k] = Object.hasOwn(out, k) ? unify(out[k] as CelShape, v) : v;
    }
    return out;
  }
  return "dyn";
}

function unifyAll(shapes: readonly CelShape[]): CelShape {
  const [first, ...rest] = shapes;
  return first === undefined ? "dyn" : rest.reduce(unify, first);
}

/**
 * The shape every one of the given shapes satisfies: only the fields they all have, with types
 * they agree on. Used when one expression runs against several objects, such as a gate used by
 * stages on different runners.
 */
export function intersect(a: CelShape, b: CelShape): CelShape {
  if (same(a, b)) return a;
  if (isListShape(a) && isListShape(b)) return [intersect(a[0], b[0])];
  if (isMapShape(a) && isMapShape(b)) return ["map", intersect(a[1], b[1])];
  if (isRecordShape(a) && isRecordShape(b)) {
    const out: Record<string, CelShape> = Object.create(null);
    for (const [k, v] of Object.entries(a)) {
      if (Object.hasOwn(b, k)) {
        const other = b[k];
        if (other !== undefined) out[k] = intersect(v, other);
      }
    }
    return out;
  }
  return "dyn";
}

export interface Declared {
  readonly declaration: CelDeclaration;
  /** Paths to `dyn` declarations. `[]` indicates list items and `.*` free keys. */
  readonly open: readonly string[];
}

/** Returns the engine declaration and lists its dynamic paths. */
export function toDeclaration(shape: CelShape, root: string): Declared {
  const open: string[] = [];
  const visit = (s: CelShape, path: string): void => {
    if (s === "dyn") {
      open.push(path);
    } else if (isListShape(s)) {
      visit(s[0], `${path}[]`);
    } else if (isMapShape(s)) {
      visit(s[1], `${path}.*`);
    } else if (isOpenRecordShape(s)) {
      visit(s[1], path);
      visit(s[2], `${path}.*`);
    } else if (isRecordShape(s)) {
      for (const [k, v] of Object.entries(s)) visit(v, `${path}.${k}`);
    }
  };
  visit(shape, root);
  return { declaration: shape, open };
}

/** Turns a map of shapes into engine variables, collecting every open path. */
export function toVariables(shapes: { readonly [name: string]: CelShape }): {
  variables: CelVariables;
  open: string[];
} {
  const variables: Record<string, CelDeclaration> = Object.create(null);
  const open: string[] = [];
  for (const [name, shape] of Object.entries(shapes)) {
    const d = toDeclaration(shape, name);
    open.push(...d.open);
    variables[name] = d.declaration;
  }
  return { variables, open };
}
