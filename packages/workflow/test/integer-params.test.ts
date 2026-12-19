/**
 * A workflow's params take the CEL type their defaults are written as (`3` an `int`, `3.0` a
 * `double`), in `compileFactory` and at run time as in `factory validate`. JSON can't tell the two
 * apart, so the readers keep a typed twin of each document (`typedYaml`) and the compiled
 * configuration keeps the declared shape (`RunConfig.paramShape`).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import {
  type CompiledWorkflow,
  compileFactory,
  evalCondition,
  type FactoryDocument,
  inexactInteger,
  integersAsBigint,
  parseTypedYaml,
  readFactoryDir,
  scopeOf,
  simulate,
  typedYaml,
} from "../src/index.ts";
import { factoryYaml, loadAgent, runnerYaml, setup } from "./fixture.ts";

const WORKFLOW = `apiVersion: factory/v1beta1
kind: WorkflowTemplate
metadata: { name: demo.params, version: 1 }
spec:
  params:
    retries: 3
    ratio: 0.5
    limits: { max: 10, share: 1.0 }
  artifacts: { change: { type: git/change } }
  approvals: { review: { approvers: { static: ["user:reviewer"] }, binds_to: change } }
  stages:
    - { id: implement, kind: agent, outputs: [change] }
    - id: review
      kind: approval
      policy: review
      when: "params.retries + 1 > 3 && params.limits.max * 2 == 20"
`;

const typedDoc = (text: string, file = ".factory/workflows/demo.yaml"): FactoryDocument => ({
  file,
  ...parseTypedYaml(text),
});

async function compiled(docs: FactoryDocument[], name = "demo.params"): Promise<CompiledWorkflow> {
  const result = await compileFactory([factoryYaml(), runnerYaml, ...docs], { loadAgent });
  if (!result.ok) throw new Error(JSON.stringify(result.error, null, 2));
  const workflow = result.value.get(name);
  if (!workflow) throw new Error(`no workflow ${name}`);
  return workflow;
}

const work = {
  id: "w_1",
  title: "t",
  source: { type: "github.issue" },
  requester: { kind: "user" as const, id: "a" },
  domain: "software",
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("typed YAML", () => {
  it("keeps how each number is written: an integer is a bigint, a decimal a number", () => {
    const { data, typed } = parseTypedYaml(
      "a: 3\nb: 3.0\nc: 1e3\nd: [1, 2.5]\ne: { f: -4 }\nhuge: 9007199254740993\nanchor: &x 7\nalias: *x\n",
    );
    expect(data).toEqual({
      a: 3,
      b: 3,
      c: 1000,
      d: [1, 2.5],
      e: { f: -4 },
      huge: 9007199254740992,
      anchor: 7,
      alias: 7,
    });
    expect(typed).toEqual({
      a: 3n,
      b: 3,
      c: 1000,
      d: [1n, 2.5],
      e: { f: -4n },
      // Beyond ±2^53 CEL can't bind an integer exactly, so it stays a number.
      huge: 9007199254740992,
      anchor: 7n,
      alias: 7n,
    });
  });

  it("types hex and octal integers as integers, whatever their digits", () => {
    const { typed } = parseTypedYaml(
      "e: 0x1e\nf: 0x1F\no: 0o17\ntagged: !!int 3\nexp: 1e3\ninf: .inf\n",
    );
    expect(typed).toEqual({
      e: 30n,
      f: 31n,
      o: 15n,
      tagged: 3n,
      exp: 1000,
      inf: Number.POSITIVE_INFINITY,
    });
  });

  it("resolves aliases as yaml does: a self-reference stays a reference, a bomb is refused", () => {
    const started = Date.now();
    const { data, typed } = parseTypedYaml("a: &a [*a, *a]\nb: &b { n: 1, self: *b }\n");
    const t = typed as { a: unknown[]; b: { n: unknown; self: unknown } };
    expect(t.a[0]).toBe(t.a);
    expect(t.a[1]).toBe(t.a);
    expect(t.b.self).toBe(t.b);
    expect(t.b.n).toBe(1n);
    expect((data as { a: unknown[] }).a[0]).toBe((data as { a: unknown[] }).a);

    // Each level doubles the last: 2^40 nodes if every alias were expanded.
    let bomb = "l0: &l0 [1, 2]\n";
    for (let i = 1; i <= 40; i++) bomb += `l${i}: &l${i} [*l${i - 1}, *l${i - 1}]\n`;
    const doc = parseDocument(bomb);
    expect(() => typedYaml(doc)).toThrow("Excessive alias count");
    expect(() => parseTypedYaml(bomb)).toThrow("Excessive alias count");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("throws the first error, as `parse` from yaml does", () => {
    expect(() => parseTypedYaml("a: [")).toThrow();
  });

  it("types a JSON value's whole numbers as integers, as its YAML would be", () => {
    expect(integersAsBigint({ a: 3, b: 0.5, c: [1, { d: 2 }], e: "x", f: null, g: true })).toEqual({
      a: 3n,
      b: 0.5,
      c: [1n, { d: 2n }],
      e: "x",
      f: null,
      g: true,
    });
  });
});

describe("compileFactory types params as they are written", () => {
  it("compiles arithmetic on an integer param and keeps the declared shape", async () => {
    const workflow = await compiled([typedDoc(WORKFLOW)]);
    expect(workflow.paramShape).toEqual({
      retries: "int",
      ratio: "double",
      limits: { max: "int", share: "double" },
    });
  });

  it("refuses mixing an integer param with a double, as CEL does", async () => {
    const result = await compileFactory(
      [
        factoryYaml(),
        runnerYaml,
        typedDoc(WORKFLOW.replace("params.retries + 1 > 3", "params.retries + 1.0 > 3.0")),
      ],
      { loadAgent },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.map(({ path, code }) => [path, code])).toEqual([
      ["/spec/stages/1/when", "cel"],
    ]);
    expect(result.error[0]?.message).toContain("'_+_' applied to '(int, double)'");
  });

  it("types every number a double when the reader gives no typed twin", async () => {
    const { data } = parseTypedYaml(WORKFLOW);
    const result = await compileFactory(
      [factoryYaml(), runnerYaml, { file: ".factory/workflows/demo.yaml", data }],
      { loadAgent },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error[0]?.message).toContain("'_+_' applied to '(double, int)'");
  });

  it("stores no shape when the values alone type the params, so the digest doesn't change", async () => {
    const text = WORKFLOW.replace("retries: 3", "retries: 3.0")
      .replace("max: 10,", "max: 10.0,")
      .replace("params.retries + 1 > 3 && params.limits.max * 2 == 20", "params.retries > 2.0");
    const typed = await compiled([typedDoc(text)]);
    const plain = await compiled([
      { file: ".factory/workflows/demo.yaml", data: parseTypedYaml(text).data },
    ]);
    expect(typed.paramShape).toBeUndefined();
    expect(typed.configDigest).toBe(plain.configDigest);
  });

  it("keeps an integer param's type through extends, from the base and from the overlay", async () => {
    const overlay = `apiVersion: factory/v1beta1
kind: WorkflowTemplate
metadata: { name: demo.more, version: 1 }
extends: demo.params@1
spec:
  params: { ratio: 0.25, attempts: 2 }
  risk:
    default: low
    classify:
      - { when: "params.attempts * params.retries > 5", tier: medium }
`;
    const workflow = await compiled(
      [typedDoc(WORKFLOW), typedDoc(overlay, ".factory/workflows/more.yaml")],
      "demo.more",
    );
    expect(workflow.paramShape).toEqual({
      retries: "int",
      ratio: "double",
      limits: { max: "int", share: "double" },
      attempts: "int",
    });
  });

  it("reads the typed twin from .factory/, as factory up does", async () => {
    const root = mkdtempSync(join(tmpdir(), "sf-int-params-"));
    try {
      mkdirSync(join(root, "workflows"));
      writeFileSync(join(root, "workflows", "demo.yaml"), WORKFLOW);
      const read = readFactoryDir(root);
      if (!read.ok) throw new Error(JSON.stringify(read.error));
      expect(read.value[0]?.typed).toMatchObject({ spec: { params: { retries: 3n } } });
      expect((await compiled(read.value)).paramShape).toMatchObject({ retries: "int" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a run types its params as the workflow declares them", () => {
  it("evaluates arithmetic on an integer param, with the defaults and with the run's own", async () => {
    const workflow = await compiled([typedDoc(WORKFLOW)]);
    const reviewed = async (params?: Record<string, unknown>) => {
      const result = await simulate(workflow, {
        title: "Fix the parser",
        ...(params === undefined ? {} : { params }),
      });
      expect(result.status).toBe("succeeded");
      return result.path.find((s) => s.stage.id === "review")?.skipped === undefined;
    };
    expect(await reviewed()).toBe(true);
    expect(await reviewed({ retries: 5 })).toBe(true);
    expect(await reviewed({ retries: 2 })).toBe(false);
  });

  it("types a whole number declared int an int, and anything else from its value", () => {
    const paramShape = { retries: "int", limits: { max: "int" } } as const;
    const scope = (params: Record<string, unknown>) =>
      scopeOf({ workItem: work, params, paramShape });
    expect(evalCondition("params.retries + 1 == 4", scope({ retries: 3 }))).toEqual({
      ok: true,
      value: true,
    });
    expect(
      evalCondition("params.limits.max * 2 == 20", scope({ limits: { max: 10, extra: 1.5 } })),
    ).toEqual({ ok: true, value: true });
    // A configuration compiled before the shape existed types params from their values.
    expect(
      evalCondition(
        "params.retries + 1.0 == 4.0",
        scopeOf({ workItem: work, params: { retries: 3 } }),
      ),
    ).toEqual({ ok: true, value: true });
  });

  it("finds a fraction where the shape declares an int", () => {
    const shape = {
      retries: "int",
      limits: { max: "int" },
      steps: ["int"],
      ratio: "double",
    } as const;
    expect(
      inexactInteger({ retries: 3, limits: { max: 10 }, steps: [1, 2], ratio: 0.5 }, shape),
    ).toBe(undefined);
    expect(inexactInteger({ retries: 2.5 }, shape)).toBe("retries");
    expect(inexactInteger({ limits: { max: 7.5 } }, shape)).toBe("limits.max");
    expect(inexactInteger({ steps: [1, 2.5] }, shape)).toBe("steps[1]");
    expect(inexactInteger({ retries: 2 ** 53 }, shape)).toBe("retries");
    expect(inexactInteger({ retries: 2.5 }, undefined)).toBe(undefined);
  });

  it("applies a list's item shape only to a list, and a record's fields only to an object", () => {
    // An override of another structure than the default's is typed from its values.
    const shape = { limits: { steps: ["int"], named: { "0": "int" } } } as const;
    expect(inexactInteger({ limits: { steps: { value: 2.5 } } }, shape)).toBe(undefined);
    expect(inexactInteger({ limits: { named: [2.5] } }, shape)).toBe(undefined);
    expect(inexactInteger({ limits: { steps: [2.5] } }, shape)).toBe("limits.steps[0]");
    expect(inexactInteger({ limits: { named: { "0": 2.5 } } }, shape)).toBe("limits.named.0");

    const scope = (params: Record<string, unknown>) =>
      scopeOf({ workItem: work, params, paramShape: shape });
    // `{ value: 2 }` isn't the list the default declares: its 2 is a double, as its value says.
    expect(
      evalCondition(
        "params.limits.steps.value + 1.0 == 3.0",
        scope({ limits: { steps: { value: 2 } } }),
      ),
    ).toEqual({ ok: true, value: true });
    expect(
      evalCondition("params.limits.named[0] + 1.0 == 3.0", scope({ limits: { named: [2] } })),
    ).toEqual({ ok: true, value: true });
    expect(
      evalCondition("params.limits.steps[0] + 1 == 3", scope({ limits: { steps: [2] } })),
    ).toEqual({ ok: true, value: true });
  });

  it("refuses a run whose integer param is given a fraction", async () => {
    const t = await setup({ docs: [typedDoc(WORKFLOW)] });
    const submit = (params: Record<string, unknown>) =>
      t.coordinator.submitWorkItem(t.request({ workflow: "demo.params", params }));
    expect(await submit({ retries: 2.5 })).toEqual({
      ok: false,
      error: {
        code: "invalid_params",
        message: "parameter retries must be a whole number, as its default is written",
      },
    });
    expect(await submit({ limits: { max: 7.5, share: 1 } })).toMatchObject({
      ok: false,
      error: { message: "parameter limits.max must be a whole number, as its default is written" },
    });
    // A double param takes a whole number, and an int param a whole one.
    expect((await submit({ retries: 4, ratio: 2 })).ok).toBe(true);
  });
});
