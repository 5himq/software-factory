/**
 * factory-net's git proxy (`factory-net git-proxy`, go/factory-net) as a supervised subprocess
 * of `factory up --agents`, and the `GitProxy` client over its socket API (packages/net).
 *
 * - The control socket lives in a fresh private directory (mode 0700) under the system temp
 *   directory, because macOS caps Unix socket paths at 104 bytes and state directories are often
 *   deeper than that. Only this user can open it.
 * - If the proxy exits while the factory runs, it is restarted with a backoff (1 s doubling to
 *   30 s). A restart revokes every session (sessions live in the proxy's memory), so attempts in
 *   flight fail with a retryable git error and run again.
 * - Shutdown sends SIGTERM, waits up to 5 s, then SIGKILL, and removes the socket directory.
 * - The proxy's stderr is passed to `onLog` line by line. factory-net never logs credentials or
 *   session URLs; the lines are still redacted of anything shaped like a session path.
 *
 * **Kept for a coordinator** (`keepFor`, `factory up --serve-workers`; P2-R2a H4). An attempt on a
 * worker outlives a coordinator restart (ADR-0014), and so must its git session, and the session's
 * controller must stay reachable: the restarted coordinator extends, freezes and reads it.
 *
 * - The proxy runs detached, in a process group of its own, on a control socket kept in the
 *   state directory (`<state dir>/git-proxy/git.sock`, or a private directory under the system
 *   temp directory named after the state directory when that path is too long for a socket).
 * - It still exits when its stdin closes, and its stdin is held open by a small keeper that lives
 *   until its generation's deadline: the latest expiry of any session it was asked to open or
 *   extend, and while a coordinator supervises it, a minute ahead of now, kept moving. So
 *   a coordinator that dies, or stops with sessions live, leaves the proxy serving those sessions
 *   until they lapse on its own clock, and no longer.
 * - The next start in the same state directory takes it over (its pid and the socket answering),
 *   or starts a new one. An orderly stop with no session left stops it.
 * - Its stderr goes to `proxy.log` beside the socket (a pipe to a coordinator that died would end
 *   it), which is followed for `onLog`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createGitProxyClient, send } from "@agentrail/net";
import type { GitProxy, Result } from "@agentrail/workflow";
import { MAX_SOCKET_PATH } from "./coordinator-identity.ts";

import {
  checkoutRoot,
  type InstallPathOptions,
  installPrefix,
  isCompiled,
} from "./install-paths.ts";

export type GitProxySupervisorOptions = {
  /** The factory-net executable. */
  binary: string;
  /** Extra flags for `factory-net git-proxy`, such as `--git-docker-gateway <ip>`. */
  args?: readonly string[];
  onLog?: (line: string) => void;
  /** How long to wait for the control socket (default 30 s). */
  startTimeoutMs?: number;
  /** The first restart delay (default 1 s). */
  restartDelayMs?: number;
  /**
   * `factory up --serve-workers`: the state directory the proxy is kept for. It then outlives this
   * process while its sessions live, and the next start in that directory takes it over (above).
   * Without it, the proxy lives and dies with this process (solo `factory up`).
   */
  keepFor?: string;
  /** How long a kept proxy outlives a coordinator that stopped supervising it, with no session left (default 60 s). */
  keepaliveMs?: number;
};

export type SupervisedGitProxy = {
  proxy: GitProxy;
  socketPath: string;
  /** How many times the proxy was restarted after exiting. */
  restarts(): number;
  /** The running child's pid (tests). */
  pid(): number | undefined;
  close(): Promise<void>;
};

const executable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The factory-net binary (`factory-net.exe` on Windows) from the override, install, checkout or PATH. */
export function findFactoryNet(
  env: Record<string, string | undefined>,
  options: InstallPathOptions = {},
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (env.FACTORY_NET_BIN) return executable(env.FACTORY_NET_BIN) ? env.FACTORY_NET_BIN : undefined;
  const name = platform === "win32" ? "factory-net.exe" : "factory-net";
  const prefix = installPrefix(options.executablePath);
  const installed = prefix && join(prefix, "bin", name);
  if (installed) return executable(installed) ? installed : undefined;
  const checkout = join(checkoutRoot(options.checkoutRoot), "go/factory-net/bin", name);
  if (executable(checkout)) return checkout;
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (executable(candidate)) return candidate;
  }
  return undefined;
}

