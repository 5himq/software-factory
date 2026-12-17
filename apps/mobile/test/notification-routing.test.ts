import type { MobilePushDeviceRegistrationRequest } from "@agentrail/contracts";
import { describe, expect, it, vi } from "vitest";
import { redirectSystemPath } from "../app/+native-intent.tsx";
import {
  bindMobileLinkRouter,
  createNotificationsController,
  type Navigation,
  type PushPermission,
  resolvePushEnvironment,
} from "../src/notifications/controller.ts";

const origin = "https://factory.example.test";
const rawToken = "test-token-native-device";
const push = {
  v: 1,
  kind: "approval",
  workspaceId: "two",
  runId: "r_42",
  approvalId: "approval-7",
};
function setup(initial: PushPermission = "granted") {
  let permission = initial;
  const adapter = {
    getPermission: async () => permission,
    requestPermission: vi.fn(async (): Promise<PushPermission> => {
      permission = "granted";
      return permission;
    }),
    getDevicePushToken: vi.fn(async () => rawToken),
  };
  const client = {
    registerPushDevice: vi.fn(
      async (_workspace: string, input: MobilePushDeviceRegistrationRequest) => ({
        ok: true as const,
        value: { deviceId: input.deviceId },
      }),
    ),
    unregisterPushDevice: vi.fn(async (_workspace: string, _device: string) => ({
      ok: true as const,
      value: { ok: true as const },
    })),
  };
  const scope = {
    client,
    workspaceId: "one",
    deviceId: "installation",
    platform: "ios" as const,
    environment: "sandbox" as const,
  };
  const events: string[] = [];
  const nav: Navigation = {
    sessionOrigin: origin,
    workspaces: [{ id: "one" }, { id: "two" }],
    activeWorkspaceId: "one",
    async selectWorkspace(id) {
      events.push(id);
      nav.activeWorkspaceId = id;
      return true;
    },
    navigateToRun(id, approvalId) {
      events.push(`/runs/${id}${approvalId ? `?approvalId=${approvalId}` : ""}`);
    },
  };
  return {
    controller: createNotificationsController(adapter, origin),
    adapter,
    scope,
    client,
    nav,
    events,
  };
}

describe("native push registration", () => {
  it("only prompts on request and coalesces duplicate hosted registrations", async () => {
    const { controller, scope, client, adapter } = setup("undetermined");
    expect(await controller.syncIfGranted(scope)).toBe("undetermined");
    expect(adapter.requestPermission).not.toHaveBeenCalled();
    expect(adapter.getDevicePushToken).not.toHaveBeenCalled();
    await Promise.all([controller.requestAndRegister(scope), controller.requestAndRegister(scope)]);
    expect(adapter.requestPermission).toHaveBeenCalledTimes(1);
    expect(client.registerPushDevice.mock.calls).toEqual([
      [
        "one",
        { deviceId: scope.deviceId, platform: "ios", environment: "sandbox", token: rawToken },
      ],
    ]);
  });

  it("leaves the device unregistered when the user declines", async () => {
    const { controller, scope, client, adapter } = setup("denied");
    adapter.requestPermission.mockResolvedValueOnce("denied");
    expect(await controller.requestAndRegister(scope)).toBe("denied");
    expect(adapter.getDevicePushToken).not.toHaveBeenCalled();
    expect(client.registerPushDevice).not.toHaveBeenCalled();
  });

  it("syncs workspace changes and registers listener tokens without fetching them again", async () => {
    const { controller, scope, client, adapter } = setup();
    const next = { ...scope, workspaceId: "two" };
    await controller.syncIfGranted(scope);
    await controller.syncIfGranted(next);
    await controller.syncIfGranted(next, "test-token-rotated");
    expect(client.registerPushDevice.mock.calls.map(([ws, { token }]) => [ws, token])).toEqual([
      ["one", rawToken],
      ["two", rawToken],
      ["two", "test-token-rotated"],
    ]);
    expect(adapter.getDevicePushToken).toHaveBeenCalledTimes(2);
    expect(adapter.requestPermission).not.toHaveBeenCalled();
  });

  it("retries a failed registration and clears the previous registration on logout", async () => {
    const { controller, scope, client, events, nav } = setup();
    client.registerPushDevice.mockRejectedValueOnce(new Error("offline"));
    await expect(controller.syncIfGranted(scope)).rejects.toThrow("offline");
    await controller.syncIfGranted(scope);
    await controller.receive({ push }, { ...nav, workspaces: null });
    client.unregisterPushDevice.mockRejectedValueOnce(new Error("offline"));
    await controller.unregisterOnSignOut(scope);
    expect(client.unregisterPushDevice.mock.calls).toEqual([["one", "installation"]]);
    await controller.resume(nav);
    expect(events).toEqual([]);
    await controller.syncIfGranted(scope);
    expect(client.registerPushDevice).toHaveBeenCalledTimes(3);
  });
  it("prevents a late token read from registering after logout", async () => {
    const { controller, scope, adapter, client } = setup();
    let resolveToken!: (token: string) => void;
    const reading = new Promise<void>((started) => {
      adapter.getDevicePushToken.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveToken = resolve;
            started();
          }),
      );
    });
    const sync = controller.syncIfGranted(scope);
    await reading;
    await controller.unregisterOnSignOut(scope);
    resolveToken(rawToken);
    await sync;
    expect(client.registerPushDevice).not.toHaveBeenCalled();
  });
});

