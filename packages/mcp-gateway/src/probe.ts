/**
 * The connection test's MCP client: `initialize`, `notifications/initialized` and `tools/list`
 * (paged) over the Streamable HTTP transport, against the gateway's `/mcp` route with a run token.
 *
 * The token is only ever sent in the Authorization header. No result or error carries it, the
 * response bodies, or any header: errors are a code and, for HTTP failures, the status.
 *
 * The gateway prefixes each tool with its target (`prefixMode: always`); `prefix` strips
 * `<server>_` so names match the profile's allowlist.
 */

export type GatewayTool = { name: string; description?: string };

export type GatewayProbeCode =
  | "unauthorized"
  | "forbidden"
  | "http_error"
  | "bad_response"
  | "rpc_error"
  | "unreachable"
  | "aborted";

export type GatewayProbeResult =
  | { ok: true; tools: GatewayTool[]; protocolVersion?: string }
  | { ok: false; error: { code: GatewayProbeCode; status?: number } };

export type GatewayProbeInput = {
  /** The gateway's MCP URL, e.g. `http://127.0.0.1:<port>/mcp`. */
  url: string;
  token: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  signal?: AbortSignal;
  /** Strip this target prefix (`<prefix>_`) from tool names. */
  prefix?: string;
};

export const PROBE_PROTOCOL_VERSION = "2025-06-18";
/** A bound on `tools/list` pages, so a server that always returns a cursor can't loop forever. */
const MAX_PAGES = 50;
/** A bound on one response body (1 MiB). */
const MAX_BODY = 1024 * 1024;
/** Best-effort bound for session teardown so a hung gateway cannot block probe exit. */
const TEARDOWN_TIMEOUT_MS = 5_000;

class ProbeError extends Error {
  readonly code: GatewayProbeCode;
  readonly status: number | undefined;
  constructor(code: GatewayProbeCode, status?: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

async function boundedText(res: Response, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProbeError("aborted");
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let finished = false;
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw new ProbeError("aborted");
      if (done) {
        finished = true;
        break;
      }
      total += value.byteLength;
      if (total > MAX_BODY) throw new ProbeError("bad_response");
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    throw new ProbeError(signal?.aborted ? "aborted" : "bad_response");
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!finished) await reader.cancel().catch(() => undefined);
    else reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** The JSON-RPC message with `id` from a JSON or `text/event-stream` body. */
function messageFor(text: string, contentType: string, id: number): Record<string, unknown> {
  const candidates: unknown[] = [];
  if (/^text\/event-stream/i.test(contentType)) {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!data) continue;
      try {
        candidates.push(JSON.parse(data));
      } catch {
        // Skip a non-JSON event.
      }
    }
  } else {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) candidates.push(...parsed);
      else candidates.push(parsed);
    } catch {
      throw new ProbeError("bad_response");
    }
  }
  const found = candidates.find((m) => isRecord(m) && m.id === id);
  if (!isRecord(found) || found.jsonrpc !== "2.0") throw new ProbeError("bad_response");
  if ("error" in found) throw new ProbeError("rpc_error");
  if (!isRecord(found.result)) throw new ProbeError("bad_response");
  return found.result;
}

function statusError(status: number): ProbeError {
  if (status === 401) return new ProbeError("unauthorized", status);
  if (status === 403) return new ProbeError("forbidden", status);
  return new ProbeError("http_error", status);
}

/** Lists the tools a run token sees through the gateway. */
export async function listGatewayTools(input: GatewayProbeInput): Promise<GatewayProbeResult> {
  let session: string | undefined;
  let protocol: string | undefined;
  let nextId = 1;
  const headers = (): Record<string, string> => ({
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    authorization: `Bearer ${input.token}`,
    ...(session ? { "mcp-session-id": session } : {}),
    ...(protocol ? { "mcp-protocol-version": protocol } : {}),
  });
  async function send(body: Record<string, unknown>): Promise<Response> {
    if (input.signal?.aborted) throw new ProbeError("aborted");
    try {
      return await input.fetch(input.url, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ jsonrpc: "2.0", ...body }),
        ...(input.signal ? { signal: input.signal } : {}),
        redirect: "error",
      });
    } catch {
      throw new ProbeError(input.signal?.aborted ? "aborted" : "unreachable");
    }
  }
  async function call(method: string, params: Record<string, unknown>) {
    const id = nextId++;
    const res = await send({ id, method, params });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw statusError(res.status);
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid && /^[\x21-\x7e]{1,256}$/.test(sid)) session = sid;
    return messageFor(
      await boundedText(res, input.signal),
      res.headers.get("content-type") ?? "",
      id,
    );
  }

  try {
    const init = await call("initialize", {
      protocolVersion: PROBE_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "agentrail-connection-test", version: "1" },
    });
    if (typeof init.protocolVersion === "string" && /^[\w.-]{1,32}$/.test(init.protocolVersion))
      protocol = init.protocolVersion;
    const note = await send({ method: "notifications/initialized" });
    await note.body?.cancel().catch(() => undefined);
    if (!note.ok) throw statusError(note.status);

    const tools: GatewayTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await call("tools/list", cursor ? { cursor } : {});
      if (!Array.isArray(result.tools)) throw new ProbeError("bad_response");
      for (const tool of result.tools) {
        if (!isRecord(tool) || typeof tool.name !== "string") continue;
        const prefix = input.prefix ? `${input.prefix}_` : undefined;
        const name =
          prefix && tool.name.startsWith(prefix) ? tool.name.slice(prefix.length) : tool.name;
        tools.push({
          name,
          ...(typeof tool.description === "string" ? { description: tool.description } : {}),
        });
      }
      cursor =
        typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return { ok: true, tools, ...(protocol ? { protocolVersion: protocol } : {}) };
  } catch (error) {
    if (error instanceof ProbeError)
      return {
        ok: false,
        error: {
          code: error.code,
          ...(error.status === undefined ? {} : { status: error.status }),
        },
      };
    return { ok: false, error: { code: input.signal?.aborted ? "aborted" : "bad_response" } };
  } finally {
    if (session && !input.signal?.aborted) {
      // End the session; best effort and bounded so a stalled gateway cannot hang teardown.
      const teardown = new AbortController();
      const onAbort = () => teardown.abort();
      const timer = setTimeout(() => teardown.abort(), TEARDOWN_TIMEOUT_MS);
      if (typeof timer === "object" && "unref" in timer) timer.unref();
      input.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        await input
          .fetch(input.url, {
            method: "DELETE",
            headers: { authorization: `Bearer ${input.token}`, "mcp-session-id": session },
            signal: teardown.signal,
            redirect: "error",
          })
          .then((res) => res.body?.cancel())
          .catch(() => undefined);
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", onAbort);
      }
    }
  }
}
