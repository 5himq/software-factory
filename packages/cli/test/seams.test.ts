import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultSeams } from "../src/defaults.ts";
import { run } from "../src/main.ts";
import type { CelChecker, SchemaValidator, Seams } from "../src/seams.ts";
import { stubCelChecker } from "../src/stubs/cel-checker.ts";
import { stubSchemaValidator } from "../src/stubs/schema-validator.ts";
import type { ValidationReport } from "../src/validate.ts";
import { type TempRepo, tempRepo } from "./repos.ts";

const fixtures = join(import.meta.dirname, "fixtures");

function report(name: string, seams: Seams): ValidationReport {
  const out = run(["validate", name, "--json"], { cwd: fixtures, seams });
  return JSON.parse(out.stdout) as ValidationReport;
}

describe("swapping the seams", () => {
  it("a real CEL checker replaces the stub: no 'not type-checked' warnings, its errors surface", () => {
    const cel: CelChecker = {
      name: "fake-typed",
      stub: false,
      check: ({ expression }) =>
        expression.includes("risk.tier")
          ? { ok: false, message: "undeclared reference to 'risk'", offset: 0 }
          : { ok: true, typeChecked: true, type: "bool" },
    };
    const r = report("valid-minimal", { ...defaultSeams(), cel });
    expect(r.seams.cel).toEqual({ name: "fake-typed", stub: false });
    expect(r.problems.some((p) => p.code === "cel-not-type-checked")).toBe(false);
    const errs = r.problems.filter((p) => p.code === "cel-error");
    expect(errs.map((p) => [p.file, p.line, p.column, p.message])).toEqual([
      [
        ".factory/workflows/dev.issue-to-pr.yaml",
        19,
        38,
        `CEL expression "risk.tier != 'low'": undeclared reference to 'risk' (at character 0)`,
      ],
      [
        ".factory/workflows/dev.issue-to-pr.yaml",
        26,
        45,
        `template expression "risk.tier == 'high' ? 'two' : 'one'": undeclared reference to 'risk' (at character 0)`,
      ],
    ]);
    expect(r.ok).toBe(false);
  });

  it("tells the checker which site an expression sits in", () => {
    const seen: Array<[string, string, string]> = [];
    const cel: CelChecker = {
      name: "spy",
      stub: false,
      check: ({ expression, site, expect }) => {
        seen.push([expression, site, expect]);
        return { ok: true, typeChecked: true };
      },
    };
    report("valid-minimal", { ...defaultSeams(), cel });
    expect(seen).toContainEqual(["change.lines_changed > 400", "risk-classify", "bool"]);
    expect(seen).toContainEqual(["risk.tier != 'low'", "stage-when", "bool"]);
    // A whole-value template in a reference (here a profile) must name something: a string.
    expect(seen).toContainEqual(["triage.profile", "template", "string"]);
    expect(seen).toContainEqual(["runner.verify_commands.test", "template", "any"]);
    expect(seen).toContainEqual([
      "change.paths.all(p, !p.startsWith('.factory/'))",
      "condition",
      "bool",
    ]);
  });

  it("a real schema validator replaces the stub; its JSON pointers become line and column", () => {
    const schemas: SchemaValidator = {
      name: "fake-schema",
      stub: false,
      validate: (kind, doc) => {
        const name = (doc as { metadata?: { name?: string } }).metadata?.name;
        if (kind === "WorkflowTemplate") {
          return [
            { path: "/spec/stages/1/id", message: "value is not allowed" },
            { path: "/metadata/name", message: "bad name", at: "key" },
            { path: "/spec/nowhere/deep", message: "path that doesn't exist" },
          ];
        }
        return name === undefined ? [] : [];
      },
    };
    const r = report("valid-minimal", { ...defaultSeams(), schemas });
    const schema = r.problems.filter((p) => p.code === "schema");
    expect(schema.map((p) => [p.line, p.column, p.message])).toEqual([
      [3, 13, "bad name"],
      [5, 3, "path that doesn't exist"],
      [19, 13, "value is not allowed"],
    ]);
    expect(r.seams.schemas).toEqual({ name: "fake-schema", stub: false });
  });
});

describe("the defaults", () => {
  it("are the real checkers", () => {
    const seams = defaultSeams();
    expect([seams.schemas.stub, seams.cel.stub]).toEqual([false, false]);
  });

  it("the stubs still plug in, and the output says what they skip", () => {
    const out = run(["validate", "valid-minimal"], {
      cwd: fixtures,
      seams: { schemas: stubSchemaValidator, cel: stubCelChecker },
    });
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("not type-checked yet  [cel-not-type-checked]");
    expect(out.stdout).toContain(
      "note: schema validation is a minimal structural check; CEL expressions are not type-checked yet.",
    );
  });
});

