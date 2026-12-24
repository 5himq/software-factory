/**
 * An agent's JSON artifact and the CEL that reads it. A `null` field counts as absent, content CEL
 * can't bind is left unbound so it fails only the expressions that read it, and such content is
 * refused when the attempt reports, naming the field. Before, one such field failed every
 * expression of the run: unrelated stages blocked as `policy_denied`, and every risk rule counted
 * as matching.
 */
import type { ArtifactSchema, WorkItem } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import {
  type AgentStageExecutor,
  artifactProblem,
  classify,
  evalCel,
  evalCondition,
  type FactoryDocument,
  memoryBlobStore,
  renderTemplate,
  scopeOf,
  scriptedExecutor,
} from "../src/index.ts";
import { setup } from "./fixture.ts";

/** `hypotheses` in examples/workflows/sre.investigate.yaml: both fields optional. */
const HYPOTHESES = {
  type: "object",
  properties: {
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    needs_code_fix: { type: "boolean" },
  },
} as const satisfies ArtifactSchema;

const work: WorkItem = {
  id: "w_1",
  title: "Checkout latency doubled",
  source: { type: "web" },
  requester: { kind: "user", id: "a" },
  domain: "software",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const smallChange = { paths: ["README.md"], linesChanged: 3, filesChanged: 1 };
const risk = {
  default: "low" as const,
  classify: [{ when: "change.lines_changed > 500", tier: "high" as const }],
};

const withHypotheses = (content: Record<string, unknown>) =>
  scopeOf({
    workItem: work,
    change: smallChange,
    artifacts: { hypotheses: { schema: HYPOTHESES, content } },
  });

describe("an artifact's content in CEL", () => {
  it("doesn't fail expressions that don't read it, whatever it holds", () => {
    for (const needs_code_fix of [true, null, "yes"]) {
      const scope = withHypotheses({ confidence: "medium", needs_code_fix });
      expect(evalCondition("change.lines_changed < 10", scope)).toEqual({ ok: true, value: true });
      expect(classify(risk, scope)).toEqual({ tier: "low", rule: "default", errors: [] });
      expect(renderTemplate("{{ work.title }}", scope)).toEqual({ ok: true, value: work.title });
    }
  });

  it("reads a null field as absent", () => {
    const scope = withHypotheses({ confidence: "medium", needs_code_fix: null });
    expect(evalCondition("has(hypotheses.needs_code_fix)", scope)).toEqual({
      ok: true,
      value: false,
    });
    expect(evalCondition("hypotheses.confidence == 'medium'", scope)).toEqual({
      ok: true,
      value: true,
    });
    // Reading the absent field itself still fails, as for a field the agent left out.
    expect(evalCondition("hypotheses.needs_code_fix", scope).ok).toBe(false);
  });

  it("still fails closed where an expression reads content it can't bind", () => {
    const scope = withHypotheses({ confidence: "medium", needs_code_fix: "yes" });
    expect(evalCondition("hypotheses.needs_code_fix", scope)).toEqual({
      ok: false,
      error: "no such attribute(s): hypotheses",
    });
    const reading = {
      default: "low" as const,
      classify: [{ when: "hypotheses.needs_code_fix", tier: "high" as const }],
    };
    expect(classify(reading, scope).tier).toBe("high");
  });

  it("leaves content it can't bind unbound, so a name in a string or a local is unaffected", () => {
    const scope = withHypotheses({ confidence: "medium", needs_code_fix: "yes" });
    expect(evalCondition("work.title != 'hypotheses'", scope)).toEqual({ ok: true, value: true });
    expect(evalCel("[1, 2].exists(hypotheses, hypotheses > 1)", scope)).toEqual({
      ok: true,
      value: true,
    });
  });

  it("keeps null where the schema leaves a field's type open", () => {
    const scope = scopeOf({
      workItem: work,
      artifacts: {
        notes: {
          schema: { type: "object", properties: { meta: { type: "object" } } },
          content: { meta: { owner: null } },
        },
      },
    });
    expect(evalCondition("notes.meta.owner == null", scope)).toEqual({ ok: true, value: true });
  });

  it("renders records with declared fields as they are, alone or in a list", () => {
    const at = {
      type: "object",
      properties: { path: { type: "string" }, line: { type: "integer" } },
    };
    const scope = scopeOf({
      workItem: work,
      artifacts: {
        notes: {
          schema: {
            type: "object",
            properties: { first: at, all: { type: "array", items: at } },
          } as ArtifactSchema,
          content: { first: { path: "a.ts", line: 3 }, all: [{ path: "b.ts", line: 9 }] },
        },
      },
    });
    expect(renderTemplate("{{ notes.first }}", scope)).toEqual({
      ok: true,
      value: { path: "a.ts", line: 3 },
    });
    expect(renderTemplate("{{ notes.all }}", scope)).toEqual({
      ok: true,
      value: [{ path: "b.ts", line: 9 }],
    });
  });

  it("keeps a `__proto__` key a plain field, without touching any prototype", () => {
    const content = JSON.parse('{"confidence":"high","__proto__":{"needs_code_fix":true}}');
    const scope = withHypotheses(content);
    const bound = scope.bindings.hypotheses as object;
    expect(Object.getPrototypeOf(bound)).toBeNull();
    expect(Object.hasOwn(bound, "__proto__")).toBe(true);
    expect(evalCondition("has(hypotheses.needs_code_fix)", scope)).toEqual({
      ok: true,
      value: false,
    });
    expect(evalCondition("hypotheses.confidence == 'high'", scope)).toEqual({
      ok: true,
      value: true,
    });
  });
});

describe("artifactProblem", () => {
  const schema = {
    type: "object",
    properties: {
      count: { type: "integer" },
      score: { type: "number" },
      tags: { type: "array", items: { type: "string" } },
      nested: { type: "object", properties: { level: { type: "integer" } } },
      meta: { type: "object" },
    },
  } as const satisfies ArtifactSchema;

  it("accepts what CEL binds: absent and null fields, extra fields, open objects", () => {
    expect(artifactProblem("a", {}, schema)).toBeUndefined();
    expect(
      artifactProblem(
        "a",
        {
          count: 3,
          score: 2,
          tags: ["x"],
          nested: { level: null },
          meta: { any: [1, null] },
          extra: "x",
        },
        schema,
      ),
    ).toBeUndefined();
  });

  it("names the field CEL couldn't bind, in CEL's own words", () => {
    expect(artifactProblem("a", { count: 2.5 }, schema)).toBe("a.count: expected int");
    expect(artifactProblem("a", { score: "high" }, schema)).toBe("a.score: expected double");
    expect(artifactProblem("a", { tags: ["x", 3] }, schema)).toBe("a.tags[1]: expected string");
    expect(artifactProblem("a", { tags: ["x", null] }, schema)).toBe("a.tags[1]: expected string");
    expect(artifactProblem("a", { nested: { level: "2" } }, schema)).toBe(
      "a.nested.level: expected int",
    );
    expect(artifactProblem("a", { nested: [] }, schema)).toBe("a.nested: expected record");
    expect(artifactProblem("a", [], schema)).toBe("a: expected record");
    expect(artifactProblem("h", { needs_code_fix: "yes" }, HYPOTHESES)).toBe(
      "h.needs_code_fix: expected bool",
    );
  });

  it("refuses what CEL's binder refuses inside a free-form field, such as too deep a nesting", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 70; i++) deep = [deep];
    expect(artifactProblem("a", { meta: { deep } }, schema)).toContain("maximum depth");
  });

  it("refuses content the CEL engine itself can't take, such as one over its request cap", () => {
    // Under 256 KiB as JSON, so the engine loads it, but over once wrapped in a CEL request.
    const meta = { blob: "" };
    meta.blob = "x".repeat(256 * 1024 - JSON.stringify({ meta }).length - 2);
    expect(JSON.stringify({ meta }).length).toBeLessThan(256 * 1024);
    expect(artifactProblem("a", { meta }, schema)).toBe(
      "a can't be read by CEL: CEL request exceeds 256 KiB",
    );
    // And it stays unbound, so expressions that don't read it still evaluate.
    const scope = scopeOf({ workItem: work, artifacts: { a: { schema, content: { meta } } } });
    expect(scope.bindings).not.toHaveProperty("a");
    expect(evalCondition("work.title != ''", scope)).toEqual({ ok: true, value: true });
  });
});

