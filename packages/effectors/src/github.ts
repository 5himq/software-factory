import { type GitHubClient, type GitHubError, type Result, redact } from "@agentrail/github";
import type { EffectRequest, EffectResult } from "@agentrail/workflow";

export interface EffectorsOptions {
  client: GitHubClient;
  /** GitHub repository account or organization. */
  owner: string;
  /** Installation bot login, e.g. factory[bot], used to authenticate recovery markers. */
  botLogin: string;
  /** Web app origin and optional path prefix. */
  runBaseUrl: string;
  /** Revalidate the workflow's recorded votes immediately before a new merge or enqueue. */
  verifyMergeApproval?: (
    request: EffectRequest,
    pullNumber: number,
    signal: AbortSignal,
  ) => Promise<EffectFailure | undefined>;
}

export type EffectFailure = Extract<EffectResult, { ok: false }>;

export interface Context {
  options: EffectorsOptions;
  request: EffectRequest;
  signal: AbortSignal;
  owner: string;
  repo: string;
  slug: string;
  path: string;
  marker: string;
}

export interface PullResult {
  number: number;
  url: string;
  headSha: string;
}

export function fail(code: string, message: string, retryable = false): EffectFailure {
  return {
    ok: false,
    error: { code, message: redact(message).trim().slice(0, 500) || "GitHub operation failed" },
    retryable,
  };
}

export function applied<T extends { url: string }>(result: T): EffectResult {
  return { ok: true, result: { ...result }, externalUrl: result.url };
}

export function transportError(error: GitHubError): EffectFailure {
  const { status, message } = error;
  if (status === 429 || (status === 403 && /rate limit/i.test(message)))
    return fail("rate_limited", message, true);
  if (status >= 500) return fail("github_unavailable", message, true);
  if (status === 0 && message !== "Read-only token provider")
    return fail("github_transport", message, true);
  return fail("github_request", message);
}

export function object(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
  return data as Record<string, unknown>;
}

export function array(data: unknown): unknown[] {
  if (!Array.isArray(data)) throw Error();
  return data;
}

export function string(data: unknown): string {
  if (typeof data !== "string" || !data) throw Error();
  return data;
}

export function positiveInt(data: unknown): data is number {
  return typeof data === "number" && Number.isSafeInteger(data) && data > 0;
}

export function number(data: unknown): number {
  if (!positiveInt(data)) throw Error();
  return data;
}

export function boolean(data: unknown): boolean {
  if (typeof data !== "boolean") throw Error();
  return data;
}

export function webUrl(value: string): URL | undefined {
  if (/[\s<>]/.test(value)) return undefined;
  const url = URL.parse(value);
  if (url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password)
    return url;
}

export function link(data: unknown): string {
  const value = string(data);
  if (!webUrl(value)) throw Error();
  return value;
}

function graphError(errors: unknown[]): EffectFailure {
  const details = errors.map((value) => {
    const error = object(value);
    const extensions = error.extensions == null ? {} : object(error.extensions);
    return {
      type: error.type ?? extensions.type ?? extensions.code,
      message: string(error.message),
    };
  });
  const message = details.map((error) => error.message).join("; ");
  if (details.some((error) => error.type === "RATE_LIMITED") || /rate limit/i.test(message))
    return fail("rate_limited", message, true);
  if (details.some((error) => error.type === "INTERNAL" || error.type === "INTERNAL_SERVER_ERROR"))
    return fail("github_unavailable", message, true);
  return fail("github_graphql", message);
}

export async function graphql<T>(
  context: Context,
  query: string,
  variables: Record<string, unknown>,
  decode: (data: Record<string, unknown>) => T,
): Promise<{ ok: true; value: T } | EffectFailure> {
  const response = await context.options.client.request(
    "graphql",
    (value): { ok: true; value: T } | EffectFailure => {
      const body = object(value);
      const errors = body.errors === undefined ? [] : array(body.errors);
      if (errors.length) return graphError(errors);
      return { ok: true, value: decode(object(body.data)) };
    },
    { method: "POST", body: { query, variables }, signal: context.signal },
  );
  return response.ok ? response.value : transportError(response.error);
}

export function asEffect<T extends { url: string }>(response: Result<T>): EffectResult {
  return response.ok ? applied(response.value) : transportError(response.error);
}
