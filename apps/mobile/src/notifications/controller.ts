import {
  type MobileDeepLink,
  type MobilePlatform,
  type MobilePushDeviceRegistrationRequest,
  type MobilePushEnvironment,
  parseMobileDeepLink,
} from "@agentrail/contracts";
import type { HostedMobileClient } from "@agentrail/sdk";
import { type MobileNavigationInput, resolveMobileNavigation } from "../model/deep-link.ts";

import { type MobileRouterTarget, routeFromMobileDeepLink } from "../model/navigation.ts";

type Destination = MobileDeepLink & { approvalId?: string };
type Router = (target: MobileRouterTarget) => void;
const routers = new WeakMap<PushAdapter, Router>();

/** Attach the app router for widget and session links without importing the native runtime. */
export function bindMobileLinkRouter(adapter: PushAdapter, push: Router) {
  routers.set(adapter, push);
  return () => {
    if (routers.get(adapter) === push) routers.delete(adapter);
  };
}

function destinationFor(input: MobileNavigationInput, origin: string): Destination | undefined {
  if ("url" in input) {
    const link = parseMobileDeepLink(input.url, origin);
    if (link) return link;
    // Preserve the configured loopback HTTP run links supported by the development build.
    if (!input.url.startsWith("http://")) return;
  }
  const run = resolveMobileNavigation(input, origin);
  return run && { kind: "run", ...run };
}

export type PushPermission = "undetermined" | "denied" | "granted";

/**
 * Resolves the hosted push environment from platform and signed APNs entitlement, never APP_ENV.
 * TestFlight preview builds use production APNs tokens; Android FCM always uses "production".
 */
export function resolvePushEnvironment(input: {
  platform: MobilePlatform;
  isDev: boolean;
  apnsEntitlement?: unknown;
}): MobilePushEnvironment {
  if (input.platform === "android") return "production";
  return input.isDev || input.apnsEntitlement === "development" ? "sandbox" : "production";
}

export interface PushAdapter {
  getPermission(): Promise<PushPermission>;
  requestPermission(): Promise<PushPermission>;
  getDevicePushToken(): Promise<string>;
}

type Device = {
  client: Pick<HostedMobileClient, "registerPushDevice" | "unregisterPushDevice">;
  workspaceId: string;
  deviceId: string;
};

export type Registration = Device &
  Pick<MobilePushDeviceRegistrationRequest, "platform" | "environment">;

export interface Navigation {
  sessionOrigin: string | null;
  workspaces: readonly { id: string }[] | null;
  activeWorkspaceId: string | null;
  selectWorkspace(id: string): Promise<boolean>;
  navigateToRun(runId: string, approvalId?: string): void;
}

export function createNotificationsController(adapter: PushAdapter, serverOrigin: string) {
  let pending: Destination | undefined;
  const responses = new Set<string>();
  let generation = 0;
  let navigationVersion = 0;
  let switching = false;
  let pendingOrigin: string | undefined;
  let registered: (Registration & { token: string }) | undefined;
  let queue = Promise.resolve();

  function register(scope: Registration, prompt: boolean, rotatedToken?: string) {
    const current = generation;
    const operation = queue.then(async () => {
      if (current !== generation) return;
      let permission = await adapter.getPermission();
      if (current !== generation) return;
      if (prompt && permission !== "granted") permission = await adapter.requestPermission();
      if (permission !== "granted" || current !== generation) return permission;
      const token = rotatedToken ?? (await adapter.getDevicePushToken());
      if (current !== generation) return;
      const { workspaceId, client, deviceId, platform, environment } = scope;
      if (
        registered?.client === client &&
        registered.deviceId === deviceId &&
        registered.workspaceId === workspaceId &&
        registered.token === token &&
        registered.environment === environment &&
        registered.platform === platform
      )
        return permission;
      const result = await client.registerPushDevice(workspaceId, {
        deviceId,
        platform,
        environment,
        token,
      });
      if (!result.ok) throw new Error("Couldn’t register notifications for this workspace.");
      if (current === generation) registered = { ...scope, token };
      return permission;
    });
    queue = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }

  async function route(destination: Destination, nav: Navigation) {
    const workspace =
      (destination.kind === "run" ? destination.workspaceId : undefined) ?? nav.activeWorkspaceId;
    if (!nav.workspaces?.some(({ id }) => id === workspace)) return;
    const version = ++navigationVersion;
    // Auth serializes workspace selections. A newer tap must schedule its selection
    // even when the earlier tap hasn't finished switching away from this workspace.
    if (workspace && (switching || workspace !== nav.activeWorkspaceId)) {
      switching = true;
      try {
        if (!(await nav.selectWorkspace(workspace))) return;
      } finally {
        if (version === navigationVersion) switching = false;
      }
    }
    if (version !== navigationVersion) return;
    const target = routeFromMobileDeepLink(destination);
    if (target.pathname === "/runs/[runId]")
      nav.navigateToRun(target.params.runId, destination.approvalId);
    else routers.get(adapter)?.(target);
  }

  async function resume(nav: Navigation) {
    if (!nav.workspaces) return;
    const destination = pending;
    pending = undefined;
    const origin = pendingOrigin;
    pendingOrigin = undefined;
    if (destination && (!origin || origin === nav.sessionOrigin)) await route(destination, nav);
  }

  function clearSession() {
    generation++;
    navigationVersion++;
    registered = undefined;
    queue = Promise.resolve();
    pendingOrigin = undefined;
    switching = false;
    pending = undefined;
  }

  return {
    requestAndRegister: (scope: Registration) => register(scope, true),
    syncIfGranted: (scope: Registration, rotatedToken?: string) =>
      register(scope, false, rotatedToken),
    clearSession,
    async unregisterOnSignOut(device: Device | null) {
      clearSession();
      if (!device) return;
      // Logout revokes the family on the server as well. A stalled DELETE mustn't hold it up.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          device.client.unregisterPushDevice(device.workspaceId, device.deviceId),
          new Promise<void>((resolve) => {
            timeout = setTimeout(resolve, 1500);
          }),
        ]);
      } catch {
        // Best effort while the bearer session can still authorize the request.
      } finally {
        clearTimeout(timeout);
      }
    },
    async receive(input: MobileNavigationInput, nav: Navigation, responseId?: string) {
      if (responseId && responses.has(responseId)) return;
      const origin = "url" in input && /^https?:/.test(input.url) ? serverOrigin : undefined;
      const destination = destinationFor(input, serverOrigin);
      if (!destination) return;
      if (!nav.workspaces) {
        pending = destination;
        pendingOrigin = origin;
        if (responseId) responses.add(responseId);
        return;
      }
      if (origin && origin !== nav.sessionOrigin) return;
      if (responseId) responses.add(responseId);
      pending = undefined;
      pendingOrigin = undefined;
      await route(destination, nav);
    },
    resume,
  };
}

export type NotificationsController = ReturnType<typeof createNotificationsController>;
