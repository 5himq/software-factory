import { describe, expect, it } from "vitest";
import commonSchema from "../../../schemas/v1beta1/common.schema.json";
import workItemSchema from "../../../schemas/v1beta1/work-item.schema.json";
import {
  checkExpression,
  compile,
  evaluate,
  fromJsonSchema,
  fromValue,
  intersect,
  toDeclaration,
  toVariables,
  unify,
} from "../src/index.ts";

describe("JSON Schema to CEL", () => {
  it("maps scalar types, enums and consts", () => {
    expect(fromJsonSchema({ type: "string", pattern: "^a" })).toBe("string");
    expect(fromJsonSchema({ type: "integer" })).toBe("int");
    expect(fromJsonSchema({ type: "number" })).toBe("double");
    expect(fromJsonSchema({ type: "boolean" })).toBe("bool");
    expect(fromJsonSchema({ enum: ["low", "medium", "high"] })).toBe("string");
    expect(fromJsonSchema({ const: 3 })).toBe("int");
    expect(fromJsonSchema({ type: ["integer", "number"] })).toBe("double");
    expect(fromJsonSchema({ type: ["string", "null"] })).toBe("string");
  });

  it("maps lists and records, merging allOf", () => {
    expect(
      fromJsonSchema({
        type: "object",
        allOf: [{ properties: { id: { type: "string" } } }],
        properties: { tags: { type: "array", items: { type: "string" } } },
      }),
    ).toEqual({ id: "string", tags: ["string"] });
  });

  it("follows $ref across schema files", () => {
    const schemas = [
      {
        id: "https://x.test/common.schema.json",
        schema: { $defs: { Tier: { type: "string", enum: ["low", "high"] } } },
      },
    ];
    const shape = fromJsonSchema(
      { type: "object", properties: { tier: { $ref: "common.schema.json#/$defs/Tier" } } },
      { base: "https://x.test/work.schema.json", schemas },
    );
    expect(shape).toEqual({ tier: "string" });
  });

  it("is dyn where the schema is open", () => {
    expect(fromJsonSchema({})).toBe("dyn");
    expect(fromJsonSchema(true)).toBe("dyn");
    expect(fromJsonSchema({ type: "object" })).toEqual(["map", "dyn"]);
    expect(fromJsonSchema({ type: "object", additionalProperties: { type: "string" } })).toEqual([
      "map",
      "string",
    ]);
    expect(fromJsonSchema({ type: "object", additionalProperties: false })).toEqual({});
    expect(fromJsonSchema({ type: "array" })).toEqual(["dyn"]);
    expect(fromJsonSchema({ oneOf: [{ type: "string" }, { type: "integer" }] })).toBe("dyn");
    expect(fromJsonSchema({ oneOf: [{ type: "string" }, { type: "string", minLength: 1 }] })).toBe(
      "string",
    );
    expect(fromJsonSchema({ $ref: "#/nowhere" })).toBe("dyn");
  });

  it("follows RFC 6901 decoding and ignores malformed or prototype $ref pointers", () => {
    const schemas = [
      {
        id: "https://x.test/a.schema.json",
        schema: {
          type: "object",
          $defs: {
            ok: { type: "string" },
            nested: { leaf: { type: "boolean" } },
            "a/b": { type: "number" },
          },
          items: [{ type: "integer" }],
        },
      },
      {
        id: "https://x.test/empty-key.schema.json",
        schema: { "": { type: "string" } },
      },
    ];
    const opts = { base: "https://x.test/a.schema.json", schemas };
    expect(fromJsonSchema({ $ref: "#/$defs/%ZZ" }, opts)).toBe("dyn");
    expect(fromJsonSchema({ $ref: "#/$defs/toString" }, opts)).toBe("dyn");
    expect(fromJsonSchema({ $ref: "#/items/length" }, opts)).toBe("dyn");
    expect(fromJsonSchema({ $ref: "#/items/0" }, opts)).toBe("int");
    expect(fromJsonSchema({ $ref: "#/$defs/nested%2Fleaf" }, opts)).toBe("bool");
    expect(fromJsonSchema({ $ref: "#/$defs/a~1b" }, opts)).toBe("double");
    expect(fromJsonSchema({ $ref: "#/" }, opts)).toBe("dyn");
    expect(
      fromJsonSchema({ $ref: "#/" }, { base: "https://x.test/empty-key.schema.json", schemas }),
    ).toBe("string");
    expect(fromJsonSchema({ $ref: "#/$defs/a~2b" }, opts)).toBe("dyn");
    expect(fromJsonSchema({ $ref: "#/$defs/trailing~" }, opts)).toBe("dyn");
    expect(fromJsonSchema({ $ref: "#/items/9007199254740993" }, opts)).toBe("dyn");

    // Sparse array holes and equivalent percent-encoded recursion targets.
    const sparse: unknown[] = [];
    sparse[1] = { type: "string" };
    const encodedRec = [
      {
        id: "https://x.test/rec.schema.json",
        schema: {
          sparse,
          $defs: {
            Node: {
              type: "object",
              properties: { next: { $ref: "#/%24defs/Node" } },
            },
          },
        },
      },
    ];
    const recOpts = { base: "https://x.test/rec.schema.json", schemas: encodedRec };
    expect(fromJsonSchema({ $ref: "#/sparse/0" }, recOpts)).toBe("dyn");
    expect(fromJsonSchema({ $ref: "#/sparse/1" }, recOpts)).toBe("string");
    expect(fromJsonSchema({ $ref: "#/$defs/Node" }, recOpts)).toEqual({
      next: { next: "dyn" },
    });
  });
});

