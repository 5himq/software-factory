import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  API_ROUTES,
  type PruneResourcesResponse,
  type QuickCommandsResponse,
  type ResourcesResponse,
} from "@agentrail/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { memorySource } from "../src/source.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, args: string[]) {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdio: "pipe",
  });
}

function makeFixtureRepo() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "sf-res-routes-")));
  tempDirs.push(base);
  const repo = join(base, "repo");
  mkdirSync(join(repo, ".factory", "runners"), { recursive: true });
  mkdirSync(join(repo, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(repo, "node_modules", "pkg", "index.js"), "export const v = 1;\n");
  writeFileSync(
    join(repo, ".factory", "factory.yaml"),
    `apiVersion: factory/v1beta1
kind: Factory
metadata:
  name: demo-factory
spec:
  pools:
    default:
      providers:
        - type: local
          isolation: direct
  routing:
    - default: default
  quick_commands:
    - id: fix-ci
      label: Fix Failing CI
      description: Investigate failing tests and open a minimal fix
      workflow: standard-fix
      title_template: "Fix CI: {{subject}}"
      prompt: Inspect the failing check logs, reproduce locally, and fix with a regression test.
      risk_tier: low
      labels: [ci, quick]
`,
  );
  writeFileSync(
    join(repo, ".factory", "runners", "local.yaml"),
    `apiVersion: factory/v1beta1
kind: Runner
metadata:
  name: local
spec:
  shared_caches:
    - path: node_modules
      strategy: cow
`,
  );
  git(repo, ["init", "-b", "main"]);
  git(repo, ["add", ".factory"]);
  git(repo, ["commit", "-m", "init"]);

  const wtStale = join(base, "wt-stale");
  const wtActive = join(base, "wt-active");
  git(repo, ["worktree", "add", "-b", "feat/stale", wtStale]);
  git(repo, ["worktree", "add", "-b", "feat/active", wtActive]);
  writeFileSync(join(wtStale, "scratch.bin"), "x".repeat(4096));
  git(wtStale, ["add", "scratch.bin"]);
  git(wtStale, ["commit", "-m", "scratch"]);
  return { repo, wtStale, wtActive };
}

const PORT = 4321;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

function getReq(path: string) {
  return new Request(`${ORIGIN}${path}`, { headers: { host: HOST } });
}

function postReq(path: string, body: unknown) {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function appFor(repo: string, activePaths: Map<string, string>) {
  return createApp({
    source: memorySource([], { owner: { kind: "user", id: "owner", displayName: "Owner" } }),
    version: "0.0.0-test",
    me: { kind: "user", id: "owner", displayName: "Owner" },
    port: () => PORT,
    resources: {
      repoRoot: repo,
      activePaths: () => activePaths,
      staleAfterMs: 0,
      now: () => Date.now() + 60_000,
    },
  });
}

describe("resourceRoutes (Worktree Resource Manager & Quick Commands)", () => {
  it("lists worktrees, shared caches, and quick commands, and supports dry-run + live prune", async () => {
    const { repo, wtStale, wtActive } = makeFixtureRepo();
    const srv = appFor(repo, new Map([[wtActive, "r_active01"]]));

    const qcRes = await srv.fetch(getReq(API_ROUTES.quickCommands));
    expect(qcRes.status).toBe(200);
    const qc = (await qcRes.json()) as QuickCommandsResponse;
    expect(qc.commands).toHaveLength(1);
    expect(qc.commands[0]?.id).toBe("fix-ci");
    expect(qc.commands[0]?.titleTemplate).toBe("Fix CI: {{subject}}");
    expect(qc.commands[0]?.labels).toEqual(["ci", "quick"]);

    const scanRes = await srv.fetch(getReq(API_ROUTES.resources));
    expect(scanRes.status).toBe(200);
    const scan = (await scanRes.json()) as ResourcesResponse;
    expect(scan.totalWorktrees).toBe(3);
    expect(scan.staleWorktrees).toBe(1);
    expect(scan.reclaimableBytes).toBeGreaterThan(0);
    expect(scan.sharedCaches).toEqual([
      expect.objectContaining({ path: "node_modules", strategy: "cow", exists: true }),
    ]);
    expect(scan.worktrees.find((w) => w.path === wtActive)?.activeRunId).toBe("r_active01");

    const dryRes = await srv.fetch(postReq(API_ROUTES.resourcesPrune, { dryRun: true }));
    expect(dryRes.status).toBe(200);
    const dry = (await dryRes.json()) as PruneResourcesResponse;
    expect(dry.dryRun).toBe(true);
    expect(dry.pruned).toEqual([wtStale]);

    const liveRes = await srv.fetch(postReq(API_ROUTES.resourcesPrune, { dryRun: false }));
    expect(liveRes.status).toBe(200);
    const live = (await liveRes.json()) as PruneResourcesResponse;
    expect(live.dryRun).toBe(false);
    expect(live.pruned).toEqual([wtStale]);
    expect(live.reclaimedBytes).toBeGreaterThan(0);

    const afterRes = await srv.fetch(getReq(API_ROUTES.resources));
    const after = (await afterRes.json()) as ResourcesResponse;
    expect(after.totalWorktrees).toBe(2);
    expect(after.staleWorktrees).toBe(0);
  });

  it("rejects invalid prune payloads with 400", async () => {
    const { repo } = makeFixtureRepo();
    const srv = appFor(repo, new Map());
    const bad = await srv.fetch(postReq(API_ROUTES.resourcesPrune, { dryRun: "yes" }));
    expect(bad.status).toBe(400);
  });
});
