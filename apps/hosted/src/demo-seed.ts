import { blobPolicies, coreSource } from "@agentrail/server";
import type { StoreTransaction } from "@agentrail/store";
import { batch, config, estimate, intake, review, stage } from "./events.ts";
import { simulatedExecutor } from "./executor.ts";
import { type Catalog, emailOf, field, id, now, type Workspace } from "./model.ts";
import { matchesPassword, passwordHash } from "./security.ts";
import type { openStorage } from "./storage.ts";

export interface DemoOptions {
  reviewerEmail: string;
  reviewerPassword: string;
}

type SeedContext = {
  storage: Awaited<ReturnType<typeof openStorage>>;
  catalog<T>(write: boolean, fn: (s: Catalog, tx: StoreTransaction) => Promise<T>): Promise<T>;
};

export async function seedAppReviewDemo(
  app: { seedAppReviewDemo(options: DemoOptions): Promise<string> } | SeedContext,
  options: DemoOptions,
): Promise<string> {
  if ("seedAppReviewDemo" in app) return app.seedAppReviewDemo(options);
  const email = emailOf({ email: options.reviewerEmail });
  const password = field({ password: options.reviewerPassword }, "password", 1024);
  if (password.length < 8) throw Error("Demo reviewer password must contain at least 8 characters");
  const w = await app.catalog(true, async (s) => {
    const existing = s.workspaces.find((w) => w.appReviewDemo);
    if (existing) {
      const reviewerMember = existing.members.find((m) => m.role === "reviewer");
      const reviewerUser = reviewerMember
        ? s.users.find((u) => u.id === reviewerMember.userId && u.email === email)
        : undefined;
      if (!reviewerUser) throw Error("Demo reviewer differs from existing seed");
      if (!reviewerUser.passwordHash || !matchesPassword(password, reviewerUser.passwordHash)) {
        reviewerUser.passwordHash = passwordHash(password);
        const revokedIds = (s.deviceFamilies ?? [])
          .filter((f) => f.userId === reviewerUser.id)
          .map((f) => f.device.deviceSessionId);
        if (revokedIds.length > 0) {
          s.deviceFamilies = (s.deviceFamilies ?? []).filter((f) => f.userId !== reviewerUser.id);
          s.pendingPushRemovals ??= [];
          s.pendingPushRemovals.push(...revokedIds);
        }
      }
      return existing;
    }
    if (s.users.some((u) => u.email === email)) throw Error("Demo reviewer email already in use");
    const stamp = now();
    const requester = {
      id: id(),
      email: `demo-requester-${id()}@example.invalid`,
      name: "Demo Requester",
      createdAt: stamp,
    };
    const reviewer = {
      id: id(),
      email,
      name: "App Reviewer",
      createdAt: stamp,
      passwordHash: passwordHash(password),
    };
    const workspace: Workspace = {
      appReviewDemo: true,
      id: id(),
      tenantId: id(),
      teamId: "app-review-demo",
      slug: "app-review-demo",
      name: "App Review Demo Workspace",
      createdAt: stamp,
      members: [
        { userId: requester.id, role: "owner", joinedAt: stamp },
        { userId: reviewer.id, role: "reviewer", joinedAt: stamp },
      ],
      keys: [
        {
          id: id(),
          provider: "openai",
          authKind: "api_key",
          label: "Demo model",
          maskedKey: "Demo",
          billingOrigin: "byo",
          status: "verified",
          updatedAt: stamp,
        },
      ],
      repos: [
        {
          id: id(),
          forge: "github",
          fullName: "demo/app-review",
          defaultBranch: "main",
          authMode: "pat",
          webhookUrl: "",
          status: "connected",
          connectedAt: stamp,
        },
      ],
    };
    await app.storage.provision(workspace);
    s.users.push(requester, reviewer);
    s.workspaces.push(workspace);
    return workspace;
  });
  return app.catalog(true, async (_s, tx) => {
    const receipt = `app-review-demo-ready-v2/${w.id}`;
    if (!(await tx.get("checkpoint", receipt))) {
      await stageReviews(app.storage, w);
      await tx.put("checkpoint", receipt, "1");
    }
    return w.id;
  });
}

async function stageReviews(storage: SeedContext["storage"], w: Workspace) {
  const scope = { tenantId: w.tenantId, teamId: w.teamId };
  const store = await storage.open(scope);
  const blobs = storage.blobs(scope);
  try {
    await store.transaction(async (tx) => {
      if (await tx.get("checkpoint", "app-review-demo-seeded-v2")) return;
      const writer = await coreSource(
        { transaction: (fn) => fn(tx), close: async () => {} },
        { readOnly: true, policies: blobPolicies(blobs) },
      );
      try {
        await blobs.put(config, "application/json");
        const owner = w.members.find((m) => m.role === "owner");
        const [repo] = w.repos;
        const [key] = w.keys;
        if (!owner || !repo || !key) throw Error("Demo workspace setup is incomplete");
        const requester = {
          kind: "user" as const,
          id: owner.userId,
        };
        const reviewers = w.members.map((m) => ({ kind: "user" as const, id: m.userId }));
        for (const riskTier of ["low", "medium", "high", "running"] as const) {
          const runId = `r_demoreview${riskTier}`;
          if (await writer.hasRun(runId)) continue;
          const task = {
            tenantId: w.tenantId,
            teamId: w.teamId,
            runId,
            revision: 1,
            executorMode: "simulated" as const,
            repo: repo.fullName,
            repoId: repo.id,
            modelKeyId: key.id,
            title: {
              low: "Document the review workflow",
              medium: "Update the workspace settings form",
              high: "Review the production access policy",
              running: "Check the onboarding flow",
            }[riskTier],
          };
          const b = batch(runId);
          intake(
            b,
            task,
            `w_demoreview${riskTier}`,
            {
              requester,
              title: task.title,
              dedupeKey: runId,
              source: { type: "factory.web", deliveryId: runId },
            },
            estimate(key),
          );
          if (riskTier === "running") {
            b.add("stage.started", {
              runId,
              stage: stage("implement"),
              kind: "agent",
              runner: "simulated",
            });
          } else {
            const change = await simulatedExecutor().prepare(task);
            await review(b, task, blobs, { ...change, riskTier }, reviewers, requester);
          }
          await writer.append(b.facts.map((f) => ({ ...f, key: id() })));
        }
        await tx.put("checkpoint", "app-review-demo-seeded-v2", "1");
      } finally {
        await writer.close();
      }
    });
  } finally {
    await store.close();
  }
}
