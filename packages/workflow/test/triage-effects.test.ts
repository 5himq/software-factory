/**
 * An agent's triage through the engine: its typed labels and review comments reach the GitHub
 * effectors as they are, and the approval of a fork's CI run binds the agent's artifact, since the
 * run has no git change of its own.
 */
import type { ArtifactSchema } from "@agentrail/contracts";
import { expect, it } from "vitest";
import {
  type AgentStageExecutor,
  type FactoryDocument,
  memoryBlobStore,
  scriptedExecutor,
  simulate,
} from "../src/index.ts";
import { compileWith, setup } from "./fixture.ts";

const headSha = "a".repeat(40);
const TRIAGE = {
  type: "object",
  properties: {
    pull: { type: "integer" },
    run_id: { type: "integer" },
    head_sha: { type: "string" },
    labels: { type: "array", items: { type: "string" } },
    comments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          path: { type: "string" },
          line: { type: "integer" },
          start_line: { type: "integer" },
          side: { type: "string" },
          body: { type: "string" },
        },
      },
    },
  },
} as const satisfies ArtifactSchema;
const content = {
  pull: 8,
  run_id: 77,
  head_sha: headSha,
  labels: ["needs review"],
  comments: [{ path: "src/a.ts", line: 9, start_line: null, side: "RIGHT", body: "Simplify." }],
};

const workflow: FactoryDocument = {
  file: ".factory/workflows/pr.triage.yaml",
  data: {
    apiVersion: "factory/v1beta1",
    kind: "WorkflowTemplate",
    metadata: { name: "pr.triage", version: 1 },
    spec: {
      artifacts: { triage: { type: "acme/triage_v1", schema: TRIAGE } },
      stages: [
        { id: "look", kind: "agent", outputs: ["triage"] },
        {
          id: "label",
          kind: "effect",
          effector: "github.add_labels",
          input: "triage",
          with: { number: "{{ triage.pull }}", labels: "{{ triage.labels }}" },
        },
        {
          id: "review",
          kind: "effect",
          effector: "github.submit_review",
          input: "triage",
          with: {
            number: "{{ triage.pull }}",
            event: "COMMENT",
            body: "One remark.",
            comments: "{{ triage.comments }}",
          },
        },
        { id: "allow_ci", kind: "approval", policy: "ci" },
        {
          id: "run_ci",
          kind: "effect",
          effector: "github.approve_workflow_run",
          input: "triage",
          with: { run_id: "{{ triage.run_id }}", head_sha: "{{ triage.head_sha }}" },
        },
      ],
      approvals: {
        ci: {
          approvers: { resolver: "team", with: { team: "maintainers" } },
          count: 1,
          binds_to: "triage",
          channels: ["web"],
        },
      },
    },
  },
};

it("hands the agent's labels, comments and run to the effectors", async () => {
  const blobs = memoryBlobStore();
  const inner = scriptedExecutor({ blobs });
  const executor: AgentStageExecutor = {
    async run(req, hooks) {
      const outcome = await inner.run(req, hooks);
      if (outcome.kind !== "submitted") return outcome;
      const text = JSON.stringify(content);
      const mediaType = "application/json";
      const hash = await blobs.put(text, mediaType);
      return {
        ...outcome,
        artifacts: outcome.artifacts.map((a) => ({
          ...a,
          hash,
          mediaType,
          sizeBytes: text.length,
        })),
      };
    },
  };
  const t = await setup({ docs: [workflow], blobs, scheduler: { executor } });
  const calls = () => t.effectors.calls.filter((c) => c.stage.id !== "issue-status");
  const id = await t.submit({ workflow: "pr.triage" });
  await t.drain();
  expect((await t.view(id)).status).toBe("awaiting_approval");
  expect(calls().map((c) => [c.effect, c.params])).toEqual([
    ["github.add_labels", { number: 8, labels: ["needs review"] }],
    [
      "github.submit_review",
      {
        number: 8,
        event: "COMMENT",
        body: "One remark.",
        comments: [{ path: "src/a.ts", line: 9, side: "RIGHT", body: "Simplify." }],
      },
    ],
  ]);

  expect((await t.decide(id, "approve")).ok).toBe(true);
  await t.drain();
  expect((await t.view(id)).status).toBe("succeeded");
  const approved = calls().at(-1);
  expect(approved).toMatchObject({
    effect: "github.approve_workflow_run",
    params: { run_id: 77, head_sha: headSha },
    approval: { bindsTo: [{ name: "triage", hash: approved?.artifactHash }] },
  });
  expect(approved?.artifactHash).toBeDefined();
  // No git change: the effector takes the repository from the work item, never from the fork.
  expect(approved?.change).toBeUndefined();
});

it("simulates a workflow that uses them", async () => {
  // The scripted agent writes no JSON, so no parameter reads it here.
  const doc = structuredClone(workflow);
  const { spec } = doc.data as { spec: { stages: { with?: unknown }[] } };
  for (const stage of spec.stages) delete stage.with;
  const compiled = (await compileWith([doc])).get("pr.triage");
  if (!compiled) throw new Error("no workflow");
  const result = await simulate(compiled, {
    title: "Triage the pull request",
    repo: "acme/app",
  });
  expect(result.status).toBe("succeeded");
});
