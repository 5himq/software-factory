// The connection test's MCP client against a scripted gateway: JSON and SSE answers, paging,
// the target prefix, HTTP and JSON-RPC failures, and that the token goes only in Authorization.
import { describe, expect, it } from "vitest";
import { listGatewayTools } from "../src/index.ts";

const TOKEN = "test-token-run-jwt-0123456789";
const URL_ = "http://127.0.0.1:1/mcp";

type Seen = { method: string; headers: Record<string, string>; body: unknown };

function gateway(answer: (body: Record<string, unknown>, seen: Seen[]) => Response | undefined): {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  return {
    seen,
    async fetch(_url, init) {
      const headers = Object.fromEntries(
        Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      );
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      seen.push({ method: init.method ?? "GET", headers, body });
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return answer(body, seen) ?? new Response(null, { status: 202 });
    },
  };
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
const sse = (body: unknown) =>
  new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });

describe("listGatewayTools", () => {
  it("initializes, pages tools/list, strips the target prefix and ends the session", async () => {
    const g = gateway((body) => {
      if (body.method === "initialize")
        return json(
          {
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2025-06-18", capabilities: {} },
          },
          { "mcp-session-id": "s-1" },
        );
      if (body.method === "tools/list") {
        const params = body.params as { cursor?: string };
        return params.cursor
          ? sse({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "tracker_get_issue" }] } })
          : json({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                tools: [{ name: "tracker_list_issues", description: "List" }],
                nextCursor: "page-2",
              },
            });
      }
      return undefined;
    });
    const result = await listGatewayTools({
      url: URL_,
      token: TOKEN,
      fetch: g.fetch,
      prefix: "tracker",
    });
    expect(result).toEqual({
      ok: true,
      protocolVersion: "2025-06-18",
      tools: [{ name: "list_issues", description: "List" }, { name: "get_issue" }],
    });
    expect(
      g.seen.map((s) => (s.body as { method?: string } | undefined)?.method ?? s.method),
    ).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/list", "DELETE"]);
    for (const s of g.seen) expect(s.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(g.seen.slice(1).every((s) => s.headers["mcp-session-id"] === "s-1")).toBe(true);
    expect(g.seen[2]?.headers["mcp-protocol-version"]).toBe("2025-06-18");
    // The token is only ever in the Authorization header, never in a body.
    for (const s of g.seen) expect(JSON.stringify(s.body ?? "")).not.toContain(TOKEN);
  });

  for (const [status, code] of [
    [401, "unauthorized"],
    [403, "forbidden"],
    [502, "http_error"],
  ] as const) {
    it(`maps HTTP ${status} to ${code} without echoing the body`, async () => {
      const g = gateway(() => new Response(`denied for ${TOKEN}`, { status }));
      const result = await listGatewayTools({ url: URL_, token: TOKEN, fetch: g.fetch });
      expect(result).toEqual({ ok: false, error: { code, status } });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    });
  }

  it("reports a JSON-RPC error, a malformed answer and an unreachable gateway", async () => {
    const rpc = gateway((body) =>
      body.method === "initialize"
        ? json({ jsonrpc: "2.0", id: body.id, result: {} })
        : body.method === "tools/list"
          ? json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: TOKEN } })
          : undefined,
    );
    expect(await listGatewayTools({ url: URL_, token: TOKEN, fetch: rpc.fetch })).toEqual({
      ok: false,
      error: { code: "rpc_error" },
    });
    const bad = gateway(
      () => new Response("not json", { headers: { "content-type": "application/json" } }),
    );
    expect(await listGatewayTools({ url: URL_, token: TOKEN, fetch: bad.fetch })).toEqual({
      ok: false,
      error: { code: "bad_response" },
    });
    const down = await listGatewayTools({
      url: URL_,
      token: TOKEN,
      fetch: async () => {
        throw new Error(`connect ECONNREFUSED with ${TOKEN}`);
      },
    });
    expect(down).toEqual({ ok: false, error: { code: "unreachable" } });
  });

  it("stops paging after a bounded number of pages", async () => {
    let pages = 0;
    const g = gateway((body) => {
      if (body.method === "initialize") return json({ jsonrpc: "2.0", id: body.id, result: {} });
      if (body.method === "tools/list") {
        pages++;
        return json({ jsonrpc: "2.0", id: body.id, result: { tools: [], nextCursor: "again" } });
      }
      return undefined;
    });
    const result = await listGatewayTools({ url: URL_, token: TOKEN, fetch: g.fetch });
    expect(result.ok).toBe(true);
    expect(pages).toBe(50);
  });

  it("cancels oversized response streams without buffering the full body", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(256 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const g = gateway(
      () => new Response(stream, { headers: { "content-type": "application/json" } }),
    );
    const result = await listGatewayTools({ url: URL_, token: TOKEN, fetch: g.fetch });
    expect(result).toEqual({ ok: false, error: { code: "bad_response" } });
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(6);
  });

  it("reports aborted when the signal fires mid-body and skips teardown DELETE", async () => {
    const controller = new AbortController();
    let deleteCalled = false;
    let streamCancelled = false;
    const result = await listGatewayTools({
      url: URL_,
      token: TOKEN,
      signal: controller.signal,
      async fetch(_url, init) {
        if (init.method === "DELETE") {
          deleteCalled = true;
          return new Response(null, { status: 204 });
        }
        const body = JSON.parse(String(init.body)) as { id?: number; method?: string };
        if (body.method === "initialize") {
          return json(
            { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } },
            { "mcp-session-id": "s-abort" },
          );
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        const stalled = new ReadableStream<Uint8Array>(
          {
            pull() {
              queueMicrotask(() => controller.abort());
            },
            cancel() {
              streamCancelled = true;
            },
          },
          { highWaterMark: 0 },
        );
        return new Response(stalled, { headers: { "content-type": "text/event-stream" } });
      },
    });
    expect(result).toEqual({ ok: false, error: { code: "aborted" } });
    expect(streamCancelled).toBe(true);
    expect(deleteCalled).toBe(false);
  });

  it("passes an abort signal to session teardown DELETE", async () => {
    let deleteSignal: AbortSignal | undefined;
    const controller = new AbortController();
    const result = await listGatewayTools({
      url: URL_,
      token: TOKEN,
      signal: controller.signal,
      async fetch(_url, init) {
        if (init.method === "DELETE") {
          deleteSignal = init.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
            queueMicrotask(() => controller.abort());
          });
        }
        const body = JSON.parse(String(init.body)) as { id?: number; method?: string };
        if (body.method === "initialize") {
          return json(
            { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } },
            { "mcp-session-id": "s-teardown" },
          );
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
        return json({ jsonrpc: "2.0", id: body.id, result: { tools: [] } });
      },
    });
    expect(result).toEqual({ ok: true, protocolVersion: "2025-06-18", tools: [] });
    expect(deleteSignal?.aborted).toBe(true);
  });
});
