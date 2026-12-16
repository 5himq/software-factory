import type { ResourcesResponse } from "@agentrail/contracts";
import { createClient, HostedMobileClient } from "@agentrail/sdk";
import { describe, expect, it } from "vitest";
import {
  createWidgetRegistration,
  deleteAccount,
  loadControl,
  previewPrune,
} from "../src/control/controller.ts";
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

describe("widget credential and Live Activity isolation", () => {
  it("writes only the scoped widget credential and registers and removes activity-specific push tokens", async () => {
    const requests: { method: string; path: string; workspace: string | null; body: unknown }[] =
      [];
    const values: unknown[] = [];
    const client = new HostedMobileClient({
      baseUrl,
      getTokens: () => ({
        accessToken: "test-token-session",
        refreshToken: "test-token-refresh",
        deviceSessionId: "device",
        expiresAt: "2099-01-01T00:00:00Z",
      }),
      fetch: async (url, init) => {
        requests.push({
          method: init.method ?? "GET",
          path: new URL(url).pathname,
          workspace: new Headers(init.headers).get("x-factory-workspace"),
          body: init.body ? JSON.parse(String(init.body)) : null,
        });
        if (url.endsWith("widget-token"))
          return Response.json({ token: "test-token-widget", expiresAt: "2099-01-01T00:00:00Z" });
        return Response.json({ activityId: "activity" });
      },
    });
    const registration = createWidgetRegistration();
    await registration.syncToken(
      client,
      {
        async setWidgetToken(credential) {
          values.push(credential);
          return { ok: true, value: undefined };
        },
      },
      baseUrl,
      "ws",
      () => true,
    );
    expect(values).toEqual([
      { token: "test-token-widget", serverOrigin: baseUrl, workspaceId: "ws" },
    ]);
    await registration.register(
      client,
      { activityId: "activity", pushTokenHex: "test-token-activity" },
      "r_demo",
      "ws",
      "sandbox",
      true,
    );
    expect(registration.follows("r_demo", "ws")).toBe(true);
    expect(registration.follows("r_demo", "other")).toBe(false);
    await registration.unregister(client, "r_demo");
    expect(registration.follows("r_demo", "ws")).toBe(false);
    expect(requests).toEqual([
      { method: "POST", path: "/api/hosted/mobile/widget-token", workspace: "ws", body: null },
      {
        method: "POST",
        path: "/api/hosted/mobile/live-activities",
        workspace: "ws",
        body: {
          activityId: "activity",
          runId: "r_demo",
          workspaceId: "ws",
          pushToken: "test-token-activity",
          environment: "sandbox",
          redacted: true,
        },
      },
      {
        method: "DELETE",
        path: "/api/hosted/mobile/live-activities/activity",
        workspace: null,
        body: null,
      },
    ]);
  });
  it("discards token responses after logout and supports local activities without push", async () => {
    let active = true;
    let saved = false;
    let requests = 0;
    const client = new HostedMobileClient({
      baseUrl,
      fetch: async () => {
        active = false;
        requests++;
        return Response.json({ token: "test-token-obsolete", expiresAt: "2099-01-01T00:00:00Z" });
      },
    });
    const registration = createWidgetRegistration();
    await registration.syncToken(
      client,
      {
        async setWidgetToken() {
          saved = true;
          return { ok: true, value: undefined };
        },
      },
      baseUrl,
      "old",
      () => active,
    );
    expect(saved).toBe(false);
    expect(
      await registration.register(
        client,
        { activityId: "local" },
        "r_demo",
        "ws",
        "production",
        true,
      ),
    ).toBe(true);
    expect(requests).toBe(1);
  });
  it("unregisters restored activities after opting out", async () => {
    const ids: string[] = [];
    const client = new HostedMobileClient({
      baseUrl,
      fetch: async (url) => {
        ids.push(url);
        return Response.json({ ok: true });
      },
    });
    const registration = createWidgetRegistration();
    registration.restore([{ runId: "r_demo", workspaceId: "ws", activityId: "restored" }]);
    await registration.unregister(client, "r_demo");
    expect(ids).toEqual([`${baseUrl}/api/hosted/mobile/live-activities/restored`]);
  });
});