export const FACTORY_NET_MISSING = isCompiled
  ? "factory-net was not found. Extract the release archive with bin/factory-net next to factory, or set FACTORY_NET_BIN."
  : "factory-net was not found. Build it (cd go/factory-net && go build -o bin/factory-net ./cmd/factory-net), put it on PATH, or set FACTORY_NET_BIN.";

const redactLine = (line: string) => line.replace(/\/[A-Za-z0-9_-]{24,}/g, "/[redacted]");

export async function superviseGitProxy(
  options: GitProxySupervisorOptions,
): Promise<Result<SupervisedGitProxy>> {
  if (options.keepFor !== undefined) return keptGitProxy(options, options.keepFor);
  const dir = await mkdtemp(join(tmpdir(), "sf-git-"));
  const socketPath = join(dir, "git.sock");
  const log = (line: string) => options.onLog?.(redactLine(line));
  let child: ChildProcess | undefined;
  let stopping = false;
  let restarts = 0;
  let delay = options.restartDelayMs ?? 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function launch(): ChildProcess {
    const proc = spawn(
      options.binary,
      [
        "git-proxy",
        "--exit-on-stdin-close",
        "--socket",
        socketPath,
        "--git-port",
        "0",
        ...(options.args ?? []),
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    let buffer = "";
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) log(`git proxy: ${line}`);
      }
    });
    proc.once("exit", (code, signal) => {
      if (child !== proc) return;
      child = undefined;
      if (stopping) return;
      log(
        `git proxy exited (${signal ?? `code ${code}`}); restarting in ${Math.round(delay / 1000)} s`,
      );
      timer = setTimeout(async () => {
        if (stopping) return;
        restarts++;
        await rm(socketPath, { force: true });
        child = launch();
        const up = await ready(child);
        if (up.ok) delay = options.restartDelayMs ?? 1000;
        else log(`git proxy did not restart: ${up.error.message}`);
      }, delay);
      timer.unref?.();
      delay = Math.min(delay * 2, 30_000);
    });
    proc.once("error", (error) => log(`git proxy: ${error.message}`));
    return proc;
  }

  async function ready(proc: ChildProcess): Promise<Result<void>> {
    const deadline = Date.now() + (options.startTimeoutMs ?? 30_000);
    while (Date.now() < deadline) {
      if (existsSync(socketPath)) return { ok: true, value: undefined };
      if (proc.exitCode !== null || proc.signalCode !== null)
        return {
          ok: false,
          error: {
            code: "git_proxy_exited",
            message: `factory-net exited (${proc.signalCode ?? `code ${proc.exitCode}`})`,
          },
        };
      await new Promise((r) => setTimeout(r, 25));
    }
    return {
      ok: false,
      error: { code: "git_proxy_timeout", message: "factory-net did not open its socket" },
    };
  }

  async function stop() {
    stopping = true;
    clearTimeout(timer);
    const proc = child;
    child = undefined;
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      const exited = new Promise<void>((done) => proc.once("exit", () => done()));
      proc.kill("SIGTERM");
      const killer = setTimeout(() => proc.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(killer);
    }
    await rm(dir, { recursive: true, force: true });
  }

  child = launch();
  const first = await ready(child);
  if (!first.ok) {
    await stop();
    return first;
  }
  return {
    ok: true,
    value: {
      proxy: createGitProxyClient({ socketPath }),
      socketPath,
      restarts: () => restarts,
      pid: () => child?.pid,
      close: stop,
    },
  };
}

// ─── Kept for a coordinator (P2-R2a H4) ──────────────────────────────────────────────────────────

/**
 * Runs the proxy with its stdin on a FIFO that a keeper holds open until the deadline file's
 * time (epoch seconds) has passed. `exec` makes the shell the proxy, so the pid this starts is the
 * proxy's, and the leader of the group the keeper is in too.
 */
