import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileFactory, devIssueToPrTemplate } from "@agentrail/workflow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EFFECTOR_SHAPES } from "../src/up-agents-effectors.ts";
import { parseUpArgs } from "../src/up-args.ts";
import {
  bindForgeDirectory,
  connectGitLab,
  type ForgeFetch,
  GITLAB_EFFECTOR_SHAPES,
  gitLabEffectors,
  gitLabGitAuth,
  gitLabRepoResolver,
  readForgeDirectoryBinding,
  trustedInstanceFetch,
} from "../src/up-forge.ts";

const TOKEN = "test-token-gitlab";
const ORIGIN = "https://gitlab.example";
const TIP = "a".repeat(40);

/** Recorded GitLab API answers by path; every request is kept. */
function fakeGitLab(routes: Record<string, unknown>) {
  const calls: { url: string; token: string | null }[] = [];
  const fetch: ForgeFetch = async (url, init) => {
    calls.push({ url: url.href, token: new Headers(init.headers).get("PRIVATE-TOKEN") });
    const path = url.pathname.replace(/^\/api\/v4\//, "");
    const body = routes[path];
    return body === undefined
      ? new Response("{}", { status: 404 })
      : new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  return { fetch, calls };
}

const recorded = {
  user: { id: 7, username: "factory-bot" },
  "projects/acme%2Ftools": { id: 42, path_with_namespace: "acme/tools", default_branch: "main" },
  "projects/42": { id: 42, path_with_namespace: "acme/tools", default_branch: "main" },
  "projects/42/repository/branches/main": { name: "main", commit: { id: TIP } },
};

const connect = (routes: Record<string, unknown> = recorded) => {
  const fake = fakeGitLab(routes);
  return {
    fake,
    forge: connectGitLab({
      origin: ORIGIN,
      repo: "acme/tools",
      token: TOKEN,
      fetch: fake.fetch,
      signal: AbortSignal.timeout(5_000),
    }),
  };
};

describe("factory up --forge gitlab arguments", () => {
  it("parses --forge gitlab with one repository and an optional instance", () => {
    expect(parseUpArgs(["--agents", "--forge", "gitlab", "--repo", "acme/tools"])).toMatchObject({
      ok: true,
      args: { agents: true, forge: "gitlab", repos: ["acme/tools"] },
    });
    expect(
      parseUpArgs([
        "--agents",
        "--forge=gitlab",
        "--forge-url",
        "https://gitlab.example/",
        "--repo",
        "acme/tools",
      ]),
    ).toMatchObject({ ok: true, args: { forge: "gitlab", forgeUrl: "https://gitlab.example" } });
  });

  it("refuses combinations that would mix in GitHub or need more than one project", () => {
    for (const bad of [
      ["--forge", "gitlab", "--repo", "a/b"],
      ["--agents", "--forge", "github", "--repo", "a/b"],
      ["--agents", "--forge", "gitlab"],
      ["--agents", "--forge", "gitlab", "--repo", "a/b", "--repo", "a/c"],
      ["--agents", "--forge", "gitlab", "--repo", "a/b", "--github-token"],
      ["--agents", "--forge", "gitlab", "--repo", "a/b", "--app", "x"],
      ["--agents", "--forge", "gitlab", "--repo", "a/b", "--verify"],
      ["--agents", "--forge", "gitlab", "--local"],
      ["--agents", "--forge-url", "https://gitlab.example", "--repo", "a/b"],
      ["--agents", "--forge", "gitlab", "--forge-url", "http://gitlab.example", "--repo", "a/b"],
      ["--agents", "--forge", "gitlab", "--forge-url", "https://gitlab.example/x", "--repo", "a/b"],
    ])
      expect(parseUpArgs(bad), bad.join(" ")).toMatchObject({ ok: false });
  });
});

describe("connectGitLab", () => {
  it("binds the project and acts as the token's user", async () => {
    const { fake, forge } = connect();
    const gitlab = await forge;
    expect(gitlab.binding).toMatchObject({ origin: ORIGIN, repoId: "42", repo: "acme/tools" });
    expect(gitlab.identity).toEqual({
      kind: "gitlab",
      origin: ORIGIN,
      userId: "7",
      login: "factory-bot",
    });
    expect(gitlab.bot).toMatchObject({
      login: "factory-bot",
      git: { name: "factory-bot", email: "7-factory-bot@users.noreply.gitlab.example" },
    });
    expect(fake.calls.map((c) => c.url)).toEqual([
      `${ORIGIN}/api/v4/user`,
      `${ORIGIN}/api/v4/projects/acme%2Ftools`,
    ]);
    expect(fake.calls.every((c) => c.token === TOKEN)).toBe(true);
  });

  it("derives the commit email's domain from the hostname, without the HTTPS port", async () => {
    const gitlab = await connect().forge;
    const withPort = await connectGitLab({
      origin: "https://gitlab.example:8443",
      repo: "acme/tools",
      token: TOKEN,
      fetch: (await connect()).fake.fetch,
      signal: AbortSignal.timeout(5_000),
    });
    expect(withPort.host).toBe("gitlab.example:8443");
    expect(withPort.bot.git.email).toBe("7-factory-bot@users.noreply.gitlab.example");
    expect((await gitlab).bot.git.email).toBe("7-factory-bot@users.noreply.gitlab.example");
  });

  it("refuses a different project or an unreadable API", async () => {
    await expect(
      connect({ ...recorded, "projects/acme%2Ftools": { id: 9, path_with_namespace: "other/x" } })
        .forge,
    ).rejects.toThrow(/different project/);
    await expect(connect({}).forge).rejects.toThrow(/HTTP 404/);
  });

  it("keeps a non-JSON body, and the token it may embed, out of the startup error", async () => {
    // The parser's message quotes the body it failed on, so an operator-pointed instance that
    // answers 200 with a page embedding the token would otherwise leak it into the error.
    const html = async (): Promise<Response> =>
      new Response(`<p>${TOKEN}</p>`, { headers: { "content-type": "text/html" } });
    const forge = connectGitLab({
      origin: ORIGIN,
      repo: "acme/tools",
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
    expect(failure?.message).toBe("GitLab user: HTTP 200 with a non-JSON body");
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
    const forge = connectGitLab({
      origin: ORIGIN,
      repo: "acme/tools",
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
    expect(failure?.message).toBe("GitLab user: the token is not a valid header value");
    expect(failure?.message).not.toContain(TOKEN);
    expect(requested).toBe(false);
  });
});

describe("GitLab effectors, git and repository", () => {
  it("names GitLab's effectors and keeps the merge behind approval", () => {
    const shapes = Object.fromEntries(GITLAB_EFFECTOR_SHAPES.map((s) => [s.name, s]));
    expect(Object.keys(shapes).sort()).toEqual([
      "gitlab.comment",
      "gitlab.mark_ready",
      "gitlab.merge_merge_request",
      "gitlab.open_merge_request",
      "gitlab.revert",
    ]);
    expect(shapes["gitlab.merge_merge_request"]?.requiresApproval).toBe(true);
    expect(GITLAB_EFFECTOR_SHAPES.every((s) => s.guarantee !== undefined)).toBe(true);
  });

  it("builds the bound project's effectors under the same names", async () => {
    const names = gitLabEffectors(await connect().forge).map((e) => e.name);
    expect(names.sort()).toEqual(GITLAB_EFFECTOR_SHAPES.map((s) => s.name).sort());
  });

  it("compiles a workflow on GitLab's effectors only when they are registered", async () => {
    const template = JSON.parse(
      JSON.stringify(devIssueToPrTemplate())
        .replaceAll("github.open_pull_request", "gitlab.open_merge_request")
        .replaceAll("github.merge_pull_request", "gitlab.merge_merge_request"),
    );
    template.metadata.name = "acme.issue-to-mr";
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
      { file: ".factory/workflows/issue-to-mr.yaml", data: template },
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
    const gitlab = GITLAB_EFFECTOR_SHAPES.map((e) => e.name);
    const without = await compileFactory(docs, { loadAgent, effectors: github });
    expect(without.ok).toBe(false);
    expect(JSON.stringify(without.ok ? [] : without.error)).toContain("gitlab.open_merge_request");
    expect(
      await compileFactory(docs, { loadAgent, effectors: [...github, ...gitlab] }),
    ).toMatchObject({ ok: true });
  });

  it("authenticates git to the GitLab instance only", async () => {
    const auth = gitLabGitAuth({ origin: ORIGIN, token: TOKEN });
    const signal = AbortSignal.timeout(1_000);
    expect(await auth(new URL(`${ORIGIN}/acme/tools.git`), signal)).toEqual({
      authorization: `Basic ${btoa(`oauth2:${TOKEN}`)}`,
    });
    expect(await auth(new URL("https://github.com/acme/tools.git"), signal)).toBeUndefined();
  });

  it("resolves the configured project's default branch and tip, and nothing else", async () => {
    const resolve = gitLabRepoResolver(await connect().forge);
    const signal = AbortSignal.timeout(5_000);
    expect(await resolve("acme/tools", signal)).toEqual({
      ok: true,
      value: { cloneUrl: `${ORIGIN}/acme/tools.git`, baseRef: "main", baseSha: TIP },
    });
    expect(await resolve("acme/other", signal)).toMatchObject({
      ok: false,
      error: { code: "repo_unreadable" },
    });
    // A case variant is refused too: the git proxy and the effectors compare exactly, so it
    // would resolve and then fail at the git session or the effect.
    expect(await resolve("Acme/tools", signal)).toMatchObject({
      ok: false,
      error: { code: "repo_unreadable", message: expect.stringContaining("acme/tools") },
    });
  });

  it("resolves by the project's id and refuses a renamed project, not a foreign clone URL", async () => {
    // The project is bound by its id (42), but its path must stay the one startup bound: the
    // git proxy checks the clone URL against the work item's recorded slug, so a rename is
    // refused with the restart that rebinds it, instead of an unusable clone URL.
    const renamed = {
      ...recorded,
      "projects/42": { id: 42, path_with_namespace: "acme/renamed", default_branch: "main" },
    };
    const resolve = gitLabRepoResolver(await connect(renamed).forge);
    expect(await resolve("acme/tools", AbortSignal.timeout(5_000))).toMatchObject({
      ok: false,
      error: {
        code: "repo_unreadable",
        message: expect.stringContaining(
          "restart with --repo acme/renamed and a fresh --state-dir",
        ),
      },
    });
  });
  it("refuses a provider-side case-only rename, not only a renamed path", async () => {
    // The instance recases the project (acme/tools -> Acme/Tools) without moving it. The
    // recorded work names the old path and the git proxy compares exactly, so the resolver
    // refuses the case-only change like any other rename, with the restart that rebinds it.
    const recased = {
      ...recorded,
      "projects/42": { id: 42, path_with_namespace: "Acme/Tools", default_branch: "main" },
    };
    const resolve = gitLabRepoResolver(await connect(recased).forge);
    expect(await resolve("acme/tools", AbortSignal.timeout(5_000))).toMatchObject({
      ok: false,
      error: {
        code: "repo_unreadable",
        message: expect.stringContaining("restart with --repo Acme/Tools and a fresh --state-dir"),
      },
    });
  });
});

describe("the explicitly configured instance's fetch", () => {
  it("reaches only the configured origin, with redirects refused", async () => {
    const fetcher = vi.fn<(input: string | URL, init?: RequestInit) => Promise<Response>>();
    const fetch = trustedInstanceFetch("https://gitlab.example:8443/", fetcher);
    const url = new URL("https://gitlab.example:8443/api/v4/user");
    const init: RequestInit = { headers: { "PRIVATE-TOKEN": TOKEN } };
    await fetch(url, init);
    expect(fetcher).toHaveBeenCalledWith(url, {
      headers: { "PRIVATE-TOKEN": TOKEN },
      redirect: "error",
    });
    await expect(fetch(new URL("https://gitlab.example/api/v4/user"), init)).rejects.toThrow(
      /only the configured/,
    );
    await expect(fetch(new URL("https://other.example/api/v4/user"), init)).rejects.toThrow(
      /only the configured/,
    );
  });
});

describe("a state directory keeps its forge", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });
  const dir = async () => {
    const d = await mkdtemp(join(tmpdir(), "sf-forge-binding-"));
    dirs.push(d);
    return d;
  };
  const binding = {
    kind: "gitlab",
    origin: ORIGIN,
    repo: "acme/tools",
    repoId: "42",
  };

  it("records the binding and keeps it across restarts", async () => {
    const state = await dir();
    await bindForgeDirectory({ stateDir: state, ...binding });
    expect(await readForgeDirectoryBinding(state)).toEqual(binding);
    // The same forge again (a restart) keeps the binding.
    await bindForgeDirectory({ stateDir: state, ...binding });
    expect(await readForgeDirectoryBinding(state)).toEqual(binding);
  });

  it("refuses to resume the directory's work against a different forge or project", async () => {
    const state = await dir();
    await bindForgeDirectory({ stateDir: state, ...binding });
    await expect(
      bindForgeDirectory({ stateDir: state, ...binding, repo: "acme/other", repoId: "43" }),
    ).rejects.toThrow(/bound to gitlab acme\/tools/);
    await expect(
      bindForgeDirectory({
        stateDir: state,
        ...binding,
        kind: "forgejo",
        origin: "https://forgejo.example",
      }),
    ).rejects.toThrow(/bound to gitlab/);
  });

  it("names a rename of the same project, whose recorded work keeps the old path", async () => {
    const state = await dir();
    await bindForgeDirectory({ stateDir: state, ...binding });
    // Same forge, origin and project id, a new path: the message says it is a rename, with the
    // remedy, not "another forge".
    await expect(
      bindForgeDirectory({ stateDir: state, ...binding, repo: "acme/renamed" }),
    ).rejects.toThrow(/was renamed.*acme\/tools.*acme\/renamed.*fresh --state-dir/s);
  });

  it("writes a first binding only on a store without history", async () => {
    const state = await dir();
    await expect(
      bindForgeDirectory({ stateDir: state, ...binding, hasHistory: async () => true }),
    ).rejects.toThrow(/already has work from another mode/);
    expect(await readForgeDirectoryBinding(state)).toBeUndefined();
    await bindForgeDirectory({ stateDir: state, ...binding, hasHistory: async () => false });
    expect(await readForgeDirectoryBinding(state)).toEqual(binding);
  });

  it("accepts a hand-edited binding with reordered keys, and refuses a case-only change", async () => {
    const state = await dir();
    // The writer emits kind, origin, repo, repoId; a hand edit that reorders them is still the
    // same binding, and the comparison is by fields, not serialized text.
    await writeFile(
      join(state, "forge.json"),
      `${JSON.stringify({ repoId: "42", repo: "acme/tools", origin: ORIGIN, kind: "gitlab" })}\n`,
    );
    await expect(bindForgeDirectory({ stateDir: state, ...binding })).resolves.toBeUndefined();
    expect(await readForgeDirectoryBinding(state)).toMatchObject({ repoId: "42" });
    // A case-only change of the project's path is still a change of the recorded identity.
    await expect(
      bindForgeDirectory({ stateDir: state, ...binding, repo: "Acme/Tools" }),
    ).rejects.toThrow(/bound to gitlab acme\/tools/);
  });

  it("reads an absent binding as undefined", async () => {
    expect(await readForgeDirectoryBinding(await dir())).toBeUndefined();
  });

  it("names the missing field of a malformed binding instead of failing on it", async () => {
    const state = await dir();
    await writeFile(join(state, "forge.json"), "{}\n");
    await expect(readForgeDirectoryBinding(state)).rejects.toThrow("the forge binding has no kind");
    await writeFile(
      join(state, "forge.json"),
      `${JSON.stringify({ kind: "gitlab", origin: ORIGIN, repoId: "42" })}\n`,
    );
    await expect(readForgeDirectoryBinding(state)).rejects.toThrow("the forge binding has no repo");
  });
});
