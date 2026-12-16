import type { ResourcesResponse } from "@agentrail/contracts";
import { createClient, HostedMobileClient } from "@agentrail/sdk";
import { describe, expect, it } from "vitest";
import { deleteAccount, loadControl, previewPrune } from "../src/control/controller.ts";
import {
  budgetProgress,
  loadInsights,
  recordContext,
  searchContext,
} from "../src/insights/controller.ts";

const baseUrl = "https://factory.example";
const at = "2026-12-16T00:00:00Z";
const scan: ResourcesResponse = {
  scannedAt: at,
  repoRoot: "/repo",
  totalWorktrees: 4,
  staleWorktrees: 2,
  totalBytes: 30,
  reclaimableBytes: 20,
  sharedCaches: [],
  worktrees: ["/repo", "/busy", "/dirty", "/clean"].map((path) => ({
    path,
    main: path === "/repo",
    ...(path === "/busy" ? { activeRunId: "r_demo" } : {}),
    stale: true,
    prunable: false,
    sizeBytes: 10,
  })),
};

describe("workspace insights", () => {
  it("includes reserved spend, suite recommendations, findings and workflow sources", async () => {
    const client = createClient({
      baseUrl,
      fetch: async (url) => {
        if (url.endsWith("/budgets"))
          return Response.json({
            at,
            windows: [
              {
                scope: { kind: "workflow", name: "build" },
                limitUsd: 10,
                spentUsd: 7,
                reservedUsd: 4,
              },
            ],
          });
        if (url.endsWith("/benchmarks"))
          return Response.json({
            suites: [
              {
                name: "lint",
                latestReport: {
                  recommendations: { bestValue: "b", bestQuality: "a", fastestPassing: "c" },
                },
              },
            ],
          });
        if (url.endsWith("/findings/reports")) return Response.json([{ title: "Weekly findings" }]);
        if (url.endsWith("/workflows")) return Response.json([{ name: "Build" }]);
        if (url.endsWith("/config/tree"))
          return Response.json({ entries: [{ path: "factory.yaml" }] });
        return Response.json({ error: "Unavailable" }, { status: 501 });
      },
    });
    const data = await loadInsights(client);
    expect(data.errors).toEqual([]);
    expect(data.context).toBeUndefined();
    const window = data.budgets?.windows[0];
    if (!window) throw new Error("Missing budget");
    expect(budgetProgress(window)).toEqual({ label: "build", used: 11, percent: 100 });
    expect(data.benchmarks?.suites[0]?.latestReport?.recommendations.bestValue).toBe("b");
    expect(data.findings?.[0]?.title).toBe("Weekly findings");
    expect(data.workflows?.[0]?.name).toBe("Build");
    expect(data.config?.entries[0]?.path).toBe("factory.yaml");
  });

  it("records team context with the SDK and searches versioned records", async () => {
    const writes: unknown[] = [];
    const client = createClient({
      baseUrl,
      bearer: "test-token-context",
      fetch: async (url, init) => {
        if (init.body) {
          writes.push(JSON.parse(String(init.body)));
          expect(new Headers(init.headers).has("idempotency-key")).toBe(true);
          return Response.json({ recordId: "ctx", revision: 1 });
        }
        if (url.endsWith("/context"))
          return Response.json({
            hits: [
              {
                id: "ctx",
                kind: "note",
                revision: 1,
                title: "Release",
                tags: ["shipping"],
                written: { by: "owner" },
              },
            ],
          });
        return Response.json({ error: "Not available" }, { status: 404 });
      },
    });
    expect((await recordContext(client, "note", " Release ", "  Check gates ")).ok).toBe(true);
    expect(writes).toEqual([
      {
        kind: "note",
        content: { title: "Release", body: "Check gates", scope: { level: "team" } },
      },
    ]);
    const data = await loadInsights(client);
    expect(searchContext(data.context?.hits ?? [], "SHIPPING")[0]?.revision).toBe(1);
    expect(data.errors).toEqual([]);
  });
});

describe("workspace controls", () => {
  it("keeps available sections on restricted workspaces and surfaces unexpected errors", async () => {
    const client = createClient({
      baseUrl,
      fetch: async (url) => {
        if (url.endsWith("/resources")) return Response.json(scan);
        if (url.endsWith("/nodes")) return Response.json({ nodes: [{ id: "worker" }] });
        return Response.json(
          { error: "Unavailable" },
          { status: url.endsWith("/users") ? 403 : url.endsWith("/connections") ? 500 : 404 },
        );
      },
    });
    const data = await loadControl(client);
    expect(data.nodes?.nodes[0]?.id).toBe("worker");
    expect(data.directory).toBeUndefined();
    expect(data.policy).toBeUndefined();
    expect(data.errors).toEqual(["Connections · Unavailable"]);
  });
  for (const changed of [false, true])
    it(
      changed
        ? "stops if a previewed worktree became active"
        : "prunes only previewed clean paths and consumes confirmation once",
      async () => {
        const writes: unknown[] = [];
        const client = createClient({
          baseUrl,
          bearer: "test-token-prune",
          fetch: async (_url, init) => {
            if (!init.body)
              return Response.json({
                ...scan,
                worktrees: changed
                  ? scan.worktrees.map((w) => ({ ...w, activeRunId: "r_new" }))
                  : scan.worktrees,
              });
            const body = JSON.parse(String(init.body));
            writes.push(body);
            return Response.json({
              ok: true,
              dryRun: body.dryRun,
              pruned: ["/clean"],
              skipped: [{ path: "/dirty", reason: "changes" }],
              reclaimedBytes: 10,
            });
          },
        });
        const preview = await previewPrune(client, scan);
        if (!preview.ok) throw new Error(preview.error.message);
        expect(preview.value.summary.reclaimedBytes).toBe(10);
        expect(writes).toEqual([{ dryRun: true, paths: ["/dirty", "/clean"] }]);
        expect((await preview.value.confirm()).ok).toBe(!changed);
        expect((await preview.value.confirm()).ok).toBe(false);
        expect(writes).toHaveLength(changed ? 1 : 2);
        if (!changed) expect(writes[1]).toEqual({ dryRun: false, paths: ["/clean"] });
      },
    );
  it("refuses unpreviewed paths", async () => {
    const client = createClient({
      baseUrl,
      fetch: async () =>
        Response.json({
          ok: true,
          dryRun: true,
          pruned: ["/busy"],
          reclaimedBytes: 1,
          skipped: [],
        }),
    });
    expect((await previewPrune(client, scan)).ok).toBe(false);
  });
  it("does not replay deletion on wrong password", async () => {
    const methods: string[] = [];
    const client = new HostedMobileClient({
      baseUrl,
      fetch: async (_url, init) => {
        methods.push(init.method ?? "GET");
        return Response.json({ error: "Invalid" }, { status: 401 });
      },
    });
    expect(
      (
        await deleteAccount(client, {
          confirmEmail: "person@example.test",
          password: "test-token-incorrect",
        })
      ).ok,
    ).toBe(false);
    expect(methods).toEqual(["DELETE"]);
  });
});
