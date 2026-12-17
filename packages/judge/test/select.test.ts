import { describe, expect, it } from "vitest";
import { authorFromChange, parseSelector, selectModel } from "../src/index.ts";
import { CATALOG, change } from "./helpers.ts";

describe("parseSelector", () => {
  it("matches '*' anywhere in the model part", () => {
    const s = parseSelector("openai/gpt-*-mini");
    expect(s?.vendor).toBe("openai");
    expect(s?.model.test("gpt-6.2-mini")).toBe(true);
    expect(s?.model.test("gpt-6.2")).toBe(false);
    expect(parseSelector("openai/*")?.model.test("anything")).toBe(true);
  });

  it("treats dots literally and rejects malformed selectors", () => {
    expect(parseSelector("openai/gpt-6.2")?.model.test("gpt-6x2")).toBe(false);
    expect(parseSelector("OpenAI/gpt")).toBeUndefined();
    expect(parseSelector("gpt-6.2")).toBeUndefined();
  });

  it("keeps the owner segment of a namespaced model id", () => {
    const s = parseSelector("openai/Qwen/Qwen2.5-Coder-7B-Instruct");
    expect(s?.vendor).toBe("openai");
    expect(s?.model.test("Qwen/Qwen2.5-Coder-7B-Instruct")).toBe(true);
    expect(s?.model.test("Qwen2.5-Coder-7B-Instruct")).toBe(false);
    expect(parseSelector("openai/Qwen/*")?.model.test("Qwen/Qwen2.5-Coder-7B-Instruct")).toBe(true);
    expect(parseSelector("openai/Qwen/*")?.model.test("meta-llama/llama-3.3-70b")).toBe(false);
  });

  it("rejects a selector whose segments are empty or traverse", () => {
    for (const bad of ["openai/../etc", "openai/Qwen//x", "openai/Qwen/", "openai/Qwen x/y"]) {
      expect(parseSelector(bad), bad).toBeUndefined();
    }
  });
});

describe("selectModel", () => {
  it("prefers catalog order when nothing excludes the first entry", () => {
    const s = selectModel(CATALOG, undefined, { vendor: "google" });
    expect(s).toEqual({ ok: true, entry: CATALOG[0] });
  });

  it("skips the author's vendor", () => {
    const s = selectModel(CATALOG, undefined, { vendor: "Anthropic" });
    expect(s.ok && s.entry.vendor).toBe("openai");
  });

  it("skips the author's exact model even when the vendor is unknown", () => {
    const s = selectModel(CATALOG, undefined, { model: "claude-opus-5-5" });
    expect(s.ok && s.entry.model).toBe("gpt-6.2");
  });

  it("is inconclusive when only the author's vendor is allowed", () => {
    const s = selectModel(CATALOG, "openai/*", { vendor: "openai" });
    expect(s).toMatchObject({ ok: false, result: "inconclusive" });
  });

  it("is an error for a bad selector or an empty catalog", () => {
    expect(selectModel(CATALOG, "nope", {})).toMatchObject({ ok: false, result: "error" });
    expect(selectModel([], undefined, {})).toMatchObject({ ok: false, result: "error" });
  });
});

describe("authorFromChange", () => {
  it("knows a few agent bots and nothing else", () => {
    expect(authorFromChange(change())).toEqual({ vendor: "anthropic" });
    expect(
      authorFromChange(change({ author: { login: "chatgpt-codex-connector[bot]", kind: "bot" } })),
    ).toEqual({ vendor: "openai" });
    expect(authorFromChange(change({ author: { login: "octocat", kind: "user" } }))).toEqual({});
  });
});
