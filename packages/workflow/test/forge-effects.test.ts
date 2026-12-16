import { describe, expect, it } from "vitest";
import { foreignMerge } from "../src/decide/live-effects.ts";
import {
  compileFactory,
  devIssueToPrTemplate,
  type Effector,
  type EffectScript,
  type FactoryDocument,
  isForgeEffect,
  latestPull,
  mergeEffectOf,
  type RunView,
  scriptedEffectors,
} from "../src/index.ts";
import { issueStatus } from "../src/issue-status.ts";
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
  options: Pick<SetupOptions, "observer" | "observerForge"> & {
    docs?: FactoryDocument[];
    /** Scripts by the scripted effectors' own (GitHub) names. */
    effects?: Record<string, EffectScript[]>;
  } = {},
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
  const scripted = scriptedEffectors(options.effects);
  const effectors = Object.assign(
    scripted.map((fx): Effector => ({ ...fx, name: GITLAB[fx.name] ?? fx.name })),
    { calls: scripted.calls, applied: scripted.applied },
  );
  return setup({
    factory: compiled.value,
    effectors,
    ...(options.observer ? { observer: options.observer } : {}),
    ...(options.observerForge ? { observerForge: options.observerForge } : {}),
  });
}

/** Post-merge CI named and mandatory, as in after-merge.test.ts, on the GitLab workflow. */
const strictGitLab: FactoryDocument = {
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

describe("a run on GitLab's effectors", () => {
  it("records the merge request it opened and the merge that landed", async () => {
    const t = await gitlabRun({ observerForge: "gitlab" });
    const id = await t.submit();
    await t.drain();
    expect((await t.decide(id, "approve")).ok).toBe(true);
    await t.drain();
    const view = await t.view(id);
    const effects = Object.values(view.effects).map((fx) => fx.effect);
    expect(effects).toContain("gitlab.open_merge_request");
    expect(effects).toContain("gitlab.merge_merge_request");
    expect(latestPull(view, "gitlab")?.number).toBe(100);
    // GitHub's readers (its review bridge, intake, comments, issue links) never see it.
    expect(latestPull(view)).toBeUndefined();
    expect(mergeEffectOf(view)?.effect).toBe("gitlab.merge_merge_request");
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
    const t = await gitlabRun({
      docs: [strictGitLab],
      observer: { live: { post_merge_ci: ["fail"] } },
      observerForge: "gitlab",
    });
    const id = await t.submit();
    await t.drain();
    await t.decide(id, "approve");
    await t.drain();
    const view = await t.view(id);
    expect(view.merged).toBeDefined();
    expect(view).toMatchObject({ status: "blocked", reason: "gate_failed" });
    expect(t.effectors.calls.some((c) => c.effect === "github.revert")).toBe(false);
  });
  it("doesn't check a GitLab landing through GitHub's observer: its gates error, never pass", async () => {
    const t = await gitlabRun({ docs: [strictGitLab] });
    const id = await t.submit();
    await t.drain();
    await t.decide(id, "approve");
    await t.drain();
    const view = await t.view(id);
    expect(view.merged).toBeDefined();
    expect(view).toMatchObject({ status: "blocked", reason: "gate_error" });
    const live = (await t.events(id)).filter(
      (e) => e.type === "gate.result_recorded" && e.payload.gate === "post_merge_ci",
    );
    expect(live.map((e) => e.payload)).toEqual([
      expect.objectContaining({
        result: "error",
        summary: expect.stringContaining("the change landed on gitlab"),
      }),
    ]);
    expect(t.effectors.calls.some((c) => c.effect === "github.revert")).toBe(false);
  });

  it("doesn't let GitHub's observer complete a queued GitLab merge", async () => {
    const t = await gitlabRun({ effects: { "github.merge_pull_request": ["queued"] } });
    const id = await t.submit();
    await t.drain();
    await t.decide(id, "approve");
    await t.drain();
    t.clock.now += 120_000;
    await t.drain();
    const view = await t.view(id);
    expect(view.current).toMatchObject({ kind: "effect", queued: {} });
    expect(view.merged).toBeUndefined();
  });

  it("doesn't search GitHub's history for a revert of a GitLab landing", async () => {
    const found = { sha: "f".repeat(40), by: { kind: "user" as const, id: "carol" } };
    // The default observer is GitHub's: it would report this revert if it were asked.
    const t = await gitlabRun({ observer: { reverts: [found] } });
    const id = await t.submit();
    await t.drain();
    await t.decide(id, "approve");
    await t.drain();
    t.clock.now += 14 * 86_400_000;
    await t.drain();
    const events = await t.events(id);
    expect(events.some((e) => e.type === "change.reverted")).toBe(false);
    expect(t.observer.calls.some((c) => c.kind === "revert")).toBe(false);
  });

  it("tells a GitHub issue a GitLab change is ready without its link", async () => {
    const t = await gitlabRun({ observerForge: "gitlab" });
    const id = await t.submit();
    await t.drain();
    const view = await t.view(id);
    const opened = (await t.events(id)).find(
      (e) => e.type === "effect.succeeded" && e.payload.effect === "gitlab.open_merge_request",
    );
    expect(opened).toBeDefined();
    expect(issueStatus(view, opened as never)).toBe("The change is ready for review.");
  });
});

describe("the merge a run's merged state records", () => {
  const sha = (c: string) => c.repeat(40);
  const merge = (effect: string, landed: string) => ({
    effect,
    status: "succeeded",
    result: { number: 7, status: "merged", mergeSha: landed },
  });
  const view = (effects: Record<string, unknown>, landed: string) =>
    ({ effects, merged: { sha: landed, headSha: landed, at: "" } }) as unknown as RunView;

  it("is the landing merged records, so mixed forges classify the right one", () => {
    const githubThenGitlab = view(
      {
        a: merge("github.merge_pull_request", sha("a")),
        b: merge("gitlab.merge_merge_request", sha("b")),
      },
      sha("b"),
    );
    expect(mergeEffectOf(githubThenGitlab)?.effect).toBe("gitlab.merge_merge_request");
    expect(foreignMerge(githubThenGitlab)).toBe("gitlab");
    const gitlabThenGithub = view(
      {
        a: merge("gitlab.merge_merge_request", sha("a")),
        b: merge("github.merge_pull_request", sha("b")),
      },
      sha("b"),
    );
    expect(mergeEffectOf(gitlabThenGithub)?.effect).toBe("github.merge_pull_request");
    expect(foreignMerge(gitlabThenGithub)).toBeUndefined();
  });
});
