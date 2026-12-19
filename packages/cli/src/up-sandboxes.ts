/**
 * Where agent attempts run, and how their sandboxes reach the model proxy: one injectable seam,
 * `AgentSandboxes`, so the Docker egress gateway (P1-30) plugs in without touching the wiring.
 *
 * For each attempt the executor asks for a *lane*: the sandbox providers it may use, the model
 * proxy's address as those boxes see it, and the egress decision. A lane presents the run's
 * `sfrun_` token to the model proxy on the box's behalf: the harness inside only ever sends the
 * placeholder key (`MODEL_PROXY_PLACEHOLDER_KEY`), and the lane swaps it outside the box. P1-30's
 * gateway does the same on a per-run internal Docker network that can reach only the model proxy
 * and the git proxy.
 *
 * What ships here:
 *
 * - **Docker is refused** until a gateway is installed: the Docker provider can't enforce an
 *   allowlist, and the factory doesn't start agents in a box with open egress.
 * - **SSH** requires an operator-attested restricted VM (ADR-0012) and loopback reverse tunnels.
 * - **The local provider** (no isolation: the agent runs as you, on this machine) only behind
 *   `--dev-unsafe-local-sandbox`. Its lane is a loopback forwarder that swaps the key.
 */

import type { AgentStageDeps, SandboxEntry } from "@agentrail/agent-stage";
import type { PoolSpec, StageInstance } from "@agentrail/contracts";
import { MODEL_PROXY_PLACEHOLDER_KEY } from "@agentrail/harness";
import { serveProxy } from "@agentrail/model-proxy";
import { loopbackHttpOrigin } from "@agentrail/net";
import type { SandboxProvider } from "@agentrail/sandbox";
import type { McpGateway, ResolveSandboxSecret } from "@agentrail/sandbox/gateway";
import { createLocalProvider } from "@agentrail/sandbox/local";
import type { Result } from "@agentrail/workflow";
import { e2bSandboxes } from "./up-e2b.ts";
import { sshPool, sshSandboxes } from "./up-ssh.ts";

export type AttemptContext = {
  runId: string;
  stage: StageInstance;
  pool: { name: string; spec: PoolSpec };
  /** The run's model proxy token. The lane presents it; the sandbox never sees it. */
  runToken: string;
  /** The model proxy on this host's loopback. */
  modelProxyUrl: string;
};

export type AttemptLane = {
  /** Sandbox providers for this attempt, by pool provider type. */
  sandboxes: Record<string, SandboxEntry>;
  /** The model proxy as this attempt's boxes see it (no path). */
  modelProxyUrl: string;
  /** The sandbox network decision. Default: the agent stage's `defaultEgress`. */
  egress?: AgentStageDeps["egress"];
  /** Tears the lane down (its forwarder, network or gateway). Safe to call twice. */
  close(): Promise<void>;
};

export interface AgentSandboxes {
  /** The pool provider types this implementation serves. */
  readonly types: readonly string[];
  open(context: AttemptContext, signal: AbortSignal): Promise<Result<AttemptLane>>;
  /**
   * What would stop an attempt from opening, checked once at startup so `factory up` can say so
   * before the first agent stage fails (Docker not running, the gateway image not built).
   */
  preflight?(): string[];
  /** Stops anything shared across lanes. */
  close?(): Promise<void>;
  /**
   * The coordinator's MCP gateway (P2-30, wired by P2-39): its TLS identity for the boxes, and the
   * resolver for its per-lease bindings, composed with the model proxy's. Called before any lane.
   */
  useMcp?(mcp: SandboxMcp): void;
}

/** What a sandbox provider needs from the MCP wiring (`wireMcp`). */
export type SandboxMcp = { gateway: McpGateway; resolveSecret: ResolveSandboxSecret };

export const DOCKER_REFUSAL =
  "runs agents in Docker, and a Docker sandbox needs the egress gateway that limits the box to the model proxy and the git proxy (ADR-0011). This factory was started without it, and it won't start an agent in a box with open network access. On a machine you trust, for development only, pass --dev-unsafe-local-sandbox to run agents unsandboxed, as you.";
export const LOCAL_REFUSAL =
  "runs agents with the local provider, which has no isolation: the agent runs as you, with your files and network. Pass --dev-unsafe-local-sandbox to allow it on a development machine.";

/** Why a pool can't run agents with `sandboxes`, or undefined when one of its providers can. */
export function poolRefusal(
  name: string,
  pool: PoolSpec,
  sandboxes: AgentSandboxes,
  options: { devLocal: boolean },
): string | undefined {
  const ssh = sshPool(pool);
  if (!ssh.ok) return `pool ${name} ${ssh.error.message}`;
  if (
    pool.providers.some(
      (p) => sandboxes.types.includes(p.type) && (p.type !== "e2b" || p.isolation === "microvm"),
    )
  )
    return undefined;
  const types = pool.providers.map((p) => p.type);
  if (types.includes("docker")) return `pool ${name} ${DOCKER_REFUSAL}`;
  if (types.includes("local") && !options.devLocal) return `pool ${name} ${LOCAL_REFUSAL}`;
  return `pool ${name} offers ${types.join(", ") || "no providers"}; this factory can run agents only in ${sandboxes.types.join(", ") || "nothing"}`;
}

/**
 * A loopback forwarder to the model proxy that presents `token` in place of the placeholder key.
 * A request carrying any other key is refused (never forwarded): the box has no business holding
 * a credential, and one that does mustn't reach the proxy under the run's name.
 */