describe("notification and app link navigation", () => {
  for (const [name, payload] of [
    ["APNs", push],
    ["FCM", JSON.stringify(push)],
  ] as const) {
    it(`switches workspaces before opening the ${name} approval, once per response`, async () => {
      const { controller, nav, events } = setup();
      await Promise.all([
        controller.receive({ push: payload }, nav, "response"),
        controller.receive({ push: payload }, nav, "response"),
      ]);
      expect(events).toEqual(["two", "/runs/r_42?approvalId=approval-7"]);
    });
  }

  it("defers the cold-start link until membership is known and consumes it once", async () => {
    const { controller, nav, events } = setup();
    await controller.receive(
      { url: `${origin}/workspaces/two/runs/r_42` },
      { ...nav, workspaces: null },
    );
    expect(events).toEqual([]);
    await controller.resume(nav);
    await controller.resume(nav);
    expect(events).toEqual(["two", "/runs/r_42"]);
    await controller.receive({ url: "dev.agentrail.factory://runs/r_9" }, nav);
    expect(events.at(-1)).toBe("/runs/r_9");
  });
  it("refuses foreign origins, forbidden workspaces and failed workspace switches", async () => {
    const { controller, nav, events } = setup();
    await controller.receive({ url: "https://untrusted.example/runs/r_42" }, nav);
    await controller.receive({ push: { ...push, workspaceId: "other" } }, nav);
    await controller.receive({ push }, { ...nav, workspaces: null });
    await controller.resume({ ...nav, workspaces: [] });
    await controller.resume(nav);
    await controller.receive({ push }, { ...nav, selectWorkspace: async () => false });
    await controller.receive({ url: `${origin}/runs/r_42` }, { ...nav, workspaces: null });
    await controller.resume({ ...nav, sessionOrigin: "https://another.example" });
    expect(events).toEqual([]);
  });
  it("drops an in-flight navigation when the user signs out during workspace selection", async () => {
    const { controller, nav, scope, events } = setup();
    let finishSelection!: (selected: boolean) => void;
    const selecting = new Promise<boolean>((resolve) => {
      finishSelection = resolve;
    });
    const tap = controller.receive({ push }, { ...nav, selectWorkspace: () => selecting });
    await controller.unregisterOnSignOut(scope);
    finishSelection(true);
    await tap;
    expect(events).toEqual([]);
  });

  it("keeps native URLs out of Expo Router's automatic navigation", () => {
    const path = "dev.agentrail.factory://runs/r_42?untrusted=true";
    expect(redirectSystemPath({ initial: true, path })).toBe("/");
    expect(redirectSystemPath({ initial: false, path })).toBeNull();
  });

  it("derives push environment from platform and signed APNs entitlement, not APP_ENV", () => {
    expect(
      resolvePushEnvironment({ platform: "ios", isDev: false, apnsEntitlement: "production" }),
    ).toBe("production");
    expect(
      resolvePushEnvironment({ platform: "ios", isDev: false, apnsEntitlement: "development" }),
    ).toBe("sandbox");
    expect(
      resolvePushEnvironment({ platform: "ios", isDev: true, apnsEntitlement: "production" }),
    ).toBe("sandbox");
    expect(
      resolvePushEnvironment({ platform: "android", isDev: true, apnsEntitlement: "development" }),
    ).toBe("production");
  });
});

describe("widget and session links", () => {
  it("routes all tab links after sign-in and consumes each response once", async () => {
    const { adapter, controller, nav, events } = setup();
    const push = vi.fn();
    const unbind = bindMobileLinkRouter(adapter, push);
    for (const path of ["inbox", "sessions", "sessions/session_1", "new-task"]) {
      const input = { url: `dev.agentrail.factory://${path}` };
      await controller.receive(input, { ...nav, workspaces: null }, path);
      await controller.resume(nav);
      await controller.receive(input, nav, path);
    }
    expect(push.mock.calls.map((args) => args[0])).toEqual([
      { pathname: "/(tabs)" },
      { pathname: "/(tabs)/sessions" },
      { pathname: "/(tabs)/sessions", params: { sessionId: "session_1" } },
      { pathname: "/(tabs)/runs", params: { compose: "1" } },
    ]);
    expect(events).toEqual([]);
    unbind();
  });
  it("drops malformed, superseded and signed-out destinations", async () => {
    const { adapter, controller, nav, events } = setup();
    const route = vi.fn();
    const unbind = bindMobileLinkRouter(adapter, route);
    const signedOut = { ...nav, workspaces: null };
    await controller.receive({ url: "dev.agentrail.factory://new-task" }, signedOut);
    await controller.receive({ push }, signedOut);
    await controller.resume(nav);
    await controller.receive({ url: "dev.agentrail.factory://sessions/../other" }, nav);
    await controller.receive({ url: "dev.agentrail.factory://inbox" }, signedOut);
    controller.clearSession();
    await controller.resume(nav);
    expect(route).not.toHaveBeenCalled();
    expect(events).toEqual(["two", "/runs/r_42?approvalId=approval-7"]);
    unbind();
  });
});
