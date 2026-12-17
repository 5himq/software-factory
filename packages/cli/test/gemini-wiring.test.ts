/**
 * The end-to-end wiring that lets Gemini CLI reach a Gemini upstream through the model proxy,
 * the credential lane and the sandbox-side key swap. These three surfaces are separate from the
 * proxy's route table and each refused Gemini traffic on its own until this change.
 *
 * - `workflowModelGrant` with no pinned Gemini model (Gemini CLI runs its own default): the run
 *   token must carry `gemini` in `providers`, or every call comes back 403 before the body is
 *   read.
 * - `keySwapForwarder` inside the sandbox: Gemini CLI sends `x-goog-api-key` (no `x-api-key` and
 *   no `Authorization`), so the forwarder has to accept the placeholder on that header, strip it
 *   from the outbound request, and rewrite it to the run's token.
 * - The credential-lane `handler` on `startModelProxy` (used by `--serve-workers`): the lease
 *   lookup also has to read `x-goog-api-key`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_PROXY_PLACEHOLDER_KEY } from "@agentrail/harness";
import { type CompiledWorkflow, compileFactory, type FactoryDocument } from "@agentrail/workflow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentLoader } from "../src/agent-loader.ts";
import { startModelProxy, workflowModelGrant, workflowModels } from "../src/up-model-proxy.ts";
import { keySwapForwarder } from "../src/up-sandboxes.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sf-p177-gemini-wiring-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function geminiStageWorkflow(): Promise<CompiledWorkflow> {
  const docs: FactoryDocument[] = [
    {
      file: ".factory/factory.yaml",
      data: {
        apiVersion: "factory/v1beta1",
        kind: "Factory",
        metadata: { name: "acme" },
        spec: {
          pools: { default: { providers: [{ type: "docker", isolation: "container" }] } },
          routing: [{ default: "default" }],
          defaults: { runner: "default", harness: "gemini" },
        },
      },
    },
    {
      file: ".factory/runners/default.yaml",
      data: {
        apiVersion: "factory/v1beta1",
        kind: "Runner",
        metadata: { name: "default" },
        spec: { verify_commands: { test: "true" } },
      },
    },
    {
      file: ".factory/workflows/implement.yaml",
      data: {
        apiVersion: "factory/v1beta1",
        kind: "WorkflowTemplate",
        metadata: { name: "acme.implement", version: 1 },
        spec: {
          artifacts: { change: { type: "git/change" } },
          stages: [
            {
              id: "implement",
              kind: "agent",
              agent: "implement",
              permissions: "workspace_write",
              outputs: ["change"],
            },
          ],
        },
      },
    },
  ];
  const compiled = await compileFactory(docs, {
    loadAgent: agentLoader(join(dir, ".factory")),
  });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.error));
  const workflow = compiled.value.workflows[0];
  if (!workflow) throw new Error("no workflow");
  return workflow;
}

describe("workflowModelGrant with an unpinned Gemini stage", () => {
  it("opens the gemini route with a wildcard so the run can call its default model", async () => {
    const workflow = await geminiStageWorkflow();
    const grant = workflowModelGrant(workflow);
    // Gemini CLI's installed default is not pinned, so the grant authorises the whole route.
    // Any model-level restriction has to come from a team policy (which would refuse the wildcard).
    expect(grant.models).toEqual(["gemini/*"]);
    expect(grant.refused).toEqual([]);
    // workflowModels mirrors this for the tokenFor path used by up-executor.
    expect(workflowModels(workflow)).toEqual(["gemini/*"]);
  });

  it("issues a run token that opens the gemini route on the proxy", async () => {
    const workflow = await geminiStageWorkflow();
    const requests: string[] = [];
    const proxy = await startModelProxy({
      env: {
        GEMINI_API_KEY: "test-token-gemini",
        GEMINI_UPSTREAM_URL: "http://gemini.invalid",
      },
      fetch: (async (url) => {
        requests.push(String(url));
        return Response.json({ candidates: [] });
      }) as typeof fetch,
    });
    try {
      const token = await proxy.tokens.tokenFor(
        "r_gemini",
        { max_cost_usd: 1 },
        workflowModels(workflow),
      );
      // The authoritative check: the request reaches the gemini route and is not refused as
      // either "run may not use gemini" or "model not allowed for this run".
      const res = await fetch(
        `${proxy.url}/gemini/v1beta/models/gemini-2.5-flash:generateContent`,
        {
          method: "POST",
          headers: { "x-goog-api-key": token, "content-type": "application/json" },
          body: JSON.stringify({ contents: [{ parts: [{ text: "hi" }] }] }),
        },
      );
      expect(res.status).toBe(200);
      expect(requests).toEqual([
        "http://gemini.invalid/v1beta/models/gemini-2.5-flash:generateContent",
      ]);
    } finally {
      await proxy.close();
    }
  });
});

describe("keySwapForwarder with x-goog-api-key", () => {
  it("accepts the placeholder key on x-goog-api-key and rewrites it to the run token", async () => {
    const seen: { url: string; headers: Record<string, string> } = { url: "", headers: {} };
    const upstreamUrl = "http://127.0.0.1:0";
    // Build a tiny proxy in place of the model proxy that records what reaches it.
    const { serveProxy } = await import("@agentrail/model-proxy");
    const upstream = await serveProxy(
      async (req) => {
        const h: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          h[k] = v;
        });
        seen.url = new URL(req.url).pathname;
        seen.headers = h;
        return Response.json({ ok: true });
      },
      { port: 0 },
    );
    try {
      const token = "sfrun_test-token-run-01";
      const forwarder = await keySwapForwarder(upstream.url, token);
      try {
        const res = await fetch(`${forwarder.url}/v1beta/models/gemini-2.5-flash:generateContent`, {
          method: "POST",
          headers: {
            "x-goog-api-key": MODEL_PROXY_PLACEHOLDER_KEY,
            "content-type": "application/json",
          },
          body: JSON.stringify({ contents: [] }),
        });
        expect(res.status).toBe(200);
        // The upstream saw the run token on x-goog-api-key — the placeholder never reached it.
        expect(seen.headers["x-goog-api-key"]).toBe(token);
        expect(seen.headers["x-goog-api-key"]).not.toBe(MODEL_PROXY_PLACEHOLDER_KEY);
      } finally {
        await forwarder.close();
      }
    } finally {
      await upstream.close();
    }
    void upstreamUrl;
  });

  it("still refuses any value other than the placeholder on x-goog-api-key", async () => {
    const { serveProxy } = await import("@agentrail/model-proxy");
    const upstream = await serveProxy(async () => Response.json({ ok: true }), { port: 0 });
    try {
      const forwarder = await keySwapForwarder(upstream.url, "sfrun_test-token-run-02");
      try {
        const res = await fetch(`${forwarder.url}/v1beta/models/x:generateContent`, {
          method: "POST",
          headers: {
            "x-goog-api-key": "not-the-placeholder",
            "content-type": "application/json",
          },
          body: "{}",
        });
        expect(res.status).toBe(401);
      } finally {
        await forwarder.close();
      }
    } finally {
      await upstream.close();
    }
  });
});
