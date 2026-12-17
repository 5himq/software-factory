import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PtyProcess, PtySpawner, PtySpawnOptions } from "../src/pty-backend.ts";

/** Temporary directories, by their real path as Git reports it. `clean` removes them all. */
export function tempDirs() {
  const dirs: string[] = [];
  return {
    make(): string {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "sf-daemon-")));
      dirs.push(dir);
      return dir;
    },
    clean() {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function until(what: string, check: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type FakeProcess = PtyProcess & {
  options: PtySpawnOptions;
  written: string[];
  sizes: [number, number][];
  signals: string[];
  output(data: string): void;
  exit(code: number): void;
};

/** A spawner whose processes do only what the test tells them to. */
export function fakeSpawner(): PtySpawner & { processes: FakeProcess[]; last(): FakeProcess } {
  const processes: FakeProcess[] = [];
  return {
    processes,
    last() {
      const process = processes.at(-1);
      if (!process) throw new Error("nothing was spawned");
      return process;
    },
    spawn(options) {
      let data = (_: string) => {};
      let exit = (_: number) => {};
      const fake: FakeProcess = {
        pid: 1,
        options,
        written: [],
        sizes: [],
        signals: [],
        write: (text) => void fake.written.push(text),
        resize: (cols, rows) => void fake.sizes.push([cols, rows]),
        kill(signal = "SIGTERM") {
          fake.signals.push(signal);
          exit(129);
        },
        onData(listener) {
          data = listener;
        },
        onExit(listener) {
          exit = listener;
        },
        output: (text) => data(text),
        exit: (code) => exit(code),
      };
      processes.push(fake);
      return fake;
    },
  };
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

/** A repository with one commit on `main`. */
export function initRepo(dir: string, files: Record<string, string> = {}): string {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), "hello\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}
