import type { Serve } from "@agentrail/server";
import { createRelayApp, type RelayOptions } from "./server.ts";

export * from "./client.ts";
export * from "./e2e-pairing.ts";
export * from "./server.ts";
export * from "./signing.ts";
export * from "./sqlite.ts";
export * from "./storage.ts";

/** Library entry for factory relay serve. The composition root owns the store and listener adapter. */
export async function serveRelay(
  options: RelayOptions & { serve: Serve; hostname?: string; port?: number },
) {
  const { app, sweep } = createRelayApp(options);
  sweep();
  const server = await options.serve({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 8080,
    fetch: app.fetch,
  });
  const timer = setInterval(sweep, 60000);
  timer.unref();
  return {
    ...server,
    async close() {
      clearInterval(timer);
      await server.close();
    },
  };
}
