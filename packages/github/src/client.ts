import { setTimeout as delay } from "node:timers/promises";

export interface GitHubError {
  status: number;
  message: string;
}
export type Result<T> = { ok: true; value: T } | { ok: false; error: GitHubError };
export const failure = (message: string, status = 0): { ok: false; error: GitHubError } => ({
  ok: false,
  error: { status, message },
});
export const success = <T>(value: T): Result<T> => ({ ok: true, value });

export interface TokenProvider {
  getToken(signal: AbortSignal): Promise<Result<string>>;
  /** Installation providers return the token and its forge-issued expiration (epoch ms) together. */
  getTokenWithExpiry?(signal: AbortSignal): Promise<Result<{ token: string; expiresAt: number }>>;
  readonly readOnly?: boolean;
}
export function staticToken(token: string): TokenProvider {
  return { readOnly: true, getToken: async () => success(token) };
}
export function redact(message: string, secrets: readonly string[] = []): string {
  for (const secret of secrets) if (secret) message = message.replaceAll(secret, "[redacted]");
  return message.replace(
    /Bearer\s+[^\s",]+|\b(?:gh[pousr]_|github_pat_|test-token-)[\w-]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi,
    "[redacted]",
  );
}

export interface TransportOptions {
  baseUrl?: string;
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  maxRetries?: number;
  maxRetryDelayMs?: number;
}
export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  accept?: string;
  signal?: AbortSignal;
  /** Scoped to one observer, API client, and representation. */
  pageCache?: Map<string, CachedPage>;
  /** Read binary content with this exact, previously validated byte length. */
  rawSize?: number;
}
interface CachedPage {
  etag: string;
  data: unknown;
  link: string | null;
}
async function rawBytes(response: Response, size: number) {
  const bytes = new Uint8Array(size);
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > size) {
      await reader.cancel();
      throw Error();
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== size) throw Error();
  return bytes;
}
const jsonMedia = "application/vnd.github+json";

