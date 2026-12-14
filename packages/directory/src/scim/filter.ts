import { type Collection, core, invalid, type ScimResource } from "./model.ts";

type Predicate = (row: object) => boolean;
const fail = (): never => invalid("Invalid or unsupported SCIM filter", "invalidFilter");
function values(row: object, path: string[]): unknown[] {
  if (!path.length) return [row];
  const [first, ...rest] = path;
  return Object.entries(row)
    .filter(([k]) => k.toLowerCase() === first)
    .flatMap(([, v]) => {
      const items: unknown[] = Array.isArray(v) ? v : [v];
      return rest.length
        ? items.flatMap((x) => (x && typeof x === "object" ? values(x, rest) : []))
        : items;
    });
}
const common = [
  "id",
  "externalid",
  "displayname",
  "meta.resourcetype",
  "meta.created",
  "meta.lastmodified",
  "meta.version",
  "meta.location",
];
const email = ["value", "type", "display", "primary"];
const user = [
  "active",
  "username",
  "name",
  ...[
    "formatted",
    "familyname",
    "givenname",
    "middlename",
    "honorificprefix",
    "honorificsuffix",
  ].map((x) => "name." + x),
  "emails",
  ...email.map((x) => "emails." + x),
];
const group = ["members", "members.value"];
/** Bounded recursive descent: not/parentheses, value paths, then and, then or. */
export function filterResources(
  filter: string | undefined,
  collection: Collection,
): (row: ScimResource) => boolean {
  return compileFilter(filter, collection, [...common, ...(collection === "Users" ? user : group)]);
}

export function memberFilter(filter: string | undefined, collection: Collection): Predicate {
  return compileFilter(filter, collection, collection === "Users" ? email : ["value"]);
}

function compileFilter(
  filter: string | undefined,
  collection: Collection,
  allowed: string[],
): Predicate {
  if (filter === undefined) return () => true;
  if (typeof filter !== "string" || filter.length > 8192) fail();
  const tokens: string[] = [];
  let pos = 0;
  while (pos < filter.length) {
    const ch = filter[pos]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      pos++;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "[" || ch === "]") {
      tokens.push(ch);
      pos++;
      continue;
    }
    if (ch === '"') {
      const start = pos;
      pos++;
      while (pos < filter.length && filter[pos] !== '"') {
        if (filter[pos] === "\\") pos++;
        if (pos >= filter.length) return fail();
        pos++;
      }
      if (pos >= filter.length) return fail();
      pos++;
      tokens.push(filter.slice(start, pos));
      continue;
    }
    const start = pos;
    while (pos < filter.length) {
      const c = filter[pos]!;
      if (
        c === " " ||
        c === "\t" ||
        c === "\r" ||
        c === "\n" ||
        c === "(" ||
        c === ")" ||
        c === "[" ||
        c === "]" ||
        c === '"'
      )
        break;
      pos++;
    }
    tokens.push(filter.slice(start, pos));
  }
  if (tokens.length > 256) fail();
  let i = 0;
  function accept(s: string) {
    if (tokens[i]?.toLowerCase() !== s) return false;
    i++;
    return true;
  }
  function expression(allowed: string[], level: number): Predicate {
    if (level > 16) return fail();
    function atom(): Predicate {
      if (accept("(")) {
        const fn = expression(allowed, level + 1);
        if (!accept(")")) fail();
        return fn;
      }
      if (accept("not")) {
        if (!accept("(")) fail();
        const fn = expression(allowed, level + 1);
        if (!accept(")")) fail();
        return (row) => !fn(row);
      }
      const prefix = (core + (collection === "Users" ? "User" : "Group") + ":").toLowerCase();
      const attr = (tokens[i++] ?? "").toLowerCase();
      const name = attr.startsWith(prefix) ? attr.slice(prefix.length) : attr;
      if (!allowed.includes(name)) fail();
      const path = name.split(".");
      if (accept("[")) {
        if (name !== "members" && name !== "emails") fail();
        const fn = expression(name === "members" ? ["value"] : email, level + 1);
        if (!accept("]")) fail();
        return (row) => values(row, path).some((x) => !!x && typeof x === "object" && fn(x));
      }
      if (accept("pr"))
        return (row) =>
          values(row, path).some((x) =>
            typeof x === "object" && x !== null
              ? Object.keys(x).length > 0
              : x !== null && x !== "",
          );
      const op = (tokens[i++] ?? "").toLowerCase();
      if (!["eq", "ne", "co", "sw", "ew", "gt", "lt", "ge", "le"].includes(op)) fail();
      const literal = tokens[i++] ?? "";
      let expected: unknown;
      try {
        expected = JSON.parse(literal);
      } catch {
        return fail();
      }
      const isBool = name === "active" || name.endsWith("primary");
      if (
        isBool
          ? typeof expected !== "boolean" || !["eq", "ne"].includes(op)
          : typeof expected !== "string"
      )
        fail();
      return (row) =>
        values(row, path).some((actual) => {
          if (isBool) return op === "eq" ? actual === expected : actual !== expected;
          if (typeof actual !== "string" || typeof expected !== "string") return false;
          const exact =
            ["externalid", "id", "members.value", "meta.version", "meta.location"].includes(name) ||
            (allowed.length === 1 && name === "value");
          const a = exact ? actual : actual.toLowerCase(),
            b = exact ? expected : expected.toLowerCase();
          switch (op) {
            case "eq":
              return a === b;
            case "ne":
              return a !== b;
            case "co":
              return a.includes(b);
            case "sw":
              return a.startsWith(b);
            case "ew":
              return a.endsWith(b);
            case "gt":
              return a > b;
            case "lt":
              return a < b;
            case "ge":
              return a >= b;
            default:
              return a <= b;
          }
        });
    }
    function conjunction(): Predicate {
      const terms = [atom()];
      while (accept("and")) terms.push(atom());
      return (row) => terms.every((t) => t(row));
    }
    const alternatives = [conjunction()];
    while (accept("or")) alternatives.push(conjunction());
    return (row) => alternatives.some((t) => t(row));
  }
  const fn = expression(allowed, 0);
  if (i !== tokens.length) fail();
  return fn;
}