describe("values to CEL", () => {
  it("types a bigint as int and a number as double", () => {
    expect(fromValue({ retries: 3n, min_effect: 0.03, five: 5, name: "x", on: true })).toEqual({
      retries: "int",
      min_effect: "double",
      five: "double",
      name: "string",
      on: "bool",
    });
  });

  it("unifies the items of a list", () => {
    expect(
      fromValue([
        { metric: "peak_rss", max_regression: 0.1 },
        { suite: "bench/", max_regression: 2n },
      ]),
    ).toEqual([{ metric: "string", max_regression: "double", suite: "string" }]);
    expect(fromValue([])).toEqual(["dyn"]);
    expect(fromValue(["a", 1n])).toEqual(["dyn"]);
  });

  it("intersects to the fields every shape has", () => {
    const a = fromValue({ verify_commands: { test: "t", build: "b" }, cpu: 4n });
    const b = fromValue({ verify_commands: { test: "t" }, cpu: 2.5 });
    expect(intersect(a, b)).toEqual({ verify_commands: { test: "string" }, cpu: "dyn" });
    expect(unify("int", "double")).toBe("double");
  });

  it("does not collide with Object.prototype keys in fromValue, unify, or intersect", () => {
    const protoKey = "__proto__";
    const withProto = fromValue(JSON.parse('{"__proto__":"s","toString":"t","ok":1}')) as Record<
      string,
      unknown
    >;
    expect(Object.hasOwn(withProto, protoKey)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(withProto, protoKey)?.value).toBe("string");
    expect(withProto.toString).toBe("string");
    expect(withProto.ok).toBe("double");

    const protoKeys = fromValue({ toString: "a", constructor: 1n });
    expect(unify({}, protoKeys)).toEqual(
      Object.fromEntries([
        ["toString", "string"],
        ["constructor", "int"],
      ]),
    );
    expect(intersect(fromValue({ toString: "a", keep: true }), { keep: "bool" })).toEqual({
      keep: "bool",
    });
  });
});

