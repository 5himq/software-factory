import { compileFactory, devIssueToPrTemplate, isForgeEffect } from "@agentrail/workflow";
import { describe, expect, it } from "vitest";
import { EFFECTOR_SHAPES } from "../src/up-agents-effectors.ts";
import { parseUpArgs } from "../src/up-args.ts";
import {
  connectForge,
  FORGE_TOKEN_ENV,
  type ForgeFetch,
  forgeEffectorShapes,
  forgeEffectors,
  forgeGitAuth,
  forgeRepoResolver,
} from "../src/up-forge.ts";

const TOKEN = "test-token-forgejo";
const ORIGIN = "https://forgejo.example";
const TIP = "b".repeat(40);

/** Recorded Forgejo API answers by path; every request is kept. */
function fakeForgejo(routes: Record<string, unknown>) {
  const calls: { url: string; authorization: string | null }[] = [];
  const fetch: ForgeFetch = async (url, init) => {
    calls.push({ url: url.href, authorization: new Headers(init.headers).get("authorization") });
    const body = routes[url.pathname.replace(/^\/api\/v1\//, "")];
    return body === undefined
      ? new Response("{}", { status: 404 })
      : new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  return { fetch, calls };
}

const recorded = {
  user: { id: 6, login: "factory-bot" },
  "repos/acme/widget": { id: 17, full_name: "acme/widget", default_branch: "main" },
  "repos/acme/widget/branches/main": { name: "main", commit: { id: TIP } },
};

const connect = (routes: Record<string, unknown> = recorded) => {
  const fake = fakeForgejo(routes);
  return {
    fake,
    forge: connectForge("forgejo", {
      origin: ORIGIN,
      repo: "acme/widget",
      token: TOKEN,
      fetch: fake.fetch,
      signal: AbortSignal.timeout(5_000),
    }),
  };
};

describe("factory up --forge forgejo arguments", () => {
  it("parses --forge forgejo with its instance and one repository", () => {
    expect(
      parseUpArgs([
        "--agents",
        "--forge",
        "forgejo",
        "--forge-url",
        ORIGIN,
        "--repo",
        "acme/widget",
      ]),
    ).toMatchObject({
      ok: true,
      args: { forge: "forgejo", forgeUrl: ORIGIN, repos: ["acme/widget"] },
    });
    expect(FORGE_TOKEN_ENV.forgejo).toBe("FORGEJO_TOKEN");
  });

  it("needs the instance, since Forgejo has no default", () => {
    expect(parseUpArgs(["--agents", "--forge", "forgejo", "--repo", "a/b"])).toMatchObject({
      ok: false,
      message: "--forge forgejo needs --forge-url",
    });
    expect(
      parseUpArgs([
        "--agents",
        "--forge",
        "forgejo",
        "--forge-url",
        ORIGIN,
        "--repo",
        "a/b",
        "--app",
        "x",
      ]),
    ).toMatchObject({ ok: false, message: expect.stringContaining("FORGEJO_TOKEN") });
  });
});

describe("connectForge for Forgejo", () => {
  it("binds the repository and acts as the token's user", async () => {
    const { fake, forge } = connect();
    const forgejo = await forge;
    expect(forgejo.kind).toBe("forgejo");
    expect(forgejo.binding).toMatchObject({ origin: ORIGIN, repoId: "17", repo: "acme/widget" });
    expect(forgejo.identity).toEqual({
      kind: "forgejo",
      origin: ORIGIN,
      userId: "6",
      login: "factory-bot",
    });
    expect(forgejo.bot.git.email).toBe("factory-bot@noreply.forgejo.example");
    expect(fake.calls.map((c) => c.url)).toEqual([
      `${ORIGIN}/api/v1/user`,
      `${ORIGIN}/api/v1/repos/acme/widget`,
    ]);
    expect(fake.calls.every((c) => c.authorization === `token ${TOKEN}`)).toBe(true);
  });

  it("refuses a different repository or an unreadable API", async () => {
    await expect(
      connect({ ...recorded, "repos/acme/widget": { id: 3, full_name: "other/x" } }).forge,
    ).rejects.toThrow(/different repository/);
    await expect(connect({}).forge).rejects.toThrow(/HTTP 404/);
  });

  it("keeps a non-JSON body, and the token it may embed, out of the startup error", async () => {
    // The parser's message quotes the body it failed on, so an operator-pointed instance that
    // answers 200 with a page embedding the token would otherwise leak it into the error.
    const html = async (): Promise<Response> =>
      new Response(`<p>${TOKEN}</p>`, { headers: { "content-type": "text/html" } });
    const forge = connectForge("forgejo", {
      origin: ORIGIN,
      repo: "acme/widget",
      token: TOKEN,
      fetch: html,
      signal: AbortSignal.timeout(5_000),
    });
    let failure: Error | undefined;
    try {
      await forge;
    } catch (error) {
      failure = error as Error;
    }
    expect(failure?.message).toBe("Forgejo user: HTTP 200 with a non-JSON body");
    expect(failure?.message).not.toContain(TOKEN);
  });

  it("refuses a token that cannot travel as a header value, before any request", async () => {
    // The transport quotes the offending value in its rejection, after trimming trailing
    // whitespace, so a pasted token with an internal line break would otherwise land, in
    // full, in the startup error. It is refused before a request is made (#94).
    const pasted = `${TOKEN}\n${TOKEN}\n`;
    let requested = false;
    const transport: ForgeFetch = async () => {
      requested = true;
      return new Response("{}");
    };
    const forge = connectForge("forgejo", {
      origin: ORIGIN,
      repo: "acme/widget",
      token: pasted,
      fetch: transport,
      signal: AbortSignal.timeout(5_000),
    });
    let failure: Error | undefined;
    try {
      await forge;
    } catch (error) {
      failure = error as Error;
    }
    expect(failure?.message).toBe("Forgejo user: the token is not a valid header value");
    expect(failure?.message).not.toContain(TOKEN);
    expect(requested).toBe(false);
  });

  it("derives the commit email's domain from the hostname, without the HTTPS port", async () => {
    const forgejo = await connectForge("forgejo", {
      origin: "https://forgejo.example:8443",
      repo: "acme/widget",
      token: TOKEN,
      fetch: connect().fake.fetch,
      signal: AbortSignal.timeout(5_000),
    });
    expect(forgejo.host).toBe("forgejo.example:8443");
    expect(forgejo.bot.git.email).toBe("factory-bot@noreply.forgejo.example");
  });
});

describe("Forgejo effectors, git and repository", () => {
  it("names Forgejo's effectors, which the engine recognises, with the merge behind approval", () => {
    const shapes = Object.fromEntries(forgeEffectorShapes("forgejo").map((s) => [s.name, s]));
    expect(Object.keys(shapes)).toEqual(
      expect.arrayContaining([
        "forgejo.open_pull_request",
        "forgejo.merge_pull_request",
        "forgejo.comment",
        "forgejo.revert",
      ]),
    );
    expect(shapes["forgejo.merge_pull_request"]?.requiresApproval).toBe(true);
    expect(isForgeEffect("forgejo.open_pull_request", "open_change")).toBe(true);
    expect(isForgeEffect("forgejo.merge_pull_request", "merge_change")).toBe(true);
  });

  it("builds the bound repository's effectors under the same names", async () => {
    const names = forgeEffectors(await connect().forge).map((e) => e.name);
    expect(names.sort()).toEqual(
      forgeEffectorShapes("forgejo")
        .map((s) => s.name)
        .sort(),
    );
  });

  it("compiles a workflow on Forgejo's effectors only when they are registered", async () => {
    const template = JSON.parse(
      JSON.stringify(devIssueToPrTemplate()).replace(
        /github\.(open|merge)_pull_request/g,
        "forgejo.$1_pull_request",
      ),
    );
    template.metadata.name = "acme.issue-to-pr-forgejo";
    const docs = [
      {
        file: ".factory/factory.yaml",
        data: {
          apiVersion: "factory/v1beta1",
          kind: "Factory",
          metadata: { name: "acme" },
          spec: {
            pools: { local: { providers: [{ type: "docker", isolation: "container" }] } },
            routing: [{ default: "local" }],
            defaults: { runner: "default", harness: "claude-code" },
          },
        },
      },
      {
        file: ".factory/runners/default.yaml",
        data: {
          apiVersion: "factory/v1beta1",
          kind: "Runner",
          metadata: { name: "default" },
          spec: { environment: { image: "node:24" }, verify_commands: { test: "bun test" } },
        },
      },
      { file: ".factory/workflows/issue-to-pr-forgejo.yaml", data: template },
    ];
    const loadAgent = (name: string) => ({
      ok: true as const,
      value: {
        meta: { name, description: name },
        instructions: name,
        digest: `sha256:${"0".repeat(64)}`,
      },
    });
    const github = EFFECTOR_SHAPES.map((e) => e.name);
    const forgejo = forgeEffectorShapes("forgejo").map((e) => e.name);
    const without = await compileFactory(docs, { loadAgent, effectors: github });
    expect(JSON.stringify(without.ok ? [] : without.error)).toContain("forgejo.open_pull_request");
    expect(
      await compileFactory(docs, { loadAgent, effectors: [...github, ...forgejo] }),
    ).toMatchObject({ ok: true });
  });

  it("authenticates git to the Forgejo instance only, as the token's user", async () => {
    const auth = forgeGitAuth(await connect().forge);
    const signal = AbortSignal.timeout(1_000);
    expect(await auth(new URL(`${ORIGIN}/acme/widget.git`), signal)).toEqual({
      authorization: `Basic ${btoa(`factory-bot:${TOKEN}`)}`,
    });
    expect(await auth(new URL("https://github.com/acme/widget.git"), signal)).toBeUndefined();
  });

  it("resolves the configured repository's default branch and tip, and nothing else", async () => {
    const resolve = forgeRepoResolver(await connect().forge);
    const signal = AbortSignal.timeout(5_000);
    expect(await resolve("acme/widget", signal)).toEqual({
      ok: true,
      value: { cloneUrl: `${ORIGIN}/acme/widget.git`, baseRef: "main", baseSha: TIP },
    });
    expect(await resolve("acme/other", signal)).toMatchObject({
      ok: false,
      error: { code: "repo_unreadable" },
    });
    // A case variant is refused too: the git proxy and the effectors compare exactly, so it
    // would resolve and then fail at the git session or the effect.
    expect(await resolve("Acme/widget", signal)).toMatchObject({
      ok: false,
      error: { code: "repo_unreadable", message: expect.stringContaining("acme/widget") },
    });
  });

  it("refuses a replacement at the configured path, and a rename, keeping the bound clone URL", async () => {
    // The routes stay mutable: the repository is one thing at startup and another later.
    const routes = { ...recorded };
    const resolve = forgeRepoResolver(await connect(routes).forge);
    // A different repository (id 99) now sits at the configured path: the id verified at
    // startup is the identity the git handoff keeps, so the replacement is refused.
    routes["repos/acme/widget"] = { id: 99, full_name: "acme/widget", default_branch: "main" };
    expect(await resolve("acme/widget", AbortSignal.timeout(5_000))).toMatchObject({
      ok: false,
      error: { code: "repo_unreadable", message: expect.stringContaining("no longer id 17") },
    });
    // A rename of the same repository (id 17) is refused with the restart that rebinds it:
    // work items record the startup path, and the git proxy checks the clone URL against it.
    routes["repos/acme/widget"] = { id: 17, full_name: "acme/renamed", default_branch: "main" };
    expect(await resolve("acme/widget", AbortSignal.timeout(5_000))).toMatchObject({
      ok: false,
      error: {
        code: "repo_unreadable",
        message: expect.stringContaining(
          "restart with --repo acme/renamed and a fresh --state-dir",
        ),
      },
    });
    // A case-only rename (acme/widget -> Acme/Widget) is still a rename: the recorded work
    // names the old path and the git proxy compares exactly, so the resolver refuses the
    // instance's new casing with the same restart, instead of adopting it.
    routes["repos/acme/widget"] = { id: 17, full_name: "Acme/Widget", default_branch: "main" };
    expect(await resolve("acme/widget", AbortSignal.timeout(5_000))).toMatchObject({
      ok: false,
      error: {
        code: "repo_unreadable",
        message: expect.stringContaining("restart with --repo Acme/Widget and a fresh --state-dir"),
      },
    });
  });
});
