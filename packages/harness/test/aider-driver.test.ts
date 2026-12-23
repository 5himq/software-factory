import { describe, expect, it } from "vitest";
import {
  aiderProtocol,
  MODEL_PROXY_PLACEHOLDER_KEY as KEY,
  type SessionSpec,
} from "../src/index.ts";

const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({
  runId: "r1",
  stageId: "s1",
  cwd: "/workspace/repo",
  env: { PATH: "/usr/bin" },
  permissions: { mode: "sandbox-boundary", allowTools: [], denyTools: [], onDenied: "continue" },
  model: "claude-sonnet-5-5",
  modelProxy: { baseUrl: "http://proxy:1/anthropic" },
  isolation: { configDir: "/run/aider" },
  ...over,
});
const inv = (over: Partial<SessionSpec> = {}) =>
  aiderProtocol().invocation({ spec: spec(over), prompt: "do it" });
const after = (args: readonly string[], flag: string) => args[args.indexOf(flag) + 1];

describe("aider provider routing", () => {
  it.each([
    // harnessModel strips the vendor, so with a proxy the id is native and gets one prefix.
    ["openai/gpt-4.1", "http://proxy:1/openai/v1", "openai/openai/gpt-4.1"],
    ["Qwen/Qwen3-Coder", "http://proxy:1/openai/v1", "openai/Qwen/Qwen3-Coder"],
    ["gpt-x", "http://proxy:1/openai", "openai/gpt-x"],
    ["qwen2.5-coder", "http://proxy:1/ollama/v1", "openai/qwen2.5-coder"],
    ["Qwen/Qwen2.5-Coder", "http://proxy:1/openai-compatible/v1", "openai/Qwen/Qwen2.5-Coder"],
    ["claude-x", "http://proxy:1/anthropic", "anthropic/claude-x"],
    ["ns/claude-x", "http://proxy:1/anthropic", "anthropic/ns/claude-x"],
    ["openai/x", "http://proxy:1/anthropic", "anthropic/openai/x"],
  ])("model %s via %s is pinned as %s", (model, baseUrl, full) => {
    const { args } = inv({ model, modelProxy: { baseUrl } });
    expect([after(args, "--model"), after(args, "--weak-model")]).toEqual([full, full]);
    if (/\/(?:openai|ollama)/.test(baseUrl)) {
      expect(after(args, "--openai-api-base")).toBe(baseUrl);
      expect(after(args, "--api-key")).toBe(`openai=${KEY}`);
      expect(args.join("\n")).not.toContain("ANTHROPIC_API_BASE");
    } else {
      expect(after(args, "--set-env")).toBe(`ANTHROPIC_API_BASE=${baseUrl}`);
      expect(after(args, "--api-key")).toBe(`anthropic=${KEY}`);
    }
  });

  it("keeps a provider-prefixed model as is without a proxy", () => {
    const { modelProxy: _proxy, ...direct } = spec({ model: "openai/gpt-x" });
    const { args } = aiderProtocol().invocation({ spec: direct, prompt: "do it" });
    expect(after(args, "--model")).toBe("openai/gpt-x");
  });
});