describe("shapes to engine declarations", () => {
  it("retains open fields and reports their paths", () => {
    expect(toDeclaration({ a: "string", b: "dyn", c: ["dyn"] }, "x")).toEqual({
      declaration: { a: "string", b: "dyn", c: ["dyn"] },
      open: ["x.b", "x.c[]"],
    });
    const { variables, open } = toVariables({ plan: { touches_iam: "bool" }, event: "dyn" });
    expect(variables).toEqual({ plan: { touches_iam: "bool" }, event: "dyn" });
    expect(open).toEqual(["event"]);
  });

  it("lists the v1beta1 WorkItem fields newly accessible through dynamic declarations", () => {
    const schemas = [workItemSchema, commonSchema].map((schema) => ({ id: schema.$id, schema }));
    const { variables, open } = toVariables({
      work: fromJsonSchema(workItemSchema, { base: workItemSchema.$id, schemas }),
    });
    expect(open).toEqual(["work.source.identity", "work.params.*"]);
    const check = (expression: string) =>
      checkExpression({ expression, site: "condition", expect: "bool", variables });
    expect(
      check("work.params.flags.enabled == true && work.source.type == 'webhook'"),
    ).toMatchObject({
      ok: true,
    });
    expect(
      check("work.params.flags.enabled == true && work.source.typo == 'webhook'"),
    ).toMatchObject({
      ok: false,
      message: "undefined field 'typo'",
    });
    const bindings = { work: { params: { "team-id": "infra" } } };
    for (const env of [{ variables }, {}]) {
      const checked = compile("work.params['team-id'] == 'infra'", env);
      expect(checked.ok).toBe(true);
      if (checked.ok)
        expect(evaluate(checked.program, bindings)).toEqual({ ok: true, value: true });
    }
  });

  it("exposes artifact metadata and preserves declared fields in an explicitly open record", () => {
    const { variables, open } = toVariables({
      report: fromJsonSchema({
        type: "object",
        properties: {
          metadata: { type: "object", additionalProperties: true },
          annotations: { type: "array", items: {} },
          summary: {
            type: "object",
            properties: { count: { type: "integer" } },
            additionalProperties: true,
          },
        },
        additionalProperties: false,
      }),
    });
    expect(open).toEqual(["report.metadata.*", "report.annotations[]", "report.summary.*"]);
    const check = (expression: string) =>
      checkExpression({ expression, site: "condition", expect: "bool", variables });
    expect(
      check("report.metadata.team == 'infra' && report.summary.extra && report.annotations[0].ok"),
    ).toMatchObject({ ok: true });
    expect(
      check("report.summary.extra == true && report.summary.count.startsWith('x')"),
    ).toMatchObject({
      ok: false,
    });
  });

  it("widens deeply nested schema tails within the engine declaration depth limit", () => {
    let schema: Record<string, unknown> = { type: "integer" };
    for (let i = 0; i < 20; i++) {
      schema = { type: "object", properties: { child: schema } };
    }
    const { variables, open } = toVariables({ data: fromJsonSchema(schema) });
    expect(open).toEqual([`data${".child".repeat(16)}`]);
    expect(compile("data.child", { variables, expect: "any" }).ok).toBe(true);
  });

  it("produces declarations the checker accepts", () => {
    const { variables } = toVariables({
      params: fromValue({ min_effect: 0.03, retries: 2n }),
      plan: fromJsonSchema({
        type: "object",
        properties: { touches_iam: { type: "boolean" }, deleted: { type: "integer" } },
      }),
    });
    const check = (expression: string) =>
      checkExpression({ expression, site: "condition", expect: "bool", variables });
    expect(check("plan.touches_iam || plan.deleted > params.retries")).toMatchObject({ ok: true });
    expect(check("params.min_effect / 2.0 > 0.01")).toMatchObject({ ok: true });
    expect(check("params.min_effect / 2 > 0.01")).toMatchObject({ ok: false });
    expect(check("plan.nope")).toMatchObject({ ok: false, message: "undefined field 'nope'" });
    expect(
      checkExpression({
        expression: "plan.deleted",
        site: "template",
        expect: "string",
        variables,
      }),
    ).toMatchObject({ ok: false, message: "expected string result, got int" });
  });
});
