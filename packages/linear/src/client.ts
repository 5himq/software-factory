export type LinearError = {
  code:
    | "linear_rate_limited"
    | "linear_unavailable"
    | "linear_refused"
    | "linear_bad_response"
    | "linear_cancelled";
  message: string;
  retryable: boolean;
  retryAt?: number;
};

export type LinearResult<T> = { ok: true; value: T } | { ok: false; error: LinearError };
export type JsonObject = Record<string, unknown>;

export function object(value: unknown): JsonObject | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as JsonObject;
}

export const text = (value: unknown) =>
  typeof value === "string" && value.length ? value : undefined;

export const uuid = (value: unknown): string | undefined =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
    ? value
    : undefined;

export function badResponse(message: string): LinearResult<never> {
  return { ok: false, error: { code: "linear_bad_response", message, retryable: true } };
}

export type LinearClientOptions = {
  /** Obtain the current OAuth app actor token at call time. */
  token: (signal: AbortSignal) => Promise<string>;
  endpoint?: string;
  /** Tests only: also accept a plain `http://127.0.0.1` endpoint. */
  loopbackTest?: boolean;
  /** The largest response body read, in bytes. A larger one is a bad response. Default 8 MiB. */
  maxResponseBytes?: number;
  now?: () => number;
  fetch?: typeof fetch;
};

export type LinearClient = ReturnType<typeof createLinearClient>;

const requestTimeoutMs = 10_000;
const defaultRateWaitMs = 60_000;
const defaultMaxResponseBytes = 8 * 1024 * 1024;
const tooLarge = Symbol("too large");

/** Reads at most `limit` bytes of JSON. Invalid JSON is `undefined`; abort/stream errors throw. */
async function readJson(response: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  const declared = Number(response.headers.get("content-length") ?? NaN);
  if (declared > limit) {
    await response.body?.cancel().catch(() => {});
    return tooLarge;
  }
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal.aborted) {
    onAbort();
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        return tooLarge;
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

function rateLimitUntil(response: Response, now: number): number {
  const value = response.headers.get("retry-after");
  const seconds = value === null ? NaN : Number(value);
  const retryAt = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(value ?? "");
  const resets = ["requests", "complexity", "endpoint-requests"].flatMap((name) => {
    if (response.headers.get(`x-ratelimit-${name}-remaining`) !== "0") return [];
    const reset = Number(response.headers.get(`x-ratelimit-${name}-reset`));
    return Number.isFinite(reset) && reset >= now ? [reset] : [];
  });
  return Math.max(Number.isFinite(retryAt) ? retryAt : now, ...resets, now);
}

export function createLinearClient(options: LinearClientOptions) {
  const endpoint = new URL(options.endpoint ?? "https://api.linear.app/graphql");
  if (
    endpoint.protocol !== "https:" &&
    !(options.loopbackTest && endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1")
  )
    throw Error("Linear GraphQL requires HTTPS, or loopbackTest for a loopback test endpoint");
  const maxResponseBytes = options.maxResponseBytes ?? defaultMaxResponseBytes;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1)
    throw Error("maxResponseBytes must be a positive integer");
  if (endpoint.username || endpoint.password)
    throw Error("Linear endpoint must not contain credentials");
  const now = options.now ?? Date.now;
  const send = options.fetch ?? globalThis.fetch;
  let retryAt = -Infinity;
  const limited = (): LinearResult<never> => ({
    ok: false,
    error: {
      code: "linear_rate_limited",
      message: "Linear GraphQL rate limit reached",
      retryable: true,
      retryAt,
    },
  });
  return {
    async graphql(
      query: string,
      variables: JsonObject,
      signal: AbortSignal,
    ): Promise<LinearResult<JsonObject>> {
      const cancelled = (): LinearResult<never> => ({
        ok: false,
        error: {
          code: "linear_cancelled",
          message: "Linear GraphQL request cancelled",
          retryable: true,
        },
      });
      if (signal.aborted) return cancelled();
      if (now() < retryAt) return limited();
      try {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
        const token = await options.token(deadline);
        if (!token)
          return {
            ok: false,
            error: {
              code: "linear_refused",
              message: "Missing Linear app credential",
              retryable: false,
            },
          };
        if (signal.aborted) return cancelled();
        if (now() < retryAt) return limited();
        const response = await send(endpoint, {
          method: "POST",
          redirect: "error",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ query, variables }),
          signal: deadline,
        });
        let json: unknown;
        try {
          json = await readJson(response, maxResponseBytes, deadline);
        } catch (error) {
          // Abort, timeout and 2xx body failures still reach the classifier.
          if (deadline.aborted || response.ok) throw error;
          json = undefined;
        }
        const envelope = json === tooLarge ? undefined : object(json);
        const errors = envelope?.errors;
        const throttled =
          response.status === 429 ||
          (Array.isArray(errors) &&
            errors.some((entry) => object(object(entry)?.extensions)?.code === "RATELIMITED"));
        if (throttled) {
          const received = now();
          const reset = rateLimitUntil(response, received);
          retryAt = Math.max(retryAt, reset > received ? reset : received + defaultRateWaitMs);
          return limited();
        }
        if (!response.ok) {
          const retryable = response.status >= 500 || response.status === 408;
          return {
            ok: false,
            error: {
              code: retryable ? "linear_unavailable" : "linear_refused",
              message: `Linear GraphQL returned HTTP ${response.status}`,
              retryable,
            },
          };
        }
        if (json === tooLarge)
          return badResponse(`Linear GraphQL response exceeded ${maxResponseBytes} bytes`);
        const data = object(envelope?.data);
        if (!data || (errors !== undefined && (!Array.isArray(errors) || errors.length)))
          return badResponse("Linear GraphQL did not confirm the operation");
        return { ok: true, value: data };
      } catch {
        if (signal.aborted) return cancelled();
        // Provider, transport and token exceptions may contain credentials or request data.
        return {
          ok: false,
          error: {
            code: "linear_unavailable",
            message: "Linear GraphQL request failed",
            retryable: true,
          },
        };
      }
    },
  };
}

export function readPage(value: unknown) {
  const connection = object(value);
  const info = object(connection?.pageInfo);
  const nodes = connection?.nodes;
  if (!Array.isArray(nodes) || typeof info?.hasNextPage !== "boolean") return;
  const next = info.hasNextPage ? text(info.endCursor) : undefined;
  if (info.hasNextPage && next === undefined) return;
  return { nodes: nodes as unknown[], next };
}