// Only this literal is shell source. All variable inputs are positional arguments.
const KEEPER = `bin=$1 sock=$2 deadline=$3 fifo=$4
shift 4
rm -f "$fifo" && mkfifo -m 600 "$fifo" || exit 1
(rm -f "$fifo"
 while :; do
  until=$(cat "$deadline" 2>/dev/null) || exit 0
  now=$(date +%s)
  [ "$now" -lt "$until" ] 2>/dev/null || exit 0
  sleep $((until - now))
 done) > "$fifo" &
exec "$bin" git-proxy --exit-on-stdin-close --socket "$sock" --git-port 0 "$@" < "$fifo"`;

type KeptState = { pid?: number; sessionsUntil?: number; generation?: string };
export const GIT_PROXY_PERSISTENCE = "git_proxy_persistence";

/**
 * Where the proxy kept for a state directory lives: `<state dir>/git-proxy`, or a private
 * directory under the system temp directory, named after the state directory, when a socket path
 * in the state directory would be too long.
 */
export function keptGitProxyDir(stateDir: string): string {
  const inState = join(resolve(stateDir), "git-proxy");
  return Buffer.byteLength(join(inState, "git.sock")) <= MAX_SOCKET_PATH
    ? inState
    : join(
        tmpdir(),
        `sf-git-${createHash("sha256").update(resolve(stateDir)).digest("hex").slice(0, 16)}`,
      );
}

/** The kept proxy's private directory for a state directory, made or checked (0700, this user's). */
function keepDir(stateDir: string): string {
  const dir = keptGitProxyDir(stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  const uid = process.getuid?.();
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid))
    throw new Error(`${dir} isn't a directory of this user's: the git proxy can't be kept there`);
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  return dir;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

