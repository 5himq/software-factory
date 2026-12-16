import { describe, expect, it } from "vitest";
import {
  compileFactory,
  devIssueToPrTemplate,
  type Effector,
  type FactoryDocument,
  isForgeEffect,
  latestPull,
  scriptedEffectors,
} from "../src/index.ts";
import {
  factoryYaml,
  loadAgent,
  requester,
  runnerYaml,
  type SetupOptions,
  setup,
} from "./fixture.ts";

describe("isForgeEffect", () => {
  it("keeps GitHub's names", () => {
    expect(isForgeEffect("github.open_pull_request", "open_change")).toBe(true);
    expect(isForgeEffect("github.merge_pull_request", "merge_change")).toBe(true);
    expect(isForgeEffect("github.merge_pull_request", "open_change")).toBe(false);
  });

  it("matches each forge's own wording", () => {
    expect(isForgeEffect("gitlab.open_merge_request", "open_change")).toBe(true);
    expect(isForgeEffect("gitlab.merge_merge_request", "merge_change")).toBe(true);
    expect(isForgeEffect("bitbucket.open_pull_request", "open_change")).toBe(true);
    expect(isForgeEffect("forgejo.merge_pull_request", "merge_change")).toBe(true);
    expect(isForgeEffect("gitlab.merge_pull_request", "merge_change")).toBe(false);
  });

  it("refuses unknown forges and other effects", () => {
    expect(isForgeEffect("slack.merge_pull_request", "merge_change")).toBe(false);
    expect(isForgeEffect("merge_pull_request", "merge_change")).toBe(false);
    expect(isForgeEffect("github.comment", "open_change")).toBe(false);
    expect(isForgeEffect("github.publish_check", "merge_change")).toBe(false);
    expect(isForgeEffect(undefined, "merge_change")).toBe(false);
  });
});

const GITLAB: Record<string, string> = {
  "github.open_pull_request": "gitlab.open_merge_request",
  "github.merge_pull_request": "gitlab.merge_merge_request",
};

/** The built-in workflow with GitLab's open and merge effectors, run by renamed scripted fakes. */
async function gitlabRun(
  options: Pick<SetupOptions, "observer"> & { docs?: FactoryDocument[] } = {},
) {
  const template = JSON.parse(
    JSON.stringify(devIssueToPrTemplate()).replace(
      /github\.(open|merge)_pull_request/g,
      (name) => GITLAB[name] ?? name,
    ),
  );
  template.metadata.name = "acme.issue-to-mr";
  const compiled = await compileFactory(
    [
      factoryYaml({
        intake: {
          sources: [
            {
              id: "issues",
              type: "github.issue",
              filter: { label: "factory" },
              workflow: "acme.issue-to-mr",
            },
          ],
        },
      }),
      runnerYaml,
      { file: ".factory/workflows/issue-to-mr.yaml", data: template },
      ...(options.docs ?? []),
    ],
    { loadAgent },
  );
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.error, null, 2));
  const scripted = scriptedEffectors();
  const effectors = Object.assign(
    scripted.map((fx): Effector => ({ ...fx, name: GITLAB[fx.name] ?? fx.name })),
    { calls: scripted.calls, applied: scripted.applied },
  );
  return setup({
    factory: compiled.value,
    effectors,
    ...(options.observer ? { observer: options.observer } : {}),
  });
}

describe("a run on GitLab's effectors", () => {
  it("records the merge request it opened and the merge that landed", async () => {
    const t = await gitlabRun();
    const id = await t.submit();
    await t.drain();
    expect((await t.decide(id, "approve")).ok).toBe(true);
    await t.drain();
    const view = await t.view(id);
    const effects = Object.values(view.effects).map((fx) => fx.effect);
    expect(effects).toContain("gitlab.open_merge_request");
    expect(effects).toContain("gitlab.merge_merge_request");
    expect(latestPull(view)?.number).toBe(100);
    expect(view.merged).toMatchObject({
      number: 100,
      sha: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
    expect(view.status).toBe("succeeded");
  });

  it("refuses to revert a GitLab merge through github.revert", async () => {
    const t = await gitlabRun();
    const id = await t.submit();
    await t.drain();
    await t.decide(id, "approve");
    await t.drain();
    expect((await t.view(id)).merged).toBeDefined();
    expect(
      await t.act(id, { kind: "revert", reason: "It broke the nightly build." }, requester),
    ).toMatchObject({
      ok: false,
      error: { code: "not_applicable", message: "Reverting a gitlab merge isn't supported yet." },
    });
    await t.drain();
    expect(t.effectors.calls.some((c) => c.effect === "github.revert")).toBe(false);
  });

  it("blocks instead of rolling back a GitLab merge through github.revert", async () => {
    // Post-merge CI named and mandatory, as in after-merge.test.ts, on the GitLab workflow.
    const strict: FactoryDocument = {
      file: ".factory/workflows/issue-to-mr-v2.yaml",
      data: {
        apiVersion: "factory/v1beta1",
        kind: "WorkflowTemplate",
        metadata: { name: "acme.issue-to-mr", version: 2 },
        extends: "acme.issue-to-mr@1",
        spec: {
          gates: {
            post_merge_ci: {
              kind: "builtin.required_checks",
              checks: ["ci"],
              enforcement: "hard_mandatory",
            },
          },
          stages: [{ id: "verify_live", on_fail: "rollback" }],
        },
      },
    };
    const t = await gitlabRun({ docs: [strict], observer: { live: { post_merge_ci: ["fail"] } } });
    const id = await t.submit();
    await t.drain();
    await t.decide(id, "approve");
    await t.drain();
    const view = await t.view(id);
    expect(view.merged).toBeDefined();
    expect(view).toMatchObject({ status: "blocked", reason: "gate_failed" });
    expect(t.effectors.calls.some((c) => c.effect === "github.revert")).toBe(false);
  });
});
