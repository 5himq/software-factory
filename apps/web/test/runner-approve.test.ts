import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { createHostedClient, type WorkspaceSummary } from "../src/hosted/client.ts";
import RunnerApproveScreen, {
  approveDevice,
  isRunnerApprovalPath,
  normalizeDeviceCode,
  previewDevice,
} from "../src/hosted/RunnerApproveScreen.tsx";

const workspace: WorkspaceSummary = {
  id: "test-workspace",
  tenantId: "test-tenant",
  teamId: "test-team",
  name: "Test Workspace",
  slug: "test-workspace",
  role: "maintainer",
  modelKeyCount: 0,
  repoCount: 0,
  createdAt: "2026-12-06",
};

const preview = {
  userCode: "ABCD-EFGH",
  name: "ci-box",
  os: "linux",
  arch: "arm64",
  createdAt: "2026-12-16T10:00:00Z",
  expiresAt: "2026-12-16T10:10:00Z",
};

it("opens only on the approval path and starts with an empty code, never one from the URL", () => {
  expect(isRunnerApprovalPath("/runner/approve")).toBe(true);
  expect(isRunnerApprovalPath("/runner/approve/")).toBe(true);
  expect(isRunnerApprovalPath("/setup")).toBe(false);
  expect(isRunnerApprovalPath("/runner/approve/ABCD-EFGH")).toBe(false);
  const client = createHostedClient(async () => {
    throw new Error("Unexpected request");
  });
  const render = (role = workspace.role) =>
    renderToStaticMarkup(
      createElement(RunnerApproveScreen, {
        client,
        workspaces: [{ ...workspace, role }],
        activeWorkspaceId: workspace.id,
      }),
    );
  const html = render();
  expect(html).toContain('placeholder="XXXX-XXXX"');
  expect(html).not.toContain("ABCD-EFGH");
  expect(render("viewer")).toContain("owner, admin, or maintainer");
});

it("normalizes typed codes into the shape the API stores and rejects anything else", () => {
  expect(normalizeDeviceCode("abcd efgh")).toBe("ABCD-EFGH");
  expect(normalizeDeviceCode(" ABCD-EFGH ")).toBe("ABCD-EFGH");
  expect(normalizeDeviceCode("abcdefgh")).toBe("ABCD-EFGH");
  // I, O, 0 and 1 are not in the code alphabet.
  expect(normalizeDeviceCode("ABCD-EFGI")).toBeUndefined();
  expect(normalizeDeviceCode("ABCD-EFG0")).toBeUndefined();
  expect(normalizeDeviceCode("bad")).toBeUndefined();
  // A code typed with characters of every UTF-8 length is rejected, not resliced: 2-byte ñ,
  // 3-byte €, 4-byte emoji, and ß, which grows to two letters when uppercased.
  expect(normalizeDeviceCode("ññññññññ")).toBeUndefined();
  expect(normalizeDeviceCode("€€€€€€€€")).toBeUndefined();
  expect(normalizeDeviceCode("😀😀😀😀😀😀😀😀")).toBeUndefined();
  expect(normalizeDeviceCode("ßßßß")).toBeUndefined();
});

it("shows the requesting device before anything is approved", async () => {
  const requests: unknown[] = [];
  const client = createHostedClient(async (path, init) => {
    // A GET with a body throws in fetch, so the request must carry none.
    requests.push([path, init?.method ?? "GET", init?.body]);
    return Response.json(preview);
  });
  await expect(previewDevice(client, workspace.id, "abcd efgh")).resolves.toMatchObject({
    name: "ci-box",
    os: "linux",
    arch: "arm64",
  });
  await expect(previewDevice(client, workspace.id, "bad")).rejects.toThrow();
  expect(requests).toEqual([
    [
      "/api/hosted/workspaces/test-workspace/runners/device/preview?userCode=ABCD-EFGH",
      "GET",
      undefined,
    ],
  ]);
});

it("tells the approver to start a new login when the code expired before the check", async () => {
  const client = createHostedClient(async () =>
    Response.json({ error: "Unknown or expired code" }, { status: 404 }),
  );
  await expect(previewDevice(client, workspace.id, "ABCD-EFGH")).rejects.toThrow(
    "invalid or expired",
  );
});

it("sends the confirmed workspace, code and optional name, and surfaces rejected approvals", async () => {
  const requests: unknown[] = [];
  const client = createHostedClient(async (path, init) => {
    requests.push([path, JSON.parse(String(init?.body))]);
    return Response.json({ workspaceName: workspace.name });
  });
  await expect(
    approveDevice(client, workspace.id, "abcd efgh", " Test laptop "),
  ).resolves.toMatchObject({ workspaceName: workspace.name });
  await approveDevice(client, workspace.id, "ABCD-EFGH", " ");
  expect(requests).toEqual([
    [
      "/api/hosted/workspaces/test-workspace/runners/device/approve",
      { userCode: "ABCD-EFGH", name: "Test laptop" },
    ],
    ["/api/hosted/workspaces/test-workspace/runners/device/approve", { userCode: "ABCD-EFGH" }],
  ]);
  await expect(approveDevice(client, workspace.id, "bad", "")).rejects.toThrow("device code");
  expect(requests).toHaveLength(2);
  const forbidden = createHostedClient(async () =>
    Response.json({ error: "Role required" }, { status: 403 }),
  );
  await expect(approveDevice(forbidden, workspace.id, "ABCD-EFGH", "")).rejects.toThrow(
    "permission",
  );
});
