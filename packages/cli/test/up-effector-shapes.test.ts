/**
 * `factory up` hands the engine and the scheduler its effectors as shapes (M6): every delivery
 * guarantee is carried, so the merge, which requires approval, keeps its `idempotent`
 * declaration and the scheduler starts.
 */
import { checkEffectors, type Effector } from "@agentrail/workflow";
import { expect, it } from "vitest";
import { EFFECTOR_SHAPES } from "../src/up-agents.ts";

it("carries every effector's guarantee, the merge's idempotent declaration included", () => {
  expect(EFFECTOR_SHAPES.find((e) => e.name === "github.merge_pull_request")).toEqual({
    name: "github.merge_pull_request",
    requiresApproval: true,
    guarantee: "idempotent",
  });
  expect(EFFECTOR_SHAPES).toEqual(
    expect.arrayContaining([
      { name: "github.submit_review", requiresApproval: false, guarantee: "lookup" },
      { name: "github.add_labels", requiresApproval: false, guarantee: "idempotent" },
      { name: "github.remove_labels", requiresApproval: false, guarantee: "idempotent" },
      { name: "github.approve_workflow_run", requiresApproval: true, guarantee: "idempotent" },
    ]),
  );
  for (const shape of EFFECTOR_SHAPES) expect(shape.guarantee, shape.name).toBeDefined();
  const effectors: Effector[] = EFFECTOR_SHAPES.map((shape) => ({
    ...shape,
    apply: async () => ({ ok: true, result: {} }),
  }));
  expect(() => checkEffectors(effectors)).not.toThrow();
  // The same shapes without their declarations: the scheduler refuses to start.
  expect(() => checkEffectors(effectors.map(({ guarantee: _g, ...rest }) => rest))).toThrow(
    /github\.merge_pull_request requires approval, so it must declare its guarantee/,
  );
});
