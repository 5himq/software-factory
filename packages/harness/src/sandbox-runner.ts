import type { Sandbox } from "@agentrail/sandbox";
import type { ProcessRunner, ProcessSignal } from "./process.ts";

export interface SandboxRunnerOptions {
  /**
   * The workspace root's absolute path inside the sandbox. With it, a spawn
   * may give an absolute `cwd` under the root, which is passed to the sandbox
   * as the workspace-relative path it requires. Harnesses that key state by
   * their absolute working directory (Claude Code's `projects/<cwd>/`) need
   * the absolute form in `SessionSpec.cwd`.
   */
  readonly root?: string;
}

export function sandboxProcessRunner(
  sandbox: Sandbox,
  options: SandboxRunnerOptions = {},
): ProcessRunner {
  const toWorkspace = (cwd: string): string => {
    const root = options.root?.replace(/(^|[^/])\/+$/, "$1");
    if (!root || !cwd.startsWith("/")) return cwd;
    if (cwd === root) return ".";
    if (cwd.startsWith(`${root}/`)) return cwd.slice(root.length + 1);
    // Outside the workspace: the sandbox refuses it with its own error.
    return cwd;
  };
  return {
    async spawn(spec) {
      try {
        const process = await sandbox.exec([spec.command, ...spec.args], {
          cwd: toWorkspace(spec.cwd),
          env: spec.env,
          ...(spec.interactiveStdin ? { interactiveStdin: true } : {}),
          envMode: "replace",
          ...(spec.stdin !== undefined ? { stdin: spec.stdin } : {}),
        });
        const writeStdin = process.writeStdin?.bind(process);
        return {
          ok: true,
          process: {
            ...(writeStdin
              ? {
                  writeStdin: (line: string) => writeStdin(new TextEncoder().encode(line)),
                }
              : {}),
            stdout: process.stdout,
            stderr: process.stderr,
            exit: process.exit.then(
              ({ code }) => ({ code, signal: null }),
              () => ({ code: null, signal: null }),
            ),
            kill(signal: ProcessSignal) {
              // Each request starts immediately so the driver can escalate
              // while an earlier call to SandboxProcess.kill awaits exit.
              void (async () => {
                try {
                  await process.kill(signal);
                } catch {
                  // The driver bounds its wait and can escalate on schedule.
                }
              })();
            },
          },
        };
      } catch (error) {
        return {
          ok: false,
          error: { message: error instanceof Error ? error.message : String(error) },
        };
      }
    },
  };
}
