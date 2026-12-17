import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noCapabilities, SandboxError, type SandboxProvider } from "./index.ts";
import { referenceProvider, rejectHostResources } from "./reference.ts";
import { capture } from "./transport.ts";

// Docker Desktop also returns a loopback URL. Keep the local provider's provenance
// on the URL object passed from sandbox.expose to the worker's publisher.
const localPreviewTargets = new WeakSet<URL>();

export function isLocalPreviewTarget(target: URL): boolean {
  return localPreviewTargets.has(target);
}

/** Host process for trusted development workloads. This provides no isolation. */
export function createLocalProvider(
  options: { /** Defaults to this host; tests set it. */ platform?: NodeJS.Platform } = {},
): SandboxProvider {
  return referenceProvider({
    id: "local",
    isolation: "direct",
    capabilities: { ...noCapabilities, exposedPorts: true },
    async provision(_id, spec) {
      // The process wrapper needs process groups and select() on a pipe, and gates run /bin/sh.
      if ((options.platform ?? process.platform) === "win32")
        throw new SandboxError(
          "unsupported",
          "Local isolation needs a POSIX host and does not run on Windows. Use Docker isolation, or run inside WSL.",
        );
      rejectHostResources(spec);
      await capture({
        command: "python3",
        args: ["-c", "import sys; assert sys.version_info >= (3, 12)"],
      });
      const root = await mkdtemp(join(await realpath(tmpdir()), "sf-p0-06-local-"));
      return {
        root,
        async expose(port) {
          const target = new URL(`http://127.0.0.1:${port}`);
          localPreviewTargets.add(target);
          return target;
        },
        invoke: ([command, ...args]) => {
          if (command === undefined) throw new Error("Missing local command");
          // The child receives no ambient HOME, agent socket, or provider API credentials.
          return { command, args, env: { PATH: process.env.PATH } };
        },
        destroy: () => rm(root, { recursive: true, force: true }),
      };
    },
  });
}