// ─── End to end: the coordinator, the workflow engine and the scheduler ──────────────────────────

const workflow: FactoryDocument = {
  file: ".factory/workflows/sre.demo.yaml",
  data: {
    apiVersion: "factory/v1beta1",
    kind: "WorkflowTemplate",
    metadata: { name: "sre.demo", version: 1 },
    spec: {
      artifacts: {
        hypotheses: { type: "sre/incident_v1", schema: HYPOTHESES },
        report: { type: "text/markdown" },
      },
      stages: [
        { id: "investigate", kind: "agent", outputs: ["hypotheses"] },
        // Reads only the work item, never `hypotheses`.
        { id: "summarize", kind: "agent", outputs: ["report"], when: "work.title != ''" },
      ],
    },
  },
};

/**
 * The scripted agent, except that `hypotheses` is what an investigation agent writes: JSON of
 * `content`, or a string written as it is.
 */
function writing(
  content: Record<string, unknown> | string,
  blobs: ReturnType<typeof memoryBlobStore>,
  mediaType = "application/json",
) {
  const inner = scriptedExecutor({ blobs });
  const executor: AgentStageExecutor = {
    async run(req, hooks) {
      const outcome = await inner.run(req, hooks);
      if (outcome.kind !== "submitted") return outcome;
      const artifacts = await Promise.all(
        outcome.artifacts.map(async (a) => {
          if (a.type !== "sre/incident_v1") return a;
          const text = typeof content === "string" ? content : JSON.stringify(content);
          const hash = await blobs.put(text, mediaType);
          return { ...a, hash, mediaType, sizeBytes: text.length };
        }),
      );
      return { ...outcome, artifacts };
    },
  };
  return executor;
}

