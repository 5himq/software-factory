import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

const MAX_OUTPUT_CHARS = 16 * 1024 * 1024;

export type CommandOutcome = {
  ok: boolean;
  /** Absent when the command was killed or never started. */
  code?: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

/** Runs a command to its end, or kills it with everything it started when time runs out. */
export function runCommand(
  argv: readonly string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number; stdin?: string },
): Promise<CommandOutcome> {
  const [file, ...args] = argv;
  if (!file) throw new Error("the command is empty");
  return new Promise((resolve) => {
    const group = process.platform !== "win32";
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      detached: group,
      windowsHide: true,
    });
    const text = { stdout: "", stderr: "" };
    let timedOut = false;
    const kill = () => {
      try {
        if (group && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    };
    for (const name of ["stdout", "stderr"] as const) {
      const decoder = new StringDecoder("utf8");
      child[name].on("data", (bytes: Buffer) => {
        if (text[name].length < MAX_OUTPUT_CHARS) text[name] += decoder.write(bytes);
      });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);
    let settled = false;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (drainTimer) clearTimeout(drainTimer);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        ok: code === 0 && !timedOut,
        ...(code === null ? {} : { code }),
        ...text,
        timedOut,
      });
    };
    child.on("error", (error) => {
      text.stderr += error.message;
      finish(null);
    });
    // Resolve shortly after `exit` even if a background child keeps stdout/stderr open.
    child.on("exit", (code) => {
      drainTimer = setTimeout(() => finish(code), 50);
      drainTimer.unref?.();
    });
    child.on("close", finish);
    child.stdin.on("error", () => {});
    child.stdin.end(options.stdin ?? "");
  });
}
