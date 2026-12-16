import {
  MOBILE_WORKSPACE_HEADER,
  type MobileAuthResponse,
  type RunDetailResponse,
  HOSTED_MOBILE_ROUTES as routes,
} from "@agentrail/contracts";
import { expect, it } from "vitest";
import { seedAppReviewDemo } from "../src/demo-seed.ts";
import { fixture } from "./fixture.ts";

it("seeds three pending reviews and a session once and enforces the mobile decision channel", async () => {
  const f = await fixture();
  try {
    const options = { reviewerEmail: "review@example.test", reviewerPassword: "test-password" };
    const workspace = await seedAppReviewDemo(f.app, options);
    expect(await seedAppReviewDemo(f.app, options)).toBe(workspace);
    const client = f.client();
    const auth = await client.json<MobileAuthResponse>("POST", routes.login, {
      email: options.reviewerEmail,
      password: options.reviewerPassword,
      deviceId: "phone",
      deviceName: "Test phone",
      platform: "ios",
    });
    expect(auth.workspaces).toMatchObject([
      { id: workspace, name: "App Review Demo Workspace", role: "reviewer" },
    ]);
    const headers = {
      authorization: `Bearer ${auth.accessToken}`,
      [MOBILE_WORKSPACE_HEADER]: workspace,
    };
    const result = await client.request("GET", "/api/v0/runs", undefined, headers);
    const runs = (await result.json()) as { id: string }[];
    expect(runs).toHaveLength(4);
    const tiers: string[] = [];
    for (const { id } of runs) {
      const path = `/api/v0/runs/${id}`;
      const detail = (await (
        await client.request("GET", path, undefined, headers)
      ).json()) as RunDetailResponse;
      if (id === "r_demoreviewrunning") {
        expect(detail.run.status).toBe("running");
        continue;
      }
      expect(detail.run.status).toBe("awaiting_approval");
      tiers.push(detail.run.riskTier!);
      expect(
        detail.events.some(
          (e) => e.type === "gate.pass_completed" && e.payload.outcome === "satisfied",
        ),
      ).toBe(true);
      const approval = detail.approvals![0]!;
      const change = approval.bindsTo.find((binding) => binding.name === "change");
      expect(change).toBeDefined();
      const diff = await client.request("GET", `/api/v0/blobs/${change?.hash}`, undefined, headers);
      expect(diff.status).toBe(200);
      expect(await diff.text()).toContain("diff --git");
      const response = await client.request(
        "POST",
        path + "/actions",
        {
          kind: "decide",
          decision: "approve",
          approvalId: approval.approvalId,
          bindsTo: approval.bindsTo,
        },
        { ...headers, "idempotency-key": id },
      );
      if (detail.run.riskTier !== "high") expect(response.status, await response.text()).toBe(202);
      else expect(await response.json()).toMatchObject({ code: "channel_not_allowed" });
    }
    expect(tiers.sort()).toEqual(["high", "low", "medium"]);
    expect(await seedAppReviewDemo(f.app, options)).toBe(workspace);
    const rotated = { ...options, reviewerPassword: "rotated-test-password" };
    expect(await seedAppReviewDemo(f.app, rotated)).toBe(workspace);
    expect((await client.request("GET", "/api/v0/runs", undefined, headers)).status).toBe(401);
    const relogin = await client.request("POST", routes.login, {
      email: rotated.reviewerEmail,
      password: rotated.reviewerPassword,
      deviceId: "phone",
      deviceName: "Test phone",
      platform: "ios",
    });
    expect(relogin.status).toBe(200);
  } finally {
    await f.close();
  }
});
