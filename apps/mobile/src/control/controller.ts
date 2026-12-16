import {
  type MobileAccountDeleteRequest,
  type MobilePushEnvironment,
  type PruneResourcesResponse,
  parseMobileAccountDeleteRequest,
  type ResourcesResponse,
} from "@agentrail/contracts";
import type { FactoryClient, HostedMobileClient, Result } from "@agentrail/sdk";

import type { LiveActivityHandle, WidgetSyncController } from "../widgets/controller.ts";

type ControlClient = Pick<
  FactoryClient,
  | "listNodes"
  | "listResources"
  | "listConnections"
  | "listUsers"
  | "getTeamPolicy"
  | "pruneResources"
>;

export function optionalSections() {
  const errors: string[] = [];
  return {
    errors,
    async read<T>(name: string, operation: Promise<Result<T>>) {
      const result = await operation;
      if (result.ok) return result.value;
      if (![403, 404, 501].includes(result.error.status ?? 0))
        errors.push(`${name} · ${result.error.message}`);
      return undefined;
    },
  };
}

export async function loadControl(client: ControlClient) {
  const { read, errors } = optionalSections();
  const [nodes, resources, connections, directory, policy] = await Promise.all([
    read("Runners", client.listNodes()),
    read("Worktrees", client.listResources()),
    read("Connections", client.listConnections()),
    read("Directory", client.listUsers()),
    read("Policy", client.getTeamPolicy()),
  ]);
  return { nodes, resources, connections, directory, policy, errors };
}
export type ControlData = Awaited<ReturnType<typeof loadControl>>;

function failed(message: string): Result<never> {
  return { ok: false, error: { message } };
}

function candidates(scan: ResourcesResponse) {
  return new Map(
    scan.worktrees
      .filter((w) => w.stale && !w.main && !w.activeRunId && !!w.path && w.path !== scan.repoRoot)
      .map((w) => [w.path, JSON.stringify([w.head, w.branch, w.sizeBytes, w.lastModifiedAt])]),
  );
}

export type PrunePreview = {
  summary: PruneResourcesResponse;
  confirm: () => Promise<Result<PruneResourcesResponse>>;
};

export async function previewPrune(
  client: Pick<ControlClient, "listResources" | "pruneResources">,
  resources: ResourcesResponse,
): Promise<Result<PrunePreview>> {
  const eligible = candidates(resources);
  if (!eligible.size) return failed("No stale worktrees to prune.");
  const dry = await client.pruneResources({ paths: [...eligible.keys()], dryRun: true });
  if (!dry.ok) return dry;
  if (
    dry.value.dryRun !== true ||
    !dry.value.ok ||
    !Array.isArray(dry.value.pruned) ||
    !Number.isFinite(dry.value.reclaimedBytes) ||
    dry.value.reclaimedBytes < 0 ||
    dry.value.pruned.some((path) => !eligible.has(path))
  )
    return failed("Unexpected prune preview. Refresh the disk scan.");
  const paths = [...new Set(dry.value.pruned)];
  let consumed = false;
  return {
    ok: true,
    value: {
      summary: dry.value,
      async confirm() {
        if (consumed || !paths.length) return failed("Preview the worktrees again.");
        consumed = true;
        const latest = await client.listResources();
        if (!latest.ok) return latest;
        const current = candidates(latest.value);
        if (
          latest.value.repoRoot !== resources.repoRoot ||
          paths.some((path) => current.get(path) !== eligible.get(path))
        )
          return failed("Worktrees changed. Refresh and preview again.");
        return client.pruneResources({ paths, dryRun: false });
      },
    },
  };
}

export async function deleteAccount(
  client: Pick<HostedMobileClient, "deleteAccount">,
  input: MobileAccountDeleteRequest,
) {
  const parsed = parseMobileAccountDeleteRequest(input);
  if (!parsed) return failed("Check your confirmation email and password.");
  const result = await client.deleteAccount(parsed);
  if (!result.ok && result.error.status === 401)
    return failed("Check your password or sign in again.");
  return result;
}

type WidgetClient = Pick<
  HostedMobileClient,
  "requestWidgetToken" | "registerLiveActivity" | "unregisterLiveActivity"
>;
type Activity = { runId: string; workspaceId: string; activityId: string };

/** One token per device family. Serialize issuance so an old workspace cannot rotate a newer token away. */
export function createWidgetRegistration() {
  let queue: Promise<unknown> = Promise.resolve();
  const activities = new Map<string, Activity>();
  const pendingRemoval = new Map<string, WidgetClient>();
  async function remove(client: WidgetClient, activityId: string) {
    pendingRemoval.set(activityId, client);
    const result = await client.unregisterLiveActivity(activityId);
    if (result.ok || result.error.status === 404) pendingRemoval.delete(activityId);
  }
  return {
    syncToken(
      client: WidgetClient,
      bridge: Pick<WidgetSyncController, "setWidgetToken">,
      serverOrigin: string,
      workspaceId: string,
      current: () => boolean,
    ) {
      const next = queue.then(async () => {
        if (!current()) return;
        const result = await client.requestWidgetToken(workspaceId);
        if (!result.ok || !current()) return;
        const { token, expiresAt } = result.value;
        const expiry = Date.parse(expiresAt);
        if (!token || !(expiry > Date.now())) return;
        const saved = await bridge.setWidgetToken({ token, serverOrigin, workspaceId });
        if (saved.ok) return expiry;
      });
      const saved = next.catch(() => undefined);
      queue = saved;
      return saved;
    },
    restore(records: Activity[]) {
      for (const a of records) if (!activities.has(a.runId)) activities.set(a.runId, a);
    },
    follows(runId: string, workspaceId: string | null) {
      return activities.get(runId)?.workspaceId === workspaceId;
    },
    async register(
      client: WidgetClient,
      handle: LiveActivityHandle,
      runId: string,
      workspaceId: string,
      environment: MobilePushEnvironment,
      redacted: boolean,
    ) {
      const { activityId, pushTokenHex } = handle;
      const old = activities.get(runId);
      if (old && old.activityId !== activityId) void remove(client, old.activityId);
      const entry = { activityId, runId, workspaceId };
      activities.set(runId, entry);
      // Local activity updates still work on devices without an APNs token.
      if (!pushTokenHex) return true;
      const saved = await client.registerLiveActivity({
        activityId,
        workspaceId,
        runId,
        pushToken: pushTokenHex,
        environment,
        redacted,
      });
      if (activities.get(runId) !== entry || !saved.ok) {
        if (activities.get(runId) === entry) activities.delete(runId);
        await remove(client, activityId);
        return false;
      }
      return true;
    },
    async unregister(client: WidgetClient, runId: string) {
      const entry = activities.get(runId);
      activities.delete(runId);
      if (entry) await remove(client, entry.activityId);
    },
    clear(client?: WidgetClient) {
      if (client) for (const a of activities.values()) void remove(client, a.activityId);
      else pendingRemoval.clear();
      activities.clear();
    },
    retryRemovals() {
      for (const [id, client] of pendingRemoval) void remove(client, id);
    },
  };
}
