import { createConnection } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAppFromManifest } from "../src/index.ts";
import { listenLoopback } from "../src/loopback.ts";
import { unescapeHtml } from "../src/testing/browser.ts";
import { type FakeGitHub, startFakeGitHub, visitAsOwner } from "../src/testing/index.ts";
import { getWithHost, isClosed, runFlow } from "./support.ts";

let fake: FakeGitHub;
beforeEach(async () => {
  fake = await startFakeGitHub();
});
afterEach(async () => {
  await fake.close();
});

function errorOf(run: Awaited<ReturnType<typeof runFlow>>) {
  if (run.result.ok) throw new Error("expected the flow to fail");
  return run.result.error;
}

describe("createAppFromManifest", () => {
  it("creates an app for a personal account and returns its credentials", async () => {
    const run = await runFlow(fake);
    if (!run.result.ok) throw new Error(run.result.error.message);
    const { credentials, installUrl } = run.result.value;
    const app = fake.apps[0];
    if (app === undefined) throw new Error("no app registered");

    expect(credentials).toMatchObject({
      host: new URL(fake.origin).host,
      id: app.id,
      slug: app.slug,
      clientId: app.clientId,
      owner: { login: "test-owner", type: "User" },
      installationId: null,
    });
    expect(credentials.name).toMatch(/^agentrail-factory-[0-9a-f]{8}$/);
    expect(credentials.privateKey.expose()).toBe(app.pem);
    expect(credentials.clientSecret.expose()).toBe(app.clientSecret);
    expect(credentials.webhookSecret).toBeNull();
    expect(installUrl).toBe(`${fake.origin}/apps/${app.slug}/installations/new`);

    // What the browser saw.
    const visit = run.visit?.ok ? run.visit.value : undefined;
    if (visit === undefined) throw new Error("the owner's visit failed");
    const port = new URL(run.startUrl ?? "").port;
    expect(new URL(run.startUrl ?? "").hostname).toBe("127.0.0.1");
    expect(visit.formAction).toMatch(
      new RegExp(`^${fake.origin}/settings/apps/new\\?state=[A-Za-z0-9_-]{43}$`),
    );
    expect(visit.manifest.redirect_url).toBe(`http://127.0.0.1:${port}/callback`);
    expect(visit.manifest.public).toBe(false);
    const csp = visit.startHeaders.get("content-security-policy") ?? "";
    expect(csp).toContain(`form-action ${fake.origin}`);
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9_-]+'/);
    expect(visit.startHeaders.get("cache-control")).toBe("no-store");
    expect(visit.startPage).toContain('<script nonce="');
    expect(visit.callback.status).toBe(200);
    expect(visit.callbackPage).toContain(installUrl);
    expect(fake.formPosts[0]?.state).toBe(new URL(visit.formAction).searchParams.get("state"));
    expect(fake.conversions).toHaveLength(1);

    expect(await isClosed(run.startUrl ?? "")).toBe(true);
  });

  it("posts to the organization URL for an organization owner", async () => {
    const run = await runFlow(fake, { owner: { kind: "organization", org: "acme-co" } });
    if (!run.result.ok) throw new Error(run.result.error.message);
    expect(fake.formPosts[0]?.path).toBe("/organizations/acme-co/settings/apps/new");
    expect(run.result.value.credentials.owner).toEqual({ login: "acme-co", type: "Organization" });
  });

  it("returns a webhook secret when a webhook is configured", async () => {
    const run = await runFlow(fake, {
      manifest: { preset: "1b", webhook: { url: "https://factory.example.com/hook" } },
    });
    if (!run.result.ok) throw new Error(run.result.error.message);
    expect(run.result.value.credentials.webhookSecret?.expose()).toMatch(/^test-webhook-secret-/);
    expect(run.result.value.credentials.events).toContain("pull_request_review");
    expect(run.result.value.credentials.permissions.contents).toBe("write");
  });

  it("refuses a callback whose state does not match, without exchanging the code", async () => {
    fake.behaviour.redirectState = "tamper";
    const run = await runFlow(fake);
    expect(errorOf(run).code).toBe("state_mismatch");
    expect(run.visit?.ok && run.visit.value.callback.status).toBe(400);
    expect(fake.conversions).toHaveLength(0);
    expect(await isClosed(run.startUrl ?? "")).toBe(true);
  });

  it("refuses a callback with no state", async () => {
    fake.behaviour.redirectState = "omit";
    const run = await runFlow(fake);
    expect(errorOf(run).code).toBe("missing_state");
    expect(fake.conversions).toHaveLength(0);
    expect(await isClosed(run.startUrl ?? "")).toBe(true);
  });

  it("refuses a callback with no code", async () => {
    fake.behaviour.redirectCode = "omit";
    const run = await runFlow(fake);
    expect(errorOf(run).code).toBe("missing_code");
    expect(await isClosed(run.startUrl ?? "")).toBe(true);
  });

  it("reports GitHub's error answers to the code exchange", async () => {
    for (const status of [404, 422, 500]) {
      fake.behaviour.conversionStatus = status;
      fake.behaviour.conversionMessage = `fake ${status}`;
      const run = await runFlow(fake);
      const error = errorOf(run);
      expect(error.code).toBe("github_error");
      expect(error.status).toBe(status);
      expect(error.message).toContain(`HTTP ${status}`);
      // The forge's own text stays out: it can quote the code back (P1-R1a APP-01).
      expect(error.message).not.toContain(`fake ${status}`);
      if (status === 404) expect(error.message).toContain("expired");
      expect(run.visit?.ok && run.visit.value.callback.status).toBe(502);
      expect(await isClosed(run.startUrl ?? "")).toBe(true);
    }
  });

  it("rejects a 201 answer that lacks the private key", async () => {
    fake.behaviour.conversionBody = {
      id: 1,
      slug: "x",
      client_id: "c",
      client_secret: "s",
      owner: { login: "o" },
    };
    const run = await runFlow(fake);
    expect(errorOf(run)).toMatchObject({ code: "invalid_response" });
    expect(errorOf(run).message).toContain('"pem"');
  });

  it("times out cleanly when nobody comes back from GitHub", async () => {
    const run = await runFlow(fake, { timeoutMs: 50 }, null);
    expect(errorOf(run).code).toBe("timeout");
    expect(run.startUrl).toBeDefined();
    expect(await isClosed(run.startUrl ?? "")).toBe(true);
  });

  it("times out the code exchange separately", async () => {
    fake.behaviour.conversionDelayMs = 1000;
    const run = await runFlow(fake, { exchangeTimeoutMs: 50 });
    expect(errorOf(run).code).toBe("timeout");
    expect(await isClosed(run.startUrl ?? "")).toBe(true);
  });

  it("stops when the caller aborts, and never starts when already aborted", async () => {
    const controller = new AbortController();
    const run = await runFlow(fake, { signal: controller.signal }, async (url) => {
      controller.abort();
      return visitAsOwner(url);
    });
    expect(errorOf(run).code).toBe("aborted");
    expect(await isClosed(run.startUrl ?? "")).toBe(true);

    let opened = false;
    const result = await createAppFromManifest({
      owner: { kind: "user" },
      host: fake.host,
      signal: AbortSignal.abort(),
      openBrowser: () => {
        opened = true;
      },
    });
    expect(result.ok ? "ok" : result.error.code).toBe("aborted");
    expect(opened).toBe(false);
  });

  it("reports an unreachable API without quoting the code", async () => {
    const dead = await startFakeGitHub();
    const deadApi = dead.host.apiBaseUrl;
    await dead.close();
    const run = await runFlow(fake, { host: { webBaseUrl: fake.origin, apiBaseUrl: deadApi } });
    const error = errorOf(run);
    expect(error.code).toBe("network_error");
    expect(error.message).not.toMatch(/testcode/);
  });

  it("refuses requests addressed to another host, unknown paths and non-GET methods", async () => {
    const statuses: number[] = [];
    const run = await runFlow(fake, {}, async (url) => {
      statuses.push(await getWithHost(url, "evil.example:80"));
      statuses.push((await fetch(new URL("/elsewhere", url))).status);
      statuses.push((await fetch(url, { method: "POST" })).status);
      statuses.push((await fetch(new URL("/start/wrong-token", url))).status);
      return visitAsOwner(url);
    });
    expect(statuses).toEqual([421, 404, 405, 404]);
    expect(run.result.ok).toBe(true);
  });

  it("serves the callback once: a second one during the exchange gets 409, and none after", async () => {
    fake.behaviour.conversionDelayMs = 200;
    let second = 0;
    const run = await runFlow(fake, {}, async (url) => {
      const visit = visitAsOwner(url);
      await new Promise((resolve) => setTimeout(resolve, 100));
      second = (await fetch(new URL("/callback?code=other&state=other", url))).status;
      return visit;
    });
    if (!run.result.ok) throw new Error(run.result.error.message);
    expect(second).toBe(409);
    expect(fake.conversions).toHaveLength(1);
    expect(await isClosed(new URL("/callback?code=x&state=y", run.startUrl).toString())).toBe(true);
  });

  it("prints the link when no browser opener is given, or when it fails", async () => {
    const lines: string[] = [];
    const pending = createAppFromManifest({
      owner: { kind: "user" },
      host: fake.host,
      print: (line) => lines.push(line),
      openBrowser: () => {
        throw new Error("no browser here");
      },
      timeoutMs: 5000,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const url = lines.find((line) => line.trim().startsWith("http://127.0.0.1:"))?.trim();
    expect(url).toBeDefined();
    await visitAsOwner(url ?? "");
    const result = await pending;
    expect(result.ok).toBe(true);

    const defaultLines: string[] = [];
    const timedOut = await createAppFromManifest({
      owner: { kind: "user" },
      host: fake.host,
      print: (line) => defaultLines.push(line),
      timeoutMs: 20,
    });
    expect(timedOut.ok).toBe(false);
    expect(defaultLines.join("\n")).toMatch(
      /Open this link[\s\S]*http:\/\/127\.0\.0\.1:\d+\/start\//,
    );
  });

  it("rejects bad options before opening a port", async () => {
    const cases = [
      { owner: { kind: "organization" as const, org: "bad/org" } },
      { host: { webBaseUrl: "http://github.example.com", apiBaseUrl: "https://api.example.com" } },
      { manifest: { name: "x".repeat(40) } },
    ];
    for (const extra of cases) {
      let opened = false;
      const result = await createAppFromManifest({
        owner: { kind: "user" },
        host: fake.host,
        openBrowser: () => {
          opened = true;
        },
        ...extra,
      });
      expect(result.ok ? "ok" : result.error.code).toBe("invalid_options");
      expect(opened).toBe(false);
    }
  });

  it("finishes the flow even if the browser disconnects during code exchange", async () => {
    let markExchangeStarted!: () => void;
    const exchangeStarted = new Promise<void>((resolve) => {
      markExchangeStarted = resolve;
    });
    let releaseExchange!: () => void;
    const allowExchange = new Promise<void>((resolve) => {
      releaseExchange = resolve;
    });

    const run = await runFlow(
      fake,
      {
        fetch: async (input, init) => {
          markExchangeStarted();
          await allowExchange;
          return fetch(input, init);
        },
      },
      async (startUrl) => {
        const start = await fetch(startUrl);
        const startPage = await start.text();
        const action = /<form[^>]*\saction="([^"]*)"/.exec(startPage)?.[1];
        const value = /<input type="hidden" name="manifest" value="([^"]*)">/.exec(startPage)?.[1];
        if (action === undefined || value === undefined) throw new Error("missing manifest form");

        const redirectRes = await fetch(unescapeHtml(action), {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ manifest: unescapeHtml(value) }).toString(),
          redirect: "manual",
        });
        const location = redirectRes.headers.get("location");
        if (!location) throw new Error("missing redirect location");
        const callbackUrl = new URL(location);

        const sock = createConnection(Number(callbackUrl.port), "127.0.0.1", () => {
          sock.write(
            `GET ${callbackUrl.pathname}${callbackUrl.search} HTTP/1.1\r\nHost: 127.0.0.1:${callbackUrl.port}\r\n\r\n`,
          );
        });
        sock.on("error", () => {});
        await exchangeStarted;
        await new Promise<void>((resolve) => {
          sock.once("close", () => resolve());
          sock.destroy();
        });
        // Give the server a tick to process the peer disconnect before the exchange finishes.
        await new Promise((resolve) => setTimeout(resolve, 50));
        releaseExchange();
        throw new Error("browser disconnected");
      },
    );

    if (!run.result.ok) throw new Error(run.result.error.message);
    expect(run.result.value.credentials.id).toBe(fake.apps[0]?.id);
    expect(await isClosed(run.startUrl ?? "")).toBe(true);
  });

  it("invokes loopback afterSend once if the client drops before the handler returns", async () => {
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    let releaseHandler!: () => void;
    const allowReturn = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    let afterCalls = 0;
    let markAfter!: () => void;
    const afterDone = new Promise<void>((resolve) => {
      markAfter = resolve;
    });

    const server = await listenLoopback(async () => {
      markEntered();
      await allowReturn;
      return {
        response: new Response("ok"),
        afterSend: () => {
          afterCalls++;
          markAfter();
        },
      };
    });

    try {
      const sock = createConnection(server.port, "127.0.0.1", () => {
        sock.write(`GET /callback HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n\r\n`);
      });
      sock.on("error", () => {});
      await entered;
      await new Promise<void>((resolve) => {
        sock.once("close", () => resolve());
        sock.destroy();
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      releaseHandler();
      await afterDone;
      expect(afterCalls).toBe(1);
    } finally {
      await server.close();
    }
  });
});
