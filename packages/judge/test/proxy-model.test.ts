/**
 * The proxy adapter against the real @agentrail/model-proxy, which forwards to a fake vendor
 * API on 127.0.0.1:0. No real model, no real key.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createModelProxy,
  type RunGrant,
  type RunningProxy,
  RunRegistry,
  serveProxy,
} from "@agentrail/model-proxy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createJudgeEvaluator,
  createProxyJudgeModel,
  type JudgeRequest,
  OUTPUT_SCHEMA,
} from "../src/index.ts";
import { CATALOG, ctx, FAIL, PASS } from "./helpers.ts";

// Fake values only.
const UPSTREAM_KEY_ANTHROPIC = "test-key-anthropic-upstream-0001";
const UPSTREAM_KEY_OPENAI = "test-key-openai-upstream-0002";

type Seen = { url: string; headers: Record<string, string | string[] | undefined>; body: string };
type Reply = { status: number; body: unknown };

let upstream: Server;
let upstreamUrl: string;
let seen: Seen[];
let reply: (s: Seen) => Reply;
let proxy: RunningProxy;
let registry: RunRegistry;

beforeEach(async () => {
  seen = [];
  reply = () => ({ status: 500, body: { error: { type: "api_error" } } });
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const s: Seen = {
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      seen.push(s);
      const r = reply(s);
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  registry = new RunRegistry({
    prices: { "gpt-6.2": { inputUsdPerMTok: 2, outputUsdPerMTok: 8 } },
  });
  proxy = await serveProxy(
    createModelProxy({
      upstreams: {
        anthropic: { baseUrl: upstreamUrl, apiKey: UPSTREAM_KEY_ANTHROPIC },
        openai: { baseUrl: upstreamUrl, apiKey: UPSTREAM_KEY_OPENAI },
      },
      registry,
    }),
    { port: 0 },
  );
});

afterEach(async () => {
  await proxy.close();
  await new Promise<void>((resolve) => {
    upstream.closeAllConnections();
    upstream.close(() => resolve());
  });
});

function grant(over: Partial<RunGrant> = {}): RunGrant {
  return {
    runId: "judge-run-1",
    providers: ["anthropic", "openai"],
    models: ["gpt-6.2", "claude-opus-5-5"],
    budget: { maxTokens: 1_000_000 },
    expiresAt: Date.now() + 60_000,
    ...over,
  };
}

function request(vendor: string, model: string): JudgeRequest {
  return {
    model: { vendor, model },
    system: "SYSTEM-TEXT",
    user: "USER-TEXT",
    schema: OUTPUT_SCHEMA,
    schemaName: "judge_verdict",
    maxOutputTokens: 512,
  };
}

const signal = () => new AbortController().signal;

describe("createProxyJudgeModel", () => {
  it("calls OpenAI chat completions through the proxy with a strict json_schema", async () => {
    reply = () => ({
      status: 200,
      body: {
        choices: [{ message: { role: "assistant", content: JSON.stringify(PASS) } }],
        usage: { prompt_tokens: 1200, completion_tokens: 80 },
      },
    });
    const token = await registry.issue(grant());
    const model = createProxyJudgeModel({ proxyUrl: proxy.url, token });
    const res = await model.complete(request("openai", "gpt-6.2"), signal());

    expect(res).toEqual({
      ok: true,
      text: JSON.stringify(PASS),
      usage: { inputTokens: 1200, outputTokens: 80, cacheTokens: 0 },
    });
    const s = seen[0];
    expect(s?.url).toBe("/v1/chat/completions");
    expect(s?.headers.authorization).toBe(`Bearer ${UPSTREAM_KEY_OPENAI}`);
    expect(JSON.stringify(s)).not.toContain(token);
    const body = JSON.parse(s?.body ?? "{}");
    expect(body.model).toBe("gpt-6.2");
    expect(body.messages).toEqual([
      { role: "system", content: "SYSTEM-TEXT" },
      { role: "user", content: "USER-TEXT" },
    ]);
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.required).toEqual([
      "verdict",
      "findings",
      "confidence",
    ]);
    // The proxy charged the run.
    expect(registry.summary("judge-run-1")?.tokens).toBe(1280);
  });

  it("calls Anthropic messages with a forced tool and reads the tool input", async () => {
    reply = () => ({
      status: 200,
      body: {
        content: [{ type: "tool_use", id: "t1", name: "submit_judgement", input: FAIL }],
        stop_reason: "tool_use",
        usage: { input_tokens: 900, output_tokens: 60, cache_read_input_tokens: 100 },
      },
    });
    const token = await registry.issue(grant());
    const model = createProxyJudgeModel({ proxyUrl: proxy.url, token });
    const res = await model.complete(request("anthropic", "claude-opus-5-5"), signal());

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(JSON.parse(res.text)).toEqual(FAIL);
      expect(res.usage).toEqual({ inputTokens: 900, outputTokens: 60, cacheTokens: 100 });
    }
    const s = seen[0];
    expect(s?.url).toBe("/v1/messages");
    expect(s?.headers["x-api-key"]).toBe(UPSTREAM_KEY_ANTHROPIC);
    expect(s?.headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(s?.body ?? "{}");
    expect(body.system).toBe("SYSTEM-TEXT");
    expect(body.tool_choice).toEqual({ type: "tool", name: "submit_judgement" });
    expect(body.tools[0].input_schema).toEqual(OUTPUT_SCHEMA);
  });

  it("returns text blocks when Anthropic answers without the tool, so validation rejects them", async () => {
    reply = () => ({ status: 200, body: { content: [{ type: "text", text: "LGTM" }], usage: {} } });
    const token = await registry.issue(grant());
    const res = await createProxyJudgeModel({ proxyUrl: proxy.url, token }).complete(
      request("anthropic", "claude-opus-5-5"),
      signal(),
    );
    expect(res).toMatchObject({ ok: true, text: "LGTM" });
  });

  it("reports a model outside the run's allow-list as an error, without the token", async () => {
    const token = await registry.issue(grant({ models: ["claude-opus-5-5"] }));
    const res = await createProxyJudgeModel({ proxyUrl: proxy.url, token }).complete(
      request("openai", "gpt-6.2"),
      signal(),
    );
    expect(res).toEqual({ ok: false, error: "model proxy answered 403 (permission_error)" });
    expect(seen).toHaveLength(0);
  });

  it("reports an exhausted budget as an error", async () => {
    const token = await registry.issue(grant({ budget: { maxTokens: 10 } }));
    const res = await createProxyJudgeModel({ proxyUrl: proxy.url, token }).complete(
      request("openai", "gpt-6.2"),
      signal(),
    );
    expect(res).toEqual({ ok: false, error: "model proxy answered 402 (budget_exceeded)" });
  });

  it("refuses vendors the proxy can't route, and survives an unreachable proxy", async () => {
    const model = createProxyJudgeModel({ proxyUrl: proxy.url, token: "test-token-x" });
    expect(await model.complete(request("google", "gemini-x"), signal())).toMatchObject({
      ok: false,
    });
    const dead = createProxyJudgeModel({ proxyUrl: "http://127.0.0.1:1", token: "test-token-x" });
    const res = await dead.complete(request("openai", "gpt-6.2"), signal());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).not.toContain("test-token-x");
  });

  it("drives the evaluator end to end", async () => {
    reply = () => ({
      status: 200,
      body: {
        choices: [{ message: { content: JSON.stringify(FAIL) } }],
        usage: { prompt_tokens: 1000, completion_tokens: 100 },
      },
    });
    const token = await registry.issue(grant());
    const evaluator = createJudgeEvaluator({
      model: createProxyJudgeModel({ proxyUrl: proxy.url, token }),
      catalog: CATALOG,
    });
    const out = await evaluator.evaluate(ctx());
    expect(out.result).toBe("fail");
    expect(out.judge?.model).toBe("openai/gpt-6.2");
    expect(out.costUsd).toBeCloseTo((1000 * 2 + 100 * 8) / 1e6, 10);
    expect(registry.summary("judge-run-1")?.usd).toBeCloseTo(out.costUsd ?? 0, 10);
  });

  it("cancels a stalled mid-body read and reports aborted instead of non-JSON", async () => {
    const controller = new AbortController();
    const model = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      fetch: (async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull() {
                controller.abort();
                return new Promise(() => {});
              },
            },
            { highWaterMark: 0 },
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch,
    });

    const res = await model.complete(request("openai", "gpt-6.2"), controller.signal);
    expect(res).toEqual({ ok: false, error: "model proxy unreachable (aborted)" });
  });

  it("surfaces a mid-body stream error on 200 OK instead of misreporting non-JSON", async () => {
    const model = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      fetch: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.error(new Error("connection reset"));
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch,
    });

    const res = await model.complete(request("openai", "gpt-6.2"), signal());
    expect(res).toEqual({ ok: false, error: "model proxy unreachable (Error)" });
  });

  it("preserves HTTP error status when an error response stream fails mid-body", async () => {
    const model = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      fetch: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.error(new Error("connection reset"));
            },
          }),
          { status: 403 },
        )) as unknown as typeof fetch,
    });

    const res = await model.complete(request("openai", "gpt-6.2"), signal());
    expect(res).toEqual({ ok: false, error: "model proxy answered 403 (unknown)" });
  });

  it("rejects oversized proxy responses by content-length or streamed bytes", async () => {
    let cancelled = false;
    const declaredBig = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      maxResponseBytes: 64,
      fetch: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200, headers: { "content-length": "1024" } },
        )) as unknown as typeof fetch,
    });
    expect(await declaredBig.complete(request("openai", "gpt-6.2"), signal())).toEqual({
      ok: false,
      error: "model proxy response exceeded 64 bytes",
    });
    await Promise.resolve();
    expect(cancelled).toBe(true);

    let streamedCancelled = false;
    const streamedBig = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      maxResponseBytes: 32,
      fetch: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.enqueue(new Uint8Array(20).fill(123));
              stream.enqueue(new Uint8Array(20).fill(123));
            },
            cancel() {
              streamedCancelled = true;
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    expect(await streamedBig.complete(request("openai", "gpt-6.2"), signal())).toEqual({
      ok: false,
      error: "model proxy response exceeded 32 bytes",
    });
    await Promise.resolve();
    expect(streamedCancelled).toBe(true);
  });

  it("returns size errors promptly for cloned responses without waiting for the sibling clone", async () => {
    const keepSiblings: Array<{ cancel(): Promise<unknown> }> = [];
    const declaredCloned = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      maxResponseBytes: 64,
      fetch: (async () => {
        const res = new Response(
          new ReadableStream<Uint8Array>({
            pull() {
              return new Promise(() => {});
            },
          }),
          { status: 200, headers: { "content-length": "1024" } },
        );
        const sibling = res.clone().body;
        if (sibling) keepSiblings.push(sibling);
        return res;
      }) as unknown as typeof fetch,
    });
    expect(await declaredCloned.complete(request("openai", "gpt-6.2"), signal())).toEqual({
      ok: false,
      error: "model proxy response exceeded 64 bytes",
    });

    const streamedCloned = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      maxResponseBytes: 32,
      fetch: (async () => {
        const res = new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              stream.enqueue(new Uint8Array(40).fill(123));
            },
          }),
          { status: 200 },
        );
        const sibling = res.clone().body;
        if (sibling) keepSiblings.push(sibling);
        return res;
      }) as unknown as typeof fetch,
    });
    expect(await streamedCloned.complete(request("openai", "gpt-6.2"), signal())).toEqual({
      ok: false,
      error: "model proxy response exceeded 32 bytes",
    });

    await Promise.allSettled(keepSiblings.map((body) => body.cancel()));
  });

  it("reassembles many tiny chunks cleanly within a single bounded buffer", async () => {
    const payload = new TextEncoder().encode(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(PASS) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    );
    const model = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      maxResponseBytes: payload.byteLength,
      fetch: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              for (let i = 0; i < payload.byteLength; i++) {
                stream.enqueue(payload.subarray(i, i + 1));
              }
              stream.close();
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch,
    });

    expect(await model.complete(request("openai", "gpt-6.2"), signal())).toEqual({
      ok: true,
      text: JSON.stringify(PASS),
      usage: { inputTokens: 10, outputTokens: 5, cacheTokens: 0 },
    });
  });

  it("still reports invalid JSON on a 200 OK non-JSON response", async () => {
    const model = createProxyJudgeModel({
      proxyUrl: proxy.url,
      token: "test-token-x",
      fetch: (async () => new Response("not-json", { status: 200 })) as unknown as typeof fetch,
    });

    expect(await model.complete(request("openai", "gpt-6.2"), signal())).toEqual({
      ok: false,
      error: "model proxy answered with a body that is not JSON",
    });
  });
});
