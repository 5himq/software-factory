import { describe, expect, it } from "vitest";
import { extractUsage, harnessEnv, SseUsageTracker, upstreamsFromEnv } from "../src/index.ts";

const enc = new TextEncoder();

describe("extractUsage", () => {
  it("reads Anthropic, OpenAI chat and OpenAI responses shapes", () => {
    expect(
      extractUsage("anthropic", {
        usage: {
          input_tokens: 10,
          output_tokens: 4,
          cache_creation_input_tokens: 3,
          cache_read_input_tokens: 2,
        },
      }),
    ).toEqual({
      inputTokens: 10,
      outputTokens: 4,
      cacheTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 3,
    });
    expect(extractUsage("openai", { usage: { prompt_tokens: 7, completion_tokens: 2 } })).toEqual({
      inputTokens: 7,
      outputTokens: 2,
      cacheTokens: 0,
    });
    // Ollama / vLLM shape: cached input is inside prompt_tokens, so it moves to cache.
    expect(
      extractUsage("openai", {
        usage: {
          prompt_tokens: 435,
          prompt_tokens_details: { cached_tokens: 434 },
          completion_tokens: 2,
          total_tokens: 437,
        },
      }),
    ).toEqual({ inputTokens: 1, outputTokens: 2, cacheTokens: 434, cacheReadTokens: 434 });
    expect(
      extractUsage("openai", {
        type: "response.completed",
        response: { usage: { input_tokens: 5, output_tokens: 6 } },
      }),
    ).toEqual({ inputTokens: 5, outputTokens: 6, cacheTokens: 0 });
    // Responses shape: cached input is inside input_tokens, so it moves to cache.
    expect(
      extractUsage("openai", {
        type: "response.completed",
        response: {
          usage: {
            input_tokens: 105,
            input_tokens_details: { cached_tokens: 100 },
            output_tokens: 6,
          },
        },
      }),
    ).toEqual({ inputTokens: 5, outputTokens: 6, cacheTokens: 100, cacheReadTokens: 100 });
    expect(
      extractUsage("anthropic", { message: { usage: { input_tokens: 9, output_tokens: 1 } } }),
    ).toEqual({
      inputTokens: 9,
      outputTokens: 1,
      cacheTokens: 0,
    });
  });

  it("returns nothing for bodies without usage, and ignores junk numbers", () => {
    expect(extractUsage("anthropic", { ok: true })).toBeUndefined();
    expect(extractUsage("anthropic", null)).toBeUndefined();
    expect(extractUsage("anthropic", { usage: { input_tokens: -5, output_tokens: "x" } })).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
    });
  });
});

describe("SseUsageTracker", () => {
  it("keeps the largest cumulative counts and survives events split across chunks", () => {
    const t = new SseUsageTracker("anthropic");
    const a = `event: message_start\ndata: ${JSON.stringify({ message: { usage: { input_tokens: 12, output_tokens: 1 } } })}\n\n`;
    const b = `event: message_delta\ndata: ${JSON.stringify({ usage: { output_tokens: 30 } })}\n\n`;
    const all = enc.encode(a + b);
    for (let i = 0; i < all.length; i += 7) t.push(all.slice(i, i + 7));
    expect(t.usage).toEqual({ inputTokens: 12, outputTokens: 30, cacheTokens: 0 });
  });

  it("takes the latest OpenAI usage snapshot instead of merging fields", () => {
    // Continuous-usage servers may only split cached tokens out in a later chunk; merging
    // per-field maxima would keep the un-subtracted input and double-count the cache.
    const t = new SseUsageTracker("openai");
    t.push(
      enc.encode(
        `data: ${JSON.stringify({ usage: { prompt_tokens: 435, completion_tokens: 1 } })}\n\n`,
      ),
    );
    t.push(
      enc.encode(
        `data: ${JSON.stringify({
          usage: {
            prompt_tokens: 435,
            prompt_tokens_details: { cached_tokens: 434 },
            completion_tokens: 2,
          },
        })}\n\n`,
      ),
    );
    expect(t.usage).toEqual({
      inputTokens: 1,
      outputTokens: 2,
      cacheTokens: 434,
      cacheReadTokens: 434,
    });
  });

  it("takes the latest usage snapshot for ollama and openai-compatible streams too", () => {
    // extractUsage subtracts cached tokens for these providers as well, so merging
    // per-field maxima would double-count the cache exactly as on OpenAI streams.
    for (const provider of ["ollama", "openai-compatible"] as const) {
      const t = new SseUsageTracker(provider);
      t.push(
        enc.encode(
          `data: ${JSON.stringify({ usage: { prompt_tokens: 435, completion_tokens: 1 } })}\n\n`,
        ),
      );
      t.push(
        enc.encode(
          `data: ${JSON.stringify({
            usage: {
              prompt_tokens: 435,
              prompt_tokens_details: { cached_tokens: 434 },
              completion_tokens: 2,
            },
          })}\n\n`,
        ),
      );
      expect(t.usage).toEqual({
        inputTokens: 1,
        outputTokens: 2,
        cacheTokens: 434,
        cacheReadTokens: 434,
      });
    }
  });

  it("ignores non-JSON data lines and [DONE]", () => {
    const t = new SseUsageTracker("openai");
    t.push(enc.encode(": keep-alive\n\ndata: [DONE]\n\ndata: not json\n\n"));
    expect(t.usage).toEqual({ inputTokens: 0, outputTokens: 0, cacheTokens: 0 });
  });
});

describe("env helpers", () => {
  it("reads upstream keys and URLs from the proxy's environment", () => {
    expect(upstreamsFromEnv({})).toEqual({});
    expect(
      upstreamsFromEnv({
        ANTHROPIC_API_KEY: "test-key-a",
        OPENAI_API_KEY: "test-key-o",
        OPENAI_UPSTREAM_URL: "http://127.0.0.1:1",
      }),
    ).toEqual({
      anthropic: { apiKey: "test-key-a", baseUrl: "https://api.anthropic.com" },
      openai: { apiKey: "test-key-o", baseUrl: "http://127.0.0.1:1" },
    });
  });

  it("gives a harness the proxy URL and the run token, nothing else", () => {
    const e = harnessEnv("http://127.0.0.1:55610", "sfrun_x");
    expect(e.anthropic).toEqual({
      ANTHROPIC_BASE_URL: "http://127.0.0.1:55610/anthropic",
      ANTHROPIC_API_KEY: "sfrun_x",
    });
    expect(e.openai).toEqual({
      OPENAI_BASE_URL: "http://127.0.0.1:55610/openai/v1",
      OPENAI_API_KEY: "sfrun_x",
    });
  });
});