describe("one file on its own", () => {
  const invalid = join(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "schemas",
    "v1beta1",
    "fixtures",
    "invalid",
  );

  it("takes its kind from its `kind:` field", () => {
    const out = run(["validate", "workflow-stage-kind-typo.yaml"], { cwd: invalid });
    expect(out.code).toBe(1);
    expect(out.stdout).toContain("workflow-stage-kind-typo.yaml:9:30  error  must be one of");
    expect(out.stdout).toContain("in 1 file.");
  });

  it("needs --kind for a runtime record, which has no `kind:`", () => {
    const out = run(["validate", "event-type-unknown.yaml"], { cwd: invalid });
    expect(out.code).toBe(1);
    expect(out.stdout).toContain("pass --kind to say which schema applies  [unknown-kind]");
  });

  it("rejects a --kind that isn't a schema kind", () => {
    const out = run(["validate", "x.yaml", "--kind", "Banana"], { cwd: invalid });
    expect(out.code).toBe(2);
    expect(out.stderr).toContain("--kind needs one of: Factory,");
  });

  it("doesn't look for names in other files", () => {
    const out = run(["validate", "workflow-gate-no-enforcement.yaml"], { cwd: invalid });
    expect(out.stdout).not.toContain("[unknown-");
    expect(out.stdout).not.toContain("[name-filename-mismatch]");
  });

  describe("in a repository whose gates and approval policies have their own files", () => {
    // `factory init` writes its gates to .factory/gates/, and they read the runner's commands.
    const FILES = {
      ".factory/workflows/demo.review.yaml": `apiVersion: factory/v1beta1
kind: WorkflowTemplate
metadata: { name: demo.review, version: 1 }
spec:
  params: { target: all, strict: false }
  artifacts: { change: { type: git/pull_request } }
  stages:
    - { id: implement, kind: agent, outputs: [change], gates: [tests] }
    - { id: review, kind: approval, policy: two_reviewers }
`,
      ".factory/gates/tests.yaml": `apiVersion: factory/v1beta1
kind: Gate
metadata: { name: tests }
spec:
  kind: command
  enforcement: soft_mandatory
  run: "{{ runner.verify_commands.test }} --target {{ params.target }}"
`,
      ".factory/approvals/two_reviewers.yaml": `apiVersion: factory/v1beta1
kind: ApprovalPolicy
metadata: { name: two_reviewers }
spec:
  approvers: { policy: "!params.strict || approver.roles.exists(r, r == 'lead')" }
  count: 2
  binds_to: change
`,
    };
    const repos: TempRepo[] = [];
    afterEach(() => {
      for (const repo of repos.splice(0)) repo.dispose();
    });
    const problems = (path: string, files: Record<string, string> = {}) => {
      const repo = tempRepo({ ...FILES, ...files });
      repos.push(repo);
      const out = run(["validate", path, "--json"], { cwd: repo.dir });
      return (JSON.parse(out.stdout) as ValidationReport).problems.map(
        (p) => `${p.code}: ${p.message}`,
      );
    };

    it("doesn't report a workflow's gates and approval policies as unknown", () => {
      expect(problems(".factory/workflows/demo.review.yaml")).toEqual([]);
    });

    it("checks a gate's and a policy's CEL without the runner and params other files give", () => {
      expect(problems(".factory/gates/tests.yaml")).toEqual([]);
      expect(problems(".factory/approvals/two_reviewers.yaml")).toEqual([]);
    });

    it("still reports what is wrong in the file itself", () => {
      const gate = `apiVersion: factory/v1beta1
kind: Gate
metadata: { name: tests }
spec:
  kind: command
  enforcement: soft_mandatory
  run: "{{ runnr.verify_commands.test }}"
`;
      expect(problems(".factory/gates/tests.yaml", { ".factory/gates/tests.yaml": gate })).toEqual([
        expect.stringMatching(/^cel-error: .*undeclared reference to 'runnr'/),
      ]);
    });

    it("leaves the names to the whole directory, which can resolve them", () => {
      const renamed = FILES[".factory/workflows/demo.review.yaml"].replace(
        "gates: [tests]",
        "gates: [testz]",
      );
      const flow = { ".factory/workflows/demo.review.yaml": renamed };
      expect(problems(".factory/workflows/demo.review.yaml", flow)).toEqual([]);
      expect(problems(".factory", flow)).toContainEqual(
        expect.stringMatching(/^unknown-gate: unknown gate "testz"/),
      );
    });
  });
});

describe("exit codes and output", () => {
  it("warnings never fail the run", () => {
    const out = run(["validate", "valid-warnings"], { cwd: fixtures });
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("  warning  ");
    expect(out.stdout).toContain("0 errors, 2 warnings");
  });

  it("errors fail the run", () => {
    expect(run(["validate", "broken-cel"], { cwd: fixtures }).code).toBe(1);
  });

  it("a bad command line exits 2", () => {
    expect(run(["validate", "--nope"], { cwd: fixtures }).code).toBe(2);
    expect(run(["frobnicate"], { cwd: fixtures }).code).toBe(2);
    expect(run(["validate", "a", "b"], { cwd: fixtures }).code).toBe(2);
  });

  it("finds .factory upward when no directory is given", () => {
    const deep = join(fixtures, "valid-minimal", ".factory", "gates");
    expect(run(["validate"], { cwd: deep }).code).toBe(0);
  });

  it("accepts the .factory directory itself", () => {
    expect(run(["validate", join(fixtures, "valid-minimal", ".factory")], { cwd: "/" }).code).toBe(
      0,
    );
  });

  it("prints help and version", () => {
    expect(run(["--help"], { cwd: fixtures }).stdout).toContain("factory validate");
    expect(run(["--version"], { cwd: fixtures }).stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
  });
});