async function runWith(content: Record<string, unknown> | string, mediaType?: string) {
  const blobs = memoryBlobStore();
  const t = await setup({
    docs: [workflow],
    blobs,
    scheduler: { executor: writing(content, blobs, mediaType) },
  });
  const runId = await t.submit({ workflow: "sre.demo" });
  await t.drain();
  const events = await t.events(runId);
  return {
    view: await t.view(runId),
    started: events.flatMap((e) => (e.type === "stage.started" ? [e.payload.stage.id] : [])),
    refusals: events.flatMap((e) =>
      e.type === "stage.completed" && e.payload.error?.code === "invalid_output"
        ? [e.payload.error.message]
        : [],
    ),
  };
}

describe("a run whose agent writes a JSON artifact", () => {
  it("goes on when a field is null: the field is absent", async () => {
    const r = await runWith({ confidence: "medium", needs_code_fix: null });
    expect(r.view.status).toBe("succeeded");
    expect(r.started).toEqual(["investigate", "summarize"]);
  });

  it("refuses content CEL can't bind at the stage that wrote it, naming the field", async () => {
    const r = await runWith({ confidence: "medium", needs_code_fix: "yes" });
    const refusal = "The agent's submission was refused: hypotheses.needs_code_fix: expected bool.";
    // Refused, retried once, refused again: the run fails at investigate, never at summarize.
    expect(r.refusals).toEqual([refusal, refusal]);
    expect(r.started).toEqual(["investigate", "investigate"]);
    expect(r.view.status).toBe("failed");
    expect(r.view.reason).toBe("stage_failed");
  });

  it("refuses JSON it couldn't load at the stage that wrote it: unparseable or too large", async () => {
    const refusal =
      "The agent's submission was refused: hypotheses isn't readable JSON of at most 256 KiB.";
    const tooLarge = JSON.stringify({ confidence: "low", notes: "x".repeat(300 * 1024) });
    for (const text of ['{"confidence": "low",', tooLarge]) {
      const r = await runWith(text);
      expect(r.refusals).toEqual([refusal, refusal]);
      expect(r.started).toEqual(["investigate", "investigate"]);
      expect(r.view.status).toBe("failed");
    }
  });

  it("doesn't read an artifact of another media type as JSON, schema or not", async () => {
    const r = await runWith("Confidence: medium. No code fix needed.", "text/plain");
    expect(r.refusals).toEqual([]);
    expect(r.view.status).toBe("succeeded");
    expect(r.started).toEqual(["investigate", "summarize"]);
  });
});