async function keptGitProxy(
  options: GitProxySupervisorOptions,
  keepFor: string,
): Promise<Result<SupervisedGitProxy>> {
  let dir: string;
  try {
    dir = keepDir(keepFor);
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "git_proxy_dir",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
  const socketPath = join(dir, "git.sock");
  const stateFile = join(dir, "proxy.json");
  const deadlinePath = (generation: string | undefined) =>
    join(dir, generation === undefined ? "deadline" : `deadline-${generation}`);
  const logFile = join(dir, "proxy.log");
  const fifo = join(dir, "keep.fifo");
  const keepaliveMs = options.keepaliveMs ?? 60_000;
  const log = (line: string) => options.onLog?.(redactLine(line));
  let state: KeptState = {};
  try {
    state = JSON.parse(readFileSync(stateFile, "utf8")) as KeptState;
  } catch {
    // Nothing kept yet.
  }
  let generation =
    typeof state.generation === "string" && /^[a-f0-9-]{36}$/.test(state.generation)
      ? state.generation
      : undefined;
  let sessionsUntil = Number.isSafeInteger(state.sessionsUntil)
    ? (state.sessionsUntil as number)
    : 0;
  let pid: number | undefined;
  let child: ChildProcess | undefined;
  let stopping = false;
  let restarts = 0;
  let delay = options.restartDelayMs ?? 1000;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let logOffset = 0;
  let logBuffer = "";

  const save = (expires = sessionsUntil) => {
    const temp = `${stateFile}.${process.pid}.tmp`;
    const snapshot = { pid, sessionsUntil: expires, generation };
    writeFileSync(temp, JSON.stringify(snapshot), { mode: 0o600 });
    renameSync(temp, stateFile);
  };
  /** The keeper's deadline: every session's expiry, and a keepalive while supervised. */
  const writeDeadline = (expires = sessionsUntil) => {
    const deadlineFile = deadlinePath(generation);
    const until = Math.max(expires, stopping ? 0 : Date.now() + keepaliveMs);
    const temp = `${deadlineFile}.${process.pid}.tmp`;
    writeFileSync(temp, `${Math.ceil(until / 1000)}\n`, { mode: 0o600 });
    renameSync(temp, deadlineFile);
  };
  const keep = (what: () => void): Result<void> => {
    try {
      what();
      return { ok: true, value: undefined };
    } catch (error) {
      const message = `can't write Git proxy keeper metadata in ${dir}: ${error instanceof Error ? error.message : String(error)}`;
      log(`git proxy: ${message}`);
      return { ok: false, error: { code: GIT_PROXY_PERSISTENCE, message } };
    }
  };
  /** Whether a proxy answers on the socket (any HTTP answer will do). */
  const answers = async () =>
    (
      await send({
        socketPath,
        method: "GET",
        path: "/git/sessions/sf-probe/pushes",
        timeoutMs: 2000,
      })
    ).ok;

  function follow() {
    try {
      const size = statSync(logFile).size;
      if (size < logOffset) logOffset = 0;
      if (size === logOffset) return;
      const fd = openSync(logFile, "r");
      try {
        const chunk = Buffer.alloc(Math.min(size - logOffset, 1 << 20));
        const read = readSync(fd, chunk, 0, chunk.length, logOffset);
        logOffset += read;
        logBuffer += chunk.subarray(0, read).toString("utf8");
      } finally {
        closeSync(fd);
      }
      for (let nl = logBuffer.indexOf("\n"); nl !== -1; nl = logBuffer.indexOf("\n")) {
        const line = logBuffer.slice(0, nl).trim();
        logBuffer = logBuffer.slice(nl + 1);
        if (line) log(`git proxy: ${line}`);
      }
    } catch {
      // No log yet.
    }
  }

  function exited(why: string, wasReady = true) {
    const retired = deadlinePath(generation);
    keep(() => rmSync(retired, { force: true }));
    pid = undefined;
    child = undefined;
    if (stopping) return;
    log(`git proxy exited (${why}); restarting in ${Math.round(delay / 1000)} s`);
    if (wasReady) scheduleRestart();
  }

  function scheduleRestart() {
    if (stopping || restartTimer !== undefined) return;
    restartTimer = setTimeout(async () => {
      restartTimer = undefined;
      if (stopping) return;
      restarts++;
      const up = await launch();
      if (up.ok) delay = options.restartDelayMs ?? 1000;
      else {
        log(`git proxy did not restart: ${up.error.message}`);
        scheduleRestart();
      }
    }, delay);
    restartTimer.unref?.();
    delay = Math.min(delay * 2, 30_000);
  }

  async function launch(): Promise<Result<void>> {
    const retired = deadlinePath(generation);
    generation = randomUUID();
    const deadlineFile = deadlinePath(generation);
    // Sessions only live in their original proxy. A replacement has an independent keeper.
    sessionsUntil = 0;
    const prepared = keep(() => {
      rmSync(retired, { force: true });
      rmSync(socketPath, { force: true });
      writeDeadline();
    });
    if (!prepared.ok) return prepared;
    logOffset = 0;
    logBuffer = "";
    let proc: ChildProcess;
    try {
      const err = openSync(logFile, "w", 0o600);
      try {
        proc = spawn(
          "/bin/sh",
          [
            "-c",
            KEEPER,
            "sf-git-proxy",
            options.binary,
            socketPath,
            deadlineFile,
            fifo,
            ...(options.args ?? []),
          ],
          { shell: false, detached: true, stdio: ["ignore", "ignore", err] },
        );
      } finally {
        closeSync(err);
      }
    } catch (error) {
      return { ok: false, error: { code: "git_proxy_spawn", message: String(error) } };
    }
    proc.unref();
    child = proc;
    pid = proc.pid;
    const abandon = () => {
      if (child !== proc) return;
      child = undefined;
      pid = undefined;
      if (proc.pid !== undefined) killGroup(proc.pid);
      keep(() => rmSync(deadlineFile, { force: true }));
    };
    let ready = false;
    proc.once("exit", (code, signal) => {
      if (child !== proc) return;
      if (proc.pid !== undefined) killGroup(proc.pid);
      exited(signal ?? `code ${code}`, ready);
    });
    proc.once("error", (error) => log(`git proxy: ${error.message}`));
    const saved = keep(save);
    if (!saved.ok) {
      abandon();
      return saved;
    }
    const deadline = Date.now() + (options.startTimeoutMs ?? 30_000);
    while (Date.now() < deadline) {
      if (existsSync(socketPath) && (await answers()) && child === proc) {
        ready = true;
        return { ok: true, value: undefined };
      }
      if (proc.pid === undefined || proc.exitCode !== null || proc.signalCode !== null) {
        follow();
        abandon();
        return {
          ok: false,
          error: {
            code: "git_proxy_exited",
            message: `factory-net exited (${proc.signalCode ?? `code ${proc.exitCode}`})`,
          },
        };
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    abandon();
    return {
      ok: false,
      error: { code: "git_proxy_timeout", message: "factory-net did not open its socket" },
    };
  }

  // Take over the proxy a previous start left running, or start one.
  const left = state.pid;
  if (
    left !== undefined &&
    Number.isSafeInteger(left) &&
    left > 0 &&
    alive(left) &&
    (await answers())
  ) {
    pid = left;
    const kept = keep(writeDeadline);
    if (!kept.ok) return kept;
    try {
      logOffset = statSync(logFile).size;
    } catch {
      logOffset = 0;
    }
    log(`git proxy: took over the one a previous start left running (pid ${left})`);
  } else {
    const first = await launch();
    if (!first.ok) {
      stopping = true;
      clearTimeout(restartTimer);
      if (pid !== undefined) killGroup(pid);
      return first;
    }
  }

  // While supervised: the keepalive moves, the log is followed, and a proxy that exits is
  // restarted (one taken over isn't this process's child: its pid is watched).
  const ticker = setInterval(
    () => {
      if (pid !== undefined) keep(writeDeadline);
      follow();
    },
    Math.max(1000, Math.floor(keepaliveMs / 3)),
  );
  ticker.unref?.();
  const watcher = setInterval(() => {
    follow();
    if (!stopping && child === undefined && pid !== undefined && !alive(pid)) exited("gone");
  }, 1000);
  watcher.unref?.();

  /** Acknowledged sessions must have both the keeper's deadline and the takeover state on disk. */
  const prepareSession = (expiresAt: number): Result<void> => {
    if (stopping || pid === undefined)
      return { ok: false, error: { code: "unavailable", message: "the Git proxy is unavailable" } };
    if (expiresAt <= sessionsUntil) return { ok: true, value: undefined };
    const saved = keep(() => {
      // If saving the state fails, a longer keeper deadline is harmless. A retry at the
      // same expiry must still write both files before asking the proxy to extend the session.
      writeDeadline(expiresAt);
      save(expiresAt);
    });
    if (saved.ok) sessionsUntil = expiresAt;
    return saved;
  };
  const proxy = createGitProxyClient({ socketPath, prepareSession });

  async function stop() {
    if (stopping) return;
    stopping = true;
    clearTimeout(restartTimer);
    clearInterval(ticker);
    clearInterval(watcher);
    follow();
    const running = pid;
    if (sessionsUntil > Date.now() && running !== undefined) {
      // Sessions may still be in use by attempts that outlive this coordinator: the proxy
      // serves them until the last one lapses, and the next start takes it over.
      keep(writeDeadline);
      log(
        `git proxy: left running for its sessions until ${new Date(sessionsUntil).toISOString()} (pid ${running})`,
      );
      return;
    }
    if (running !== undefined) {
      killGroup(running, "SIGTERM");
      const until = Date.now() + 5000;
      while (alive(running) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
      if (alive(running)) killGroup(running, "SIGKILL");
    }
    await rm(dir, { recursive: true, force: true });
  }

  return {
    ok: true,
    value: {
      proxy,
      socketPath,
      restarts: () => restarts,
      pid: () => pid,
      close: stop,
    },
  };
}

/** Signals the kept proxy's process group (the proxy and its keeper). */
function killGroup(pid: number, signal: NodeJS.Signals = "SIGTERM") {
  try {
    process.kill(-pid, signal);
  } catch {
    // Gone already.
  }
}