export async function keySwapForwarder(target: string, token: string) {
  const upstream = target.replace(/\/$/, "");
  // Workers reach the relay's /model prefix, while the coordinator uses its proxy origin.
  if (!loopbackHttpOrigin(upstream.replace(/\/model$/, "")))
    throw new Error("the model proxy must use a loopback HTTP origin with a port");
  const drop = new Set([
    "host",
    "connection",
    "keep-alive",
    "content-length",
    "transfer-encoding",
    "authorization",
    "x-api-key",
    "x-goog-api-key",
    "accept-encoding",
  ]);
  const server = await serveProxy(
    async (request) => {
      const host = request.headers.get("host")?.toLowerCase();
      if (host !== `127.0.0.1:${server.port}` && host !== `localhost:${server.port}`)
        return new Response(null, { status: 403 });
      const key = request.headers.get("x-api-key");
      const goog = request.headers.get("x-goog-api-key");
      const auth = request.headers.get("authorization");
      const bearer = auth?.match(/^Bearer (\S+)$/i)?.[1];
      if (
        (key === null && goog === null && auth === null) ||
        (key !== null && key !== MODEL_PROXY_PLACEHOLDER_KEY) ||
        (goog !== null && goog !== MODEL_PROXY_PLACEHOLDER_KEY) ||
        (auth !== null && bearer !== MODEL_PROXY_PLACEHOLDER_KEY)
      )
        return Response.json(
          {
            type: "error",
            error: {
              type: "authentication_error",
              message: "only the placeholder key is accepted",
            },
          },
          { status: 401 },
        );
      const url = new URL(request.url);
      const headers = new Headers();
      request.headers.forEach((value, name) => {
        if (!drop.has(name.toLowerCase())) headers.set(name, value);
      });
      headers.set("x-api-key", token);
      headers.set("x-goog-api-key", token);
      headers.set("authorization", `Bearer ${token}`);
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      const init: RequestInit & { duplex?: "half" } = {
        method: request.method,
        headers,
        signal: request.signal,
        redirect: "manual",
        ...(hasBody ? { body: request.body, duplex: "half" } : {}),
      };
      const response = await fetch(`${upstream}${url.pathname}${url.search}`, init);
      const out = new Headers(response.headers);
      out.delete("content-encoding");
      out.delete("content-length");
      return new Response(response.body, { status: response.status, headers: out });
    },
    { port: 0, hostname: "127.0.0.1" },
  );
  return { url: server.url, close: () => server.close() };
}

/** The sandbox env for local boxes: the host's PATH and locale, never credentials. */
export function localSandboxEnv(env: Record<string, string | undefined>): Record<string, string> {
  return {
    PATH: env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    LANG: env.LANG ?? "C.UTF-8",
  };
}

export type AgentSandboxOptions = {
  /** `--dev-unsafe-local-sandbox`: serve `local` pools, unisolated. */
  devLocal: boolean;
  sandbox?: "e2b";
  /** An egress gateway's sandboxes (P1-30): Docker with a per-run internal network. */
  gateway?: AgentSandboxes;
  env?: Record<string, string | undefined>;
  /** The local provider (tests may wrap it). */
  localProvider?: SandboxProvider;
};

/** The sandboxes this factory offers agents: gateway, SSH, and local in dev mode. */
export function agentSandboxes(options: AgentSandboxOptions): AgentSandboxes {
  const gateway = options.gateway;
  const local = options.devLocal ? (options.localProvider ?? createLocalProvider()) : undefined;
  const ssh = sshSandboxes(keySwapForwarder);
  const key = (options.env ?? process.env).E2B_API_KEY;
  const e2b = key ? e2bSandboxes(key, keySwapForwarder) : undefined;
  if (options.sandbox === "e2b" && !e2b) throw Error("--sandbox e2b needs E2B_API_KEY");
  const types =
    options.sandbox === "e2b"
      ? ["e2b"]
      : [
          ...(e2b?.types ?? []),
          ...(gateway?.types ?? []),
          ...ssh.types,
          ...(local ? ["local"] : []),
        ];
  const env = localSandboxEnv(options.env ?? process.env);
  const sandboxes: AgentSandboxes = {
    types,
    async open(context, signal) {
      if (
        e2b &&
        context.pool.spec.providers.some((p) => p.type === "e2b" && p.isolation === "microvm")
      )
        return e2b.open(context, signal);
      if (options.sandbox === "e2b")
        return {
          ok: false,
          error: {
            code: "no_sandbox_provider",
            message: "the pool must declare an e2b microvm provider",
          },
        };
      const selectedSsh = sshPool(context.pool.spec);
      if (!selectedSsh.ok) return selectedSsh;
      const wantsGateway =
        gateway && context.pool.spec.providers.some((p) => gateway.types.includes(p.type));
      if (wantsGateway) return gateway.open(context, signal);
      if (selectedSsh.value) return ssh.open(context, signal);
      if (!local)
        return {
          ok: false,
          error: {
            code: "no_sandbox_provider",
            message:
              poolRefusal(context.pool.name, context.pool.spec, sandboxes, {
                devLocal: options.devLocal,
              }) ?? "no sandbox provider",
          },
        };
      const forwarder = await keySwapForwarder(context.modelProxyUrl, context.runToken);
      let closed = false;
      return {
        ok: true,
        value: {
          sandboxes: {
            local: { provider: local, env, reach: "loopback", modelProxyUrl: forwarder.url },
          },
          modelProxyUrl: forwarder.url,
          async close() {
            if (closed) return;
            closed = true;
            await forwarder.close();
          },
        },
      };
    },
    async close() {
      await Promise.all([gateway?.close?.(), ssh.close?.()]);
    },
    ...(gateway?.useMcp ? { useMcp: (mcp: SandboxMcp) => gateway.useMcp?.(mcp) } : {}),
  };
  return sandboxes;
}
