import type { KmsProvider } from "@agentrail/blobs";
import {
  guardSinkCall,
  type PlacementChecker,
  type PlacementRegistry,
  type PlacementScope,
  type SinkTarget,
} from "@agentrail/residency";
import type { EventStore, StoreTransaction } from "@agentrail/store";
import type { BlobStore } from "@agentrail/workflow";

export interface HostedPlacement {
  checker: PlacementChecker & Partial<Pick<PlacementRegistry, "lookup">>;
  cellId: string;
  region: string;
}
type Target =
  | { sink: "database" | "blob_store" | "kms" }
  | { sink: "push_delivery"; payload: unknown };
export function hostedSinks(options?: HostedPlacement) {
  const generations = new Map<string, number>();
  async function call<T>(
    binding: PlacementScope,
    target: Target,
    work: () => Promise<T>,
  ): Promise<T> {
    if (!options) return work();
    const scope: PlacementScope = {
      tenantId: binding.tenantId,
      ...(binding.teamId !== undefined && { teamId: binding.teamId }),
    };
    const { checker, cellId, region } = options;
    const key = JSON.stringify([scope.tenantId, scope.teamId]);
    const placement = await checker.resolve(scope);
    if (!placement) throw Error("missing_placement");
    // A tenant's placement moves: the registry only accepts increasing generations, so the
    // authoritative generation is the one resolved now. Keep the last confirmed one only to
    // refuse a resolve that is older than it, which is a stale read of the registry.
    const confirmed = generations.get(key);
    if (confirmed !== undefined && placement.generation < confirmed)
      throw Error("stale_generation");
    const generation = placement.generation;
    const decision = await checker.verify({
      scope,
      sink: target.sink,
      targetCellId: cellId,
      targetRegion: region,
      expectedGeneration: generation,
    });
    if (!decision.ok) throw Error(decision.code);
    const fence = { tenantId: scope.tenantId, cellId, region, generation };
    const result = await guardSinkCall(
      { lookup: checker.lookup ? (scope) => checker.lookup!(scope) : () => decision.placement },
      scope,
      { ...target, fence } satisfies SinkTarget,
      () => {
        if ((generations.get(key) ?? generation) > generation) throw Error("stale_generation");
        generations.set(key, generation);
        return work();
      },
    );
    if (!result.ok) throw Error(result.code);
    return result.value;
  }
  function transaction(scope: PlacementScope, tx: StoreTransaction): StoreTransaction {
    if (!options) return tx;
    return new Proxy(tx, {
      get(target, prop: keyof StoreTransaction) {
        const method = target[prop];
        if (typeof method !== "function") return method;
        return (...args: unknown[]) =>
          call(scope, { sink: "database" }, () => Reflect.apply(method, target, args));
      },
    });
  }
  function store(scope: PlacementScope, db: EventStore): EventStore {
    if (!options) return db;
    return {
      close: () => db.close(),
      transaction: (fn) =>
        call(scope, { sink: "database" }, () => db.transaction((tx) => fn(transaction(scope, tx)))),
    };
  }
  function blobs(scope: PlacementScope, adapter: BlobStore): BlobStore {
    return {
      put: (...args) => call(scope, { sink: "blob_store" }, () => adapter.put(...args)),
      get: (...args) => call(scope, { sink: "blob_store" }, () => adapter.get(...args)),
    };
  }
  function kms(provider: () => KmsProvider): KmsProvider {
    return {
      generateDataKey: (ctx) => call(ctx, { sink: "kms" }, () => provider().generateDataKey(ctx)),
      decryptDataKey: (ctx, key) =>
        call(ctx, { sink: "kms" }, () => provider().decryptDataKey(ctx, key)),
      wrap: (ctx, data) => call(ctx, { sink: "kms" }, () => provider().wrap(ctx, data)),
      unwrap: (ctx, key) => call(ctx, { sink: "kms" }, () => provider().unwrap(ctx, key)),
      rewrap: (ctx, key, version) =>
        call(ctx, { sink: "kms" }, () => provider().rewrap(ctx, key, version)),
    };
  }
  return { call, transaction, store, blobs, kms };
}
