/**
 * `factory validate` checks each CEL expression twice: against its own scope and as the engine
 * compiles it. A workflow param's type is how its default is written (`3` an `int`, `3.0` a
 * `double`) in both, and in what `factory up` and `factory simulate` run, so arithmetic on an
 * integer param that validates also compiles and runs.
 */
import { join } from "node:path";
import { compileFactory, readFactoryDir } from "@agentrail/workflow";
import { afterEach, describe, expect, it } from "vitest";
import { runAsync } from "../src/main.ts";
import type { Problem } from "../src/problems.ts";
import { agentLoader } from "../src/up-agents.ts";
import { BUN_REPO, type TempRepo, tempRepo } from "./repos.ts";

const repos: TempRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) repo.dispose();
});

const workflow = (when: string) => `apiVersion: factory/v1beta1
kind: WorkflowTemplate
metadata: { name: demo.params, version: 1 }
spec:
  params: { retries: 3, ratio: 0.5 }
  artifacts: { change: { type: git/change } }
  approvals: { review: { approvers: { static: ["user:reviewer"] }, binds_to: change } }
  stages:
    - { id: implement, kind: agent, outputs: [change] }
    - { id: review, kind: approval, policy: review, when: ${JSON.stringify(when)} }
`;

/** A repository after `factory init`, with a workflow whose review runs when `when` holds. */
async function repoWith(when: string): Promise<TempRepo> {
  const repo = tempRepo(BUN_REPO);
  repos.push(repo);
  const out = await runAsync(["init", "--no-editor"], {
    cwd: repo.dir,
    remoteUrl: () => undefined,
  });
  if (out.code !== 0) throw new Error(out.stdout + out.stderr);
  repo.write({ ".factory/workflows/demo.params.yaml": workflow(when) });
  return repo;
}

async function validate(repo: TempRepo) {
  const out = await runAsync(["validate", "--json"], { cwd: repo.dir });
  const report = JSON.parse(out.stdout) as { ok: boolean; problems: Problem[] };
  return { code: out.code, ...report };
}

const errors = (problems: Problem[]) =>
  problems.filter((p) => p.severity === "error").map((p) => `${p.code} ${p.message}`);

describe("factory validate: workflow params in CEL", () => {
  it("accepts arithmetic on an integer param, and factory up compiles it the same way", async () => {
    const repo = await repoWith("params.retries + 1 > 3 && params.ratio * 2.0 == 1.0");
    const r = await validate(repo);
    expect(errors(r.problems)).toEqual([]);
    expect(r.code).toBe(0);

    // The `factory up` path: .factory/ read from disk and compiled with the agent loader.
    const dir = join(repo.dir, ".factory");
    const docs = readFactoryDir(dir);
    if (!docs.ok) throw new Error(JSON.stringify(docs.error));
    const compiled = await compileFactory(docs.value, { loadAgent: agentLoader(dir) });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.error));
    expect(compiled.value.get("demo.params")?.paramShape).toEqual({
      retries: "int",
      ratio: "double",
    });
  });

  it("refuses mixing an integer param with a double, once, as CEL does", async () => {
    const r = await validate(await repoWith("params.retries + 1.0 > 3.0"));
    expect(r.code).toBe(1);
    expect(errors(r.problems)).toEqual([
      expect.stringMatching(/^cel-error .*'_\+_' applied to '\(int, double\)'/),
    ]);
  });

  it("runs the stage the expression selects", async () => {
    const repo = await repoWith("params.retries + 1 > 3");
    const out = await runAsync(
      ["simulate", "--workflow", "demo.params", "--title", "Fix a bug", "--json"],
      { cwd: repo.dir },
    );
    expect(out.code).toBe(0);
    const result = JSON.parse(out.stdout) as {
      status: string;
      path: { stage: string; kind: string; skipped: string | null }[];
    };
    expect(result.status).toBe("succeeded");
    expect(result.path.map((s) => [s.stage, s.skipped])).toEqual([
      ["implement", null],
      ["review", null],
    ]);
  });
});
