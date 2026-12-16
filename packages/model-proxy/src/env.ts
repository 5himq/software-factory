import type { Upstream } from "./proxy.ts";
import type { Provider } from "./types.ts";

/**
 * Reads the real keys from the proxy's own environment. Run this in the proxy process only.
 * A harness process must never see these variables (see `assertNoModelKeys` in the spike).
 *
 * - `ANTHROPIC_API_KEY`, optional `ANTHROPIC_UPSTREAM_URL` (default https://api.anthropic.com)
 * - `OPENAI_API_KEY`, optional `OPENAI_UPSTREAM_URL` (default https://api.openai.com)
 * - `GEMINI_API_KEY`, optional `GEMINI_UPSTREAM_URL`
 *   (default https://generativelanguage.googleapis.com)
 */
export function upstreamsFromEnv(
  env: Record<string, string | undefined>,
): Partial<Record<Provider, Upstream>> {
  const out: Partial<Record<Provider, Upstream>> = {};
  if (env.ANTHROPIC_API_KEY) {
    out.anthropic = {
      apiKey: env.ANTHROPIC_API_KEY,
      baseUrl: env.ANTHROPIC_UPSTREAM_URL ?? "https://api.anthropic.com",
    };
  }
  if (env.OPENAI_API_KEY) {
    out.openai = {
      apiKey: env.OPENAI_API_KEY,
      baseUrl: env.OPENAI_UPSTREAM_URL ?? "https://api.openai.com",
    };
  }
  if (env.GEMINI_API_KEY) {
    out.gemini = {
      apiKey: env.GEMINI_API_KEY,
      baseUrl: env.GEMINI_UPSTREAM_URL ?? "https://generativelanguage.googleapis.com",
    };
  }
  return out;
}

/** What to give a harness so it talks to the proxy with a run token. */
export function harnessEnv(
  proxyUrl: string,
  token: string,
): {
  anthropic: Record<string, string>;
  openai: Record<string, string>;
  gemini: Record<string, string>;
} {
  return {
    // Claude Code appends `/v1/messages` to the base URL.
    anthropic: { ANTHROPIC_BASE_URL: `${proxyUrl}/anthropic`, ANTHROPIC_API_KEY: token },
    // The OpenAI SDKs and Codex append `/responses` or `/chat/completions` to a base that ends in `/v1`.
    openai: { OPENAI_BASE_URL: `${proxyUrl}/openai/v1`, OPENAI_API_KEY: token },
    // Gemini CLI appends `/v1beta/models/<model>:<action>` to the base URL, and sends the key
    // in `x-goog-api-key`. With GOOGLE_GEMINI_BASE_URL set it takes its gateway auth path,
    // which still carries whatever GEMINI_API_KEY holds in that header.
    gemini: { GOOGLE_GEMINI_BASE_URL: `${proxyUrl}/gemini`, GEMINI_API_KEY: token },
  };
}