function rateDelay(response: Response, message: string, attempt: number): number | undefined {
  const h = response.headers;
  if (
    response.status !== 429 &&
    !(
      response.status === 403 &&
      (h.has("retry-after") ||
        h.get("x-ratelimit-remaining") === "0" ||
        /rate limit/i.test(message))
    )
  )
    return;
  const after = h.get("retry-after");
  if (after !== null)
    return /^\d+$/.test(after) ? Number(after) * 1000 : Math.max(0, Date.parse(after) - Date.now());
  if (h.get("x-ratelimit-remaining") === "0" && h.has("x-ratelimit-reset"))
    return Math.max(0, Number(h.get("x-ratelimit-reset")) * 1000 - Date.now());
  return 60_000 * 2 ** attempt;
}
export function createGitHubClient(options: TransportOptions & { tokenProvider: TokenProvider }) {
  const base = new URL(
    `${(options.baseUrl ?? "https://api.github.com").replace(/(^|[^/])\/+$/, "$1")}/`,
  );
  // Replay reads directly. A publisher must reconcile append-only annotations before replay.
  async function retryTransient<T>(
    operation: () => Promise<Result<T>>,
    signal?: AbortSignal,
  ): Promise<Result<T>> {
    for (let attempt = 0; ; attempt++) {
      const result = await operation();
      if (
        result.ok ||
        (result.error.status !== 0 && result.error.status < 500) ||
        signal?.aborted ||
        attempt >= (options.maxRetries ?? 2)
      )
        return result;
      try {
        await delay(Math.min(200 * 2 ** attempt, options.maxRetryDelayMs ?? 60_000), undefined, {
          signal,
        });
      } catch {
        return result;
      }
    }
  }
  async function receive(
    url: URL,
    opts: RequestOptions,
    signal: AbortSignal,
    token: string,
    etag?: string,
  ): Promise<Result<{ response: Response; body: string | Uint8Array }>> {
    const method = opts.method ?? "GET";
    try {
      const response = await (options.fetch ?? fetch)(url, {
        method,
        signal,
        redirect: "error",
        headers: {
          Authorization: `Bearer ${token}`,
          "User-Agent": "agentrail-software-factory",
          ...(etag ? { "If-None-Match": etag } : {}),
          Accept: opts.accept ?? jsonMedia,
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      });
      const body =
        response.ok && opts.rawSize !== undefined
          ? await rawBytes(response, opts.rawSize)
          : await response.text();
      if (response.status >= 500) return failure(`GitHub HTTP ${response.status}`, response.status);
      return success({ response, body });
    } catch {
      return failure("GitHub request failed or returned incomplete data");
    }
  }
  async function send(
    path: string,
    opts: RequestOptions,
  ): Promise<Result<{ data: unknown; link: string | null; url: URL }>> {
    const method = opts.method ?? "GET";
    if (method !== "GET" && options.tokenProvider.readOnly)
      return failure("Read-only token provider");
    try {
      const url = new URL(path, base);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.origin !== base.origin ||
        !url.pathname.startsWith(base.pathname) ||
        url.username ||
        url.password
      )
        return failure("Invalid API URL");
      const timeout = AbortSignal.timeout(options.timeoutMs ?? 90_000);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const cached = opts.pageCache?.get(url.href);
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const auth = await options.tokenProvider.getToken(signal);
        if (!auth.ok) return auth;
        const attemptRequest = () => receive(url, opts, signal, auth.value, cached?.etag);
        const received =
          method === "GET" ? await retryTransient(attemptRequest, signal) : await attemptRequest();
        if (!received.ok) return received;
        const { response, body } = received.value;
        if (response.status === 304 && cached) {
          return success({
            data: cached.data,
            link: response.headers.get("link") ?? cached.link,
            url,
          });
        }
        if (response.ok) {
          const data: unknown =
            body instanceof Uint8Array || opts.accept === "application/vnd.github.diff"
              ? body
              : body
                ? JSON.parse(body)
                : null;
          const etag = response.headers.get("etag");
          if (etag)
            opts.pageCache?.set(url.href, { etag, data, link: response.headers.get("link") });
          else opts.pageCache?.delete(url.href);
          return success({ data, link: response.headers.get("link"), url });
        }
        let message = `GitHub HTTP ${response.status}`;
        try {
          const parsed: unknown = JSON.parse(string(body));
          if (isRecord(parsed) && typeof parsed.message === "string")
            message = redact(parsed.message, [auth.value]).slice(0, 500);
        } catch {}
        const ms = rateDelay(response, message, attempt);
        if (
          ms === undefined ||
          !(ms <= (options.maxRetryDelayMs ?? 60_000)) ||
          attempt >= (options.maxRetries ?? 2)
        )
          return failure(message, response.status);
        await delay(ms, undefined, { signal });
      }
    } catch {
      return failure("GitHub request failed, timed out, or returned invalid data");
    }
  }
  async function request<T>(
    path: string,
    decode: (data: unknown) => T,
    opts: RequestOptions = {},
  ): Promise<Result<T>> {
    const result = await send(path, opts);
    if (!result.ok) return result;
    try {
      return success(decode(result.value.data));
    } catch {
      return failure("Malformed GitHub response");
    }
  }
  async function pages<T>(
    path: string,
    decode: (data: unknown) => T[],
    opts: RequestOptions = {},
  ): Promise<Result<T[]>> {
    const items: T[] = [];
    const seen = new Set<string>();
    let next = path;
    for (;;) {
      const page = await send(next, opts);
      if (!page.ok) return page;
      const { data, url, link } = page.value;
      try {
        for (const item of decode(data)) items.push(item);
        seen.add(url.href);
        const target = link?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
        if (!target) return success(items);
        const resolved = new URL(target, url);
        if (resolved.origin !== url.origin || seen.has(resolved.href))
          return failure("Invalid pagination link");
        next = resolved.href;
      } catch {
        return failure("Malformed GitHub page");
      }
    }
  }
  return { request, pages, retryTransient };
}
export type GitHubClient = ReturnType<typeof createGitHubClient>;
export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function object(value: unknown) {
  if (!isRecord(value)) throw Error();
  return value;
}
export function string(value: unknown) {
  if (typeof value !== "string") throw Error();
  return value;
}
export function count(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw Error();
  return value;
}
export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw Error();
  return value;
}
export function repoPath(slug: string) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug) || slug.split("/").some((s) => s === "." || s === ".."))
    throw Error("Invalid repository slug");
  return `repos/${slug}`;
}
