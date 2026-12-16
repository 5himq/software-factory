import type { LiveActivityDriver } from "@agentrail/notify";
import type { CoreSource } from "@agentrail/server";
import { TERMINAL } from "@agentrail/workflow";
import type { Catalog } from "./model.ts";
import type { HostedDirectory } from "./scim.ts";

type CatalogAccess = <T>(write: boolean, fn: (s: Catalog) => Promise<T>) => Promise<T>;

// Coalesce projections while a provider call is in flight. Never hold the
// catalog lock during delivery or remove a registration that replaced it.
export function watchActivities(
  workspaceId: string,
  source: CoreSource,
  catalog: CatalogAccess,
  driver: LiveActivityDriver,
  directory?: HostedDirectory,
) {
  async function publish() {
    const rows = await catalog(false, async (s) => {
      const members = s.workspaces.find((w) => w.id === workspaceId)?.members;
      return (s.deviceFamilies ?? []).flatMap((f) => {
        if (
          f.until <= Date.now() ||
          !members?.some((m) => m.userId === f.userId) ||
          (directory && !directory.eligible(f.userId, f.generation))
        )
          return [];
        return (f.liveActivities ?? []).filter((row) => row.workspaceId === workspaceId);
      });
    });
    for (const row of rows) {
      if ((await source.restrictedRun?.(row.runId)) ?? true) continue;
      const run = (await source.getRun(row.runId))?.run;
      if (!run || run.workflow.name.startsWith("sre.") || row.sentAt === run.updatedAt) continue;
      const end = TERMINAL.has(run.status);
      const state = {
        runId: run.id,
        status: run.status,
        updatedAt: run.updatedAt,
        ...(!row.redacted && {
          stage: run.currentStage,
          passed: run.gates.passed,
          total: run.gates.total,
        }),
      };
      const live = await catalog(false, async (s) =>
        s.deviceFamilies?.find(
          (f) =>
            f.until > Date.now() &&
            (!directory || directory.eligible(f.userId, f.generation)) &&
            f.liveActivities?.some((r) => r.registrationId === row.registrationId) &&
            s.workspaces.some(
              (w) => w.id === workspaceId && w.members.some((m) => m.userId === f.userId),
            ),
        ),
      );
      if (!live) continue;
      const revoked = new AbortController();
      const off = directory?.onRevoked(live.userId, () => revoked.abort());
      const result = await driver
        .send(
          row,
          { event: end ? "end" : "update", state },
          AbortSignal.any([revoked.signal, AbortSignal.timeout(10000)]),
        )
        .finally(off);
      if (!result.ok && !result.pruneToken) continue;
      await catalog(true, async (s) => {
        const family = s.deviceFamilies?.find(
          (f) => f.device.deviceSessionId === live.device.deviceSessionId,
        );
        const current = family?.liveActivities?.find(
          (r) => r.registrationId === row.registrationId,
        );
        if (!family?.liveActivities || !current) return;
        if (end || !result.ok)
          family.liveActivities = family.liveActivities.filter((r) => r !== current);
        else current.sentAt = run.updatedAt;
      });
    }
  }
  let pending: Promise<void> | undefined;
  let dirty = false;
  function wake() {
    dirty = true;
    pending ??= (async () => {
      try {
        while (dirty) {
          dirty = false;
          await publish();
        }
      } catch {
        console.error("Live Activity delivery unavailable");
      } finally {
        pending = undefined;
      }
    })();
  }
  const unsubscribe = source.subscribe(wake);
  wake();
  return {
    wake,
    async close() {
      unsubscribe();
      await pending;
    },
  };
}
