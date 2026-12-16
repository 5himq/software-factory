/**
 * Namespaced upstream model ids: OpenRouter, Together, Fireworks and Hugging Face-backed vLLM
 * servers name a model with its own owner, so the id carries a '/' of its own
 * ("Qwen/Qwen2.5-Coder-7B-Instruct"). A selector then has more than two segments
 * ("openai/Qwen/Qwen2.5-Coder-7B-Instruct"), and everything after the first '/' is the id the
 * upstream is asked for.
 */
import { describe, expect, it } from "vitest";
import { modelMatches, type PriceTable, parsePriceTable, priceFor } from "../src/index.ts";

const QWEN = "Qwen/Qwen2.5-Coder-7B-Instruct";
const LLAMA = "meta-llama/llama-3.3-70b-instruct:free";

describe("namespaced model ids in a price table", () => {
  it("accepts keys whose model part carries further segments", () => {
    const res = parsePriceTable({
      [`openai/${QWEN}`]: { inputPerMTok: 0.2, outputPerMTok: 0.2 },
      [`openai/${LLAMA}`]: { inputPerMTok: 0, outputPerMTok: 0 },
      "openai/Qwen/*": { inputPerMTok: 0.1, outputPerMTok: 0.3 },
      "openai/deepseek-ai/DeepSeek-R1": { inputPerMTok: 0.5, outputPerMTok: 2 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Object.keys(res.value)).toHaveLength(4);
    expect(res.value[`openai/${QWEN}`]?.inputPerMTok).toBe(0.2);
  });

  it("still refuses traversal, empty segments, whitespace and control characters", () => {
    const bad = [
      "openai/../../etc/passwd",
      "openai/Qwen/../secrets",
      "openai/./Qwen",
      "openai/Qwen//Qwen2.5",
      "openai/Qwen/",
      "openai/Qwen 2.5/model",
      "openai/Qwen\u00002.5",
      "openai/Qwen\u007f2.5",
    ];
    for (const key of bad) {
      const res = parsePriceTable({ [key]: { inputPerMTok: 1, outputPerMTok: 2 } });
      expect(res.ok, key).toBe(false);
    }
  });

  it("never echoes a rejected namespaced key, which could be anything pasted in", () => {
    const secret = "test-token-0123456789abcdef";
    const res = parsePriceTable({
      [`openai/${secret}/../x`]: { inputPerMTok: 1, outputPerMTok: 2 },
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.message).not.toContain("test-token");
  });
});

describe("pricing a namespaced model", () => {
  const prices: PriceTable = {
    [`openai/${QWEN}`]: { inputPerMTok: 0.2, outputPerMTok: 0.6 },
    "openai/meta-llama/*": { inputPerMTok: 0.1, outputPerMTok: 0.4 },
    "openai/Qwen/Qwen2.5-*": { inputPerMTok: 9, outputPerMTok: 9 },
  };

  it("keeps the whole id after the first '/' when the provider qualifies it", () => {
    // The bare id the upstream is asked for, qualified with the provider it came from.
    expect(priceFor(prices, QWEN, "openai")?.inputPerMTok).toBe(0.2);
    // Already qualified, so it is used as it stands.
    expect(priceFor(prices, `openai/${QWEN}`)?.inputPerMTok).toBe(0.2);
    // A different provider must not borrow openai's entry.
    expect(priceFor(prices, QWEN, "anthropic")).toBeUndefined();
  });

  it("matches a wildcard that spans the owner segment", () => {
    expect(priceFor(prices, LLAMA, "openai")?.inputPerMTok).toBe(0.1);
    expect(priceFor(prices, "meta-llama/llama-3.1-8b-instruct", "openai")?.inputPerMTok).toBe(0.1);
  });

  it("prefers the exact namespaced id over a longer wildcard prefix", () => {
    // "openai/Qwen/Qwen2.5-*" is the longer prefix, but an exact id always wins.
    expect(priceFor(prices, QWEN, "openai")?.inputPerMTok).toBe(0.2);
    expect(priceFor(prices, "Qwen/Qwen2.5-72B-Instruct", "openai")?.inputPerMTok).toBe(9);
  });
});

describe("pricing a model whose owner shares a provider's name", () => {
  it("prices the raw upstream id under its route, not as an already-qualified selector", () => {
    // The configured selector is `openai/openai/gpt-4o`; the harness sends the raw id
    // `openai/gpt-4o`. Both must reach the same entry, or the startup check and the proxy
    // disagree about whether the model is priced at all.
    const prices: PriceTable = { "openai/openai/gpt-4o": { inputPerMTok: 5, outputPerMTok: 15 } };
    expect(priceFor(prices, "openai/gpt-4o", "openai")?.inputPerMTok).toBe(5);
    // The provider-less lookup the startup check performs on the configured selector.
    expect(priceFor(prices, "openai/openai/gpt-4o")?.inputPerMTok).toBe(5);
  });

  it("still honours a selector the provider already qualifies", () => {
    const prices: PriceTable = { "openai/gpt-4o": { inputPerMTok: 2, outputPerMTok: 8 } };
    expect(priceFor(prices, "gpt-4o", "openai")?.inputPerMTok).toBe(2);
    expect(priceFor(prices, "openai/gpt-4o", "openai")?.inputPerMTok).toBe(2);
  });

  it("never prices one vendor's model from another vendor's entry", () => {
    // `anthropic/claude-x` is Anthropic's key. A model owned by "anthropic" served on the
    // openai route must not borrow it, or the run is billed at the wrong vendor's rate.
    const prices: PriceTable = { "anthropic/claude-x": { inputPerMTok: 99, outputPerMTok: 99 } };
    expect(priceFor(prices, "anthropic/claude-x", "openai")).toBeUndefined();
    expect(priceFor(prices, "anthropic/claude-x", "anthropic")?.inputPerMTok).toBe(99);
  });

  it("keeps a provider-independent entry working for a bare model", () => {
    const prices: PriceTable = { "gpt-4o": { inputPerMTok: 1, outputPerMTok: 4 } };
    expect(priceFor(prices, "gpt-4o", "openai")?.inputPerMTok).toBe(1);
  });
});

describe("granting a namespaced model to a run", () => {
  it("matches an exact namespaced selector", () => {
    expect(modelMatches([`openai/${QWEN}`], QWEN, "openai")).toBe(true);
    expect(modelMatches([`openai/${LLAMA}`], LLAMA, "openai")).toBe(true);
  });

  it("matches a wildcard across the owner segment, and the vendor-wide wildcard", () => {
    expect(modelMatches(["openai/Qwen/*"], QWEN, "openai")).toBe(true);
    expect(modelMatches(["openai/*"], QWEN, "openai")).toBe(true);
    expect(modelMatches(["openai/*/DeepSeek-R1"], "deepseek-ai/DeepSeek-R1", "openai")).toBe(true);
  });

  it("refuses another provider's grant and a model the grant does not name", () => {
    expect(modelMatches([`openai/${QWEN}`], QWEN, "anthropic")).toBe(false);
    expect(modelMatches(["openai/Qwen/*"], LLAMA, "openai")).toBe(false);
    expect(modelMatches([`openai/${QWEN}`], "Qwen/Qwen2.5-72B-Instruct", "openai")).toBe(false);
  });

  it("refuses a requested id that is not a model: traversal, empty segments, whitespace", () => {
    for (const model of [
      "../../etc/passwd",
      "Qwen/../secrets",
      "Qwen//Qwen2.5",
      "Qwen/",
      "Qwen 2.5",
      "Qwen\u00002.5",
    ]) {
      expect(modelMatches(["openai/*"], model, "openai"), model).toBe(false);
    }
  });
});
