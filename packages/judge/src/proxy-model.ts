/**
 * A JudgeModel that reaches models only through @agentrail/model-proxy's HTTP interface.
 *
 * The judge holds a per-run proxy token, never a vendor key: the proxy swaps the token for the
 * real key outside the box, checks the model against the run's allow-list and charges the
 * run's budget (docs/decisions/0002-harness-isolation.md). No provider SDKs.
 *
 * Wire formats:
 * - anthropic: `POST {proxy}/anthropic/v1/messages`, with one forced tool whose input schema is
 *   the judge's output schema. The tool input is the answer.
 * - openai: `POST {proxy}/openai/v1/chat/completions` with `response_format: json_schema`
 *   (strict). The message content is the answer.
 * Other vendors aren't routable through the proxy yet and return an error.
 */
import type { JudgeCompletion, JudgeModel, JudgeRequest, Usage } from "./types.ts";

export type ProxyJudgeModelOptions = {
  /** The proxy's base URL, such as `http://127.0.0.1:4317`. */
  proxyUrl: string;
  /** A run token the proxy issued for the judge's run. Never a vendor key. */
  token: string;
  fetch?: typeof fetch;
  /** Default "2023-06-01". */
  anthropicVersion?: string;
};

const TOOL_NAME = "submit_judgement";

export function createProxyJudgeModel(opts: ProxyJudgeModelOptions): JudgeModel {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.proxyUrl.replace(/(^|[^/])\/+$/, "$1");
  return {
    async complete(req, signal) {
      if (req.model.vendor === "anthropic") return anthropic(req, signal);
      if (req.model.vendor === "openai") return openai(req, signal);
      return {
        ok: false,
        error: `vendor ${req.model.vendor} is not routable through the model proxy`,
      };
    },
  };

  async function anthropic(req: JudgeRequest, signal: AbortSignal): Promise<JudgeCompletion> {
    const body = {
      model: req.model.model,
      max_tokens: req.maxOutputTokens,
      temperature: 0,
      system: req.system,
      messages: [{ role: "user", content: req.user }],
      tools: [
        {
          name: TOOL_NAME,
          description: "Submit the verdict. This is the only way to answer.",
          input_schema: req.schema,
        },
      ],
      tool_choice: { type: "tool", name: TOOL_NAME },
    };
    const res = await post(`${base}/anthropic/v1/messages`, body, signal, {
      "x-api-key": opts.token,
      "anthropic-version": opts.anthropicVersion ?? "2023-06-01",
    });
    if (!res.ok) return res;
    const json = res.json as {
      content?: { type?: string; name?: string; input?: unknown; text?: string }[];
    };
    const usage = readUsage(res.json);
    const blocks = Array.isArray(json.content) ? json.content : [];
    const tool = blocks.find((b) => b?.type === "tool_use" && b.name === TOOL_NAME);
    if (tool && typeof tool.input === "object" && tool.input !== null) {
      return { ok: true, text: JSON.stringify(tool.input), usage };
    }
    // No tool call: hand back whatever text came, so validation rejects it and the judge retries.
    const text = blocks
      .map((b) => (b?.type === "text" && typeof b.text === "string" ? b.text : ""))
      .join("");
    return { ok: true, text, usage };
  }

  async function openai(req: JudgeRequest, signal: AbortSignal): Promise<JudgeCompletion> {
    const body = {
      model: req.model.model,
      max_completion_tokens: req.maxOutputTokens,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.user },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: req.schemaName, strict: true, schema: strictWireSchema(req.schema) },
      },
    };
    const res = await post(`${base}/openai/v1/chat/completions`, body, signal, {
      authorization: `Bearer ${opts.token}`,
    });
    if (!res.ok) return res;
    const json = res.json as { choices?: { message?: { content?: unknown } }[] };
    const content = json.choices?.[0]?.message?.content;
    // A refusal or empty content is invalid output, not a transport error.
    return {
      ok: true,
      text: typeof content === "string" ? content : "",
      usage: readUsage(res.json),
    };
  }

  async function post(
    url: string,
    body: unknown,
    signal: AbortSignal,
    auth: Record<string, string>,
  ): Promise<{ ok: true; json: unknown } | { ok: false; error: string; usage?: Usage }> {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify(body),
        signal,
        redirect: "error",
      });
    } catch (err) {
      const why = signal.aborted ? "aborted" : err instanceof Error ? err.name : "network error";
      return { ok: false, error: `model proxy unreachable (${why})` };
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const e = (json as { error?: { type?: unknown } } | undefined)?.error;
      const type = typeof e?.type === "string" ? e.type.slice(0, 60) : "unknown";
      return { ok: false, error: `model proxy answered ${res.status} (${type})` };
    }
    if (typeof json !== "object" || json === null) {
      return { ok: false, error: "model proxy answered with a body that is not JSON" };
    }
    return { ok: true, json };
  }
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

/** Anthropic and OpenAI usage shapes, as model-proxy reads them. */
function readUsage(body: unknown): Usage {
  const u = (body as { usage?: Record<string, unknown> } | undefined)?.usage ?? {};
  return {
    inputTokens: num(u.input_tokens) || num(u.prompt_tokens),
    outputTokens: num(u.output_tokens) || num(u.completion_tokens),
    cacheTokens: num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens),
  };
}

const STRICT_UNSUPPORTED = new Set([
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "maxItems",
  "minItems",
]);

/**
 * Drops validation keywords that OpenAI's strict mode has not always accepted. The judge
 * validates every answer against the full schema locally, so nothing is lost.
 */
export function strictWireSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strictWireSchema);
  if (typeof schema !== "object" || schema === null) return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (STRICT_UNSUPPORTED.has(k)) continue;
    out[k] = k === "enum" || k === "required" ? v : strictWireSchema(v);
  }
  return out;
}
