import { describe, expect, it } from "vitest";
import { API_VERSION, documentKind, validate } from "../src/index.ts";

describe("ModelRouter schema", () => {
  it("accepts a deterministic CEL rules router with concrete targets and fallbacks", () => {
    const doc = {
      apiVersion: API_VERSION,
      kind: "ModelRouter",
      metadata: { name: "coding-tier", description: "Route by risk tier and retry count" },
      spec: {
        strategy: "rules",
        default: { model: "anthropic/claude-sonnet-4-5", harness: "claude-code" },
        fallbacks: [{ model: "openai/gpt-5.1-codex", harness: "codex" }],
        rules: [
          {
            id: "high_risk",
            description: "Escalate high-risk or retried work",
            when: "work.riskTier == 'high' || stage.retryCount > 0",
            target: { model: "anthropic/claude-opus-4-5", harness: "claude-code" },
          },
          {
            id: "docs_fast",
            when: "'docs' in work.labels",
            target: { model: "openai/gpt-4.1-mini" },
          },
        ],
      },
    };
    expect(documentKind(doc)).toBe("ModelRouter");
    expect(validate("ModelRouter", doc).ok).toBe(true);
  });

  it("accepts a bounded classifier router", () => {
    const doc = {
      apiVersion: API_VERSION,
      kind: "ModelRouter",
      metadata: { name: "complexity-classifier" },
      spec: {
        strategy: "classifier",
        default: { model: "anthropic/claude-sonnet-4-5" },
        classifier: {
          model: "openai/gpt-4.1-mini",
          prompt: "Classify task complexity as simple or complex.",
          timeout: "5s",
          max_tokens: 128,
          routes: [
            { label: "simple", target: { model: "openai/gpt-4.1-mini" } },
            { label: "complex", target: { model: "anthropic/claude-opus-4-5" } },
          ],
        },
      },
    };
    expect(validate("ModelRouter", doc).ok).toBe(true);
  });

  it("rejects wildcard models and missing strategy blocks", () => {
    const wildcard = {
      apiVersion: API_VERSION,
      kind: "ModelRouter",
      metadata: { name: "bad-wildcard" },
      spec: {
        strategy: "rules",
        default: { model: "openai/*" },
        rules: [{ id: "r1", when: "true", target: { model: "openai/gpt-5" } }],
      },
    };
    expect(validate("ModelRouter", wildcard).ok).toBe(false);

    const missingRules = {
      apiVersion: API_VERSION,
      kind: "ModelRouter",
      metadata: { name: "empty-rules" },
      spec: {
        strategy: "rules",
        default: { model: "openai/gpt-5" },
      },
    };
    expect(validate("ModelRouter", missingRules).ok).toBe(false);
  });

  it("accepts namespaced upstream model ids, and still refuses a traversing one", () => {
    const router = (model: string) => ({
      apiVersion: API_VERSION,
      kind: "ModelRouter",
      metadata: { name: "namespaced" },
      spec: {
        strategy: "rules",
        default: { model },
        rules: [{ id: "r1", when: "true", target: { model } }],
      },
    });
    // OpenRouter, Together, Fireworks and vLLM name a model with its own owner.
    for (const model of [
      "openai/Qwen/Qwen2.5-Coder-7B-Instruct",
      "openai/meta-llama/llama-3.3-70b-instruct:free",
      "openai/deepseek-ai/DeepSeek-R1",
    ]) {
      expect(validate("ModelRouter", router(model)).ok, model).toBe(true);
    }
    // Every segment must start with a letter or digit, so these are not models.
    for (const model of [
      "openai/../../etc/passwd",
      "openai/Qwen/../secrets",
      "openai/Qwen//Qwen2.5",
      "openai/Qwen/",
      "openai/Qwen 2.5/model",
    ]) {
      expect(validate("ModelRouter", router(model)).ok, model).toBe(false);
    }
  });

  it("allows optional router ref on agents and stages", () => {
    const agent = {
      name: "implement",
      description: "Implements changes with dynamic model routing",
      router: "coding-tier",
    };
    expect(validate("Agent", agent).ok).toBe(true);

    const stage = {
      id: "implement",
      kind: "agent",
      router: "coding-tier",
      outputs: ["change"],
    };
    expect(validate("Stage", stage).ok).toBe(true);
  });
});

describe("BenchmarkSuite schema", () => {
  it("accepts a multi-variant benchmark suite with AgentRail Evaluations seam", () => {
    const doc = {
      apiVersion: API_VERSION,
      kind: "BenchmarkSuite",
      metadata: { name: "issue-to-pr-core", description: "Compare models and routers" },
      spec: {
        workflow: "dev.issue-to-pr",
        repetitions: 3,
        variants: [
          {
            id: "baseline_sonnet",
            label: "Sonnet baseline",
            baseline: true,
            harness: "claude-code",
            model: "anthropic/claude-sonnet-4-5",
          },
          {
            id: "tiered_router",
            label: "Tiered router",
            harness: "claude-code",
            router: "coding-tier",
          },
        ],
        cases: [
          {
            id: "bug-auth-timeout",
            title: "Fix token refresh timeout",
            risk_tier: "medium",
            split: "test",
            expected_gates: { unit_tests: "pass", secret_scan: "pass" },
          },
        ],
        evaluators: [
          { provider: "builtin_gates", weight: 0.7 },
          { provider: "agentrail_evaluations", suite_id: "browser-e2e-v1", weight: 0.3 },
        ],
      },
    };
    expect(documentKind(doc)).toBe("BenchmarkSuite");
    expect(validate("BenchmarkSuite", doc).ok).toBe(true);
  });

  it("rejects a variant that specifies both model and router", () => {
    const invalid = {
      apiVersion: API_VERSION,
      kind: "BenchmarkSuite",
      metadata: { name: "bad-variant" },
      spec: {
        workflow: "dev.issue-to-pr",
        variants: [
          {
            id: "both",
            model: "openai/gpt-5",
            router: "coding-tier",
          },
        ],
      },
    };
    expect(validate("BenchmarkSuite", invalid).ok).toBe(false);
  });
});
