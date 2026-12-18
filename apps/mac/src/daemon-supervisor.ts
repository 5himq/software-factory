/**
 * Runs `factoryd`, the workspace daemon that owns terminals, worktrees and the Session Vault
 * (ADR-0030, section 1), and keeps track of it.
 *
 * It differs from the engine's supervisor (supervisor.ts) because the daemon outlives the app:
 * - It is started in its own process group, with its output in a file rather than a pipe, so
 *   quitting the app neither signals it nor breaks its output.
 * - Its address and token are remembered in the Keychain store, so the next launch attaches to
 *   the daemon that is already running instead of starting a second one.
 * - A daemon that stops answering is reported, never killed: a kill would end every terminal.
 *
 * The daemon's side of the contract: `factory daemon --port <n> --ready-json --token-stdin`
 * reads its bearer token as one line on standard input, binds 127.0.0.1, and prints the engine's
 * ready line. The token is 256 random bits, new for every daemon. It never goes on a command
 * line, which any local process can read, nor in the environment, which every terminal the
 * daemon starts would inherit.
 */
import { spawn as spawnChild } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readSync } from "node:fs";
import { dirname } from "node:path";
import { type ChildLike, type EngineSupervisor, parseReady } from "./supervisor.ts";

export type DaemonState =
  | "idle"
  | "starting"
  | "running"
  /** Alive, but its health check fails. */
  | "unresponsive"
  | "restarting"
  | "stopping"
  | "stopped"
  /** This `factory` has no daemon. */
  | "unavailable";

export type DaemonStatus = {
  state: DaemonState;
  url?: string;
  pid?: number;
  version?: string;
  activeSessions?: number;
  uptimeMs?: number;
  /** True when an earlier launch of the app started it. */
  attached: boolean;
  restarts: number;
  retryInMs?: number;
  lastExit?: { code: number | null; signal: string | null; at: number };
};

/** What a client needs to talk to the daemon. Never log it, and never hand it to a page. */
export type DaemonConnection = { url: string; token: string };

export type DaemonSpawn = (
  command: string,
  args: string[],
  options: {
    env?: Record<string, string | undefined> | undefined;
    cwd?: string | undefined;
    /** Written to the child's standard input, which is then closed. */
    stdin: string;
  },
) => ChildLike;

/** Where the running daemon is remembered between launches (the Keychain store). */
export interface DaemonMemory {
  get(): string | null;
  /** Returns `false` if the credential could not be persisted (e.g. Keychain unavailable). */
  set(value: string): boolean | void;
  clear(): void;
}

export interface DaemonSupervisorOptions {
  /** The `factory` executable and its prefix, as for the engine. */
  command: string[];
  /** Arguments after the daemon's own flags, such as `["--state-dir", dir]`. */
  args?: string[];
  env?: Record<string, string | undefined>;
  cwd?: string;
  spawn: DaemonSpawn;
  memory?: DaemonMemory;
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  log?: (line: string) => void;
  onStatus?: (status: DaemonStatus) => void;
  newToken?: () => string;
  /** Signals an attached daemon, which isn't our child. Returns false when it is gone. */
  signal?: (pid: number, signal: "SIGTERM" | "SIGKILL" | 0) => boolean;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  stableMs?: number;
  startTimeoutMs?: number;
  killTimeoutMs?: number;
  /** Default 10 s. */
  healthIntervalMs?: number;
  healthTimeoutMs?: number;
  /** Failed checks in a row before it counts as unresponsive. Default 3. */
  healthFailures?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => () => void;
}

const HEALTH_PATH = "/api/daemon/health";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;
/** How a `factory` from before the daemon refuses the command. */
const NO_DAEMON = /unknown (?:command: daemon|option: --(?:ready-json|token-stdin))\b/;

/** 256 random bits, URL-safe. */
export const createDaemonToken = (): string => randomBytes(32).toString("base64url");

type Health = { version: string; pid: number; activeSessions: number; uptimeMs: number };

async function readHealth(res: Response): Promise<Health | undefined> {
  const body = (await res.json()) as Record<string, unknown> | null;
  const count = (n: unknown): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (body?.ok !== true || typeof body.version !== "string") return;
  const { version, pid, activeSessions, uptimeMs } = body;
  if (!count(pid) || pid === 0 || !count(activeSessions) || !count(uptimeMs)) return;
  return { version, pid, activeSessions, uptimeMs };
}

const signalProcess = (pid: number, signal: "SIGTERM" | "SIGKILL" | 0): boolean => {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export function superviseDaemon(options: DaemonSupervisorOptions) {
  const doFetch = options.fetch ?? fetch;
  const log = options.log ?? (() => {});
  const now = options.now ?? Date.now;
  const signal = options.signal ?? signalProcess;
  const setTimer =
    options.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    });
  const minBackoff = options.minBackoffMs ?? 1000;
  const maxBackoff = options.maxBackoffMs ?? 30_000;
  const stableMs = options.stableMs ?? 60_000;
  const startTimeoutMs = options.startTimeoutMs ?? 20_000;
  const killTimeoutMs = options.killTimeoutMs ?? 10_000;
  const healthIntervalMs = options.healthIntervalMs ?? 10_000;
  const healthTimeoutMs = options.healthTimeoutMs ?? 5000;
  const healthFailures = options.healthFailures ?? 3;

  let status: DaemonStatus = { state: "idle", attached: false, restarts: 0 };
  let connection: DaemonConnection | undefined;
  let child: ChildLike | undefined;
  let health: Health | undefined;
  let attached = false;
  let startedAt = 0;
  let restarts = 0;
  let failures = 0;
  let missed = 0;
  let lastExit: DaemonStatus["lastExit"];
  let cancelRetry: (() => void) | undefined;
  let cancelStart: (() => void) | undefined;
  let cancelPoll: (() => void) | undefined;
  /** True only when the current connection was recalled or persisted to `options.memory`. */
  let persisted = false;
  /** Changes whenever the daemon we follow does, so a late answer about an old one is ignored. */
  let generation = 0;

  function emit(state: DaemonState, extra: { pid?: number | undefined; retryInMs?: number } = {}) {
    const pid = health?.pid ?? extra.pid ?? child?.pid;
    status = {
      state,
      attached,
      restarts,
      ...(connection ? { url: connection.url } : {}),
      ...(pid === undefined ? {} : { pid }),
      ...(health
        ? {
            version: health.version,
            activeSessions: health.activeSessions,
            uptimeMs: health.uptimeMs,
          }
        : {}),
      ...(extra.retryInMs === undefined ? {} : { retryInMs: extra.retryInMs }),
      ...(lastExit ? { lastExit } : {}),
    };
    options.onStatus?.({ ...status });
  }

  function forget() {
    generation++;
    cancelStart?.();
    cancelStart = undefined;
    cancelPoll?.();
    cancelPoll = undefined;
    connection = undefined;
    health = undefined;
    missed = 0;
    attached = false;
    persisted = false;
  }

  type CheckResult =
    | { kind: "ok"; health: Health }
    | { kind: "rejected" }
    | { kind: "inconclusive" };

  async function probe(to: DaemonConnection): Promise<CheckResult> {
    try {
      const res = await doFetch(new URL(HEALTH_PATH, to.url), {
        headers: { authorization: `Bearer ${to.token}` },
        signal: AbortSignal.timeout(healthTimeoutMs),
        redirect: "error",
      });
      if (!res.ok) {
        await res.body?.cancel();
        return res.status === 401 || res.status === 403 || res.status === 404
          ? { kind: "rejected" }
          : { kind: "inconclusive" };
      }
      const parsed = await readHealth(res);
      return parsed ? { kind: "ok", health: parsed } : { kind: "inconclusive" };
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      const code =
        typeof (error as { cause?: { code?: unknown }; code?: unknown })?.code === "string"
          ? (error as { code: string }).code
          : typeof (error as { cause?: { code?: unknown } })?.cause?.code === "string"
            ? (error as { cause: { code: string } }).cause.code
            : "";
      if (name === "TimeoutError" || name === "AbortError") return { kind: "inconclusive" };
      if (code === "ECONNREFUSED") return { kind: "rejected" };
      return { kind: "inconclusive" };
    }
  }

  async function check(to: DaemonConnection): Promise<Health | undefined> {
    const res = await probe(to);
    return res.kind === "ok" ? res.health : undefined;
  }

  /** Probes health with one immediate retry to absorb a transient timeout. */
  async function probeWithRetry(to: DaemonConnection): Promise<CheckResult> {
    const first = await probe(to);
    if (first.kind === "ok") return first;
    return probe(to);
  }

  function remember(pid: number) {
    if (!connection || !options.memory) {
      persisted = false;
      return;
    }
    const saved = options.memory.set(JSON.stringify({ ...connection, pid }));
    persisted = saved !== false;
    if (!persisted) {
      log("[daemon] could not persist daemon credentials; sessions will stop when the app quits");
    }
  }

  function recall(): (DaemonConnection & { pid: number }) | undefined {
    try {
      const raw = JSON.parse(options.memory?.get() ?? "null") as Record<string, unknown> | null;
      if (typeof raw?.url !== "string" || !LOOPBACK.test(raw.url)) return;
      if (typeof raw.token !== "string" || !TOKEN.test(raw.token)) return;
      if (!Number.isSafeInteger(raw.pid) || (raw.pid as number) <= 0) return;
      return { url: raw.url, token: raw.token, pid: raw.pid as number };
    } catch {
      return;
    }
  }

  async function poll() {
    const current = generation;
    const target = connection;
    if (!target) return;
    const answer = await check(target).catch(() => undefined);
    if (current !== generation) return;
    if (answer && (!health || answer.pid === health.pid)) {
      const before = status;
      missed = 0;
      health = answer;
      if (before.state !== "running" || before.activeSessions !== answer.activeSessions)
        emit("running");
      else status = { ...status, uptimeMs: answer.uptimeMs };
    } else {
      missed++;
      // Our child's exit arrives as an event. An attached daemon has to be looked for.
      if (attached && health && !signal(health.pid, 0)) {
        log("[daemon] the attached daemon is gone");
        ended(null, null);
        return;
      }
      if (missed === healthFailures) {
        log(`[daemon] no answer to ${missed} health checks; leaving it running`);
        emit("unresponsive");
      }
    }
    schedulePoll();
  }

  function schedulePoll(delay = healthIntervalMs) {
    cancelPoll?.();
    cancelPoll = setTimer(() => void poll(), delay);
  }

  /** The daemon is gone without being asked to stop. */
  function ended(code: number | null, why: string | null) {
    forget();
    options.memory?.clear();
    lastExit = { code, signal: why, at: now() };
    if (now() - startedAt >= stableMs) failures = 0;
    const wait = Math.min(maxBackoff, minBackoff * 2 ** failures);
    failures++;
    restarts++;
    log(`[daemon] restarting in ${wait} ms`);
    emit("restarting", { retryInMs: wait });
    cancelRetry = setTimer(launch, wait);
  }

  function launch() {
    cancelRetry = undefined;
    forget();
    const token = (options.newToken ?? createDaemonToken)();
    if (!TOKEN.test(token)) throw new Error("the daemon token must be 256 bits, base64url");
    const [file = "factory", ...prefix] = options.command;
    const flags = ["daemon", "--port", "0", "--ready-json", "--token-stdin"];
    const args = [...prefix, ...flags, ...(options.args ?? [])];
    log(`[daemon] starting: ${file} ${args.join(" ")}`);
    startedAt = now();
    let current: ChildLike;
    try {
      current = options.spawn(file, args, {
        env: options.env,
        cwd: options.cwd,
        stdin: `${token}\n`,
      });
    } catch (error) {
      log(`[daemon] spawn failed: ${(error as Error).message}`);
      ended(null, null);
      return;
    }
    child = current;
    emit("starting");
    let ready = false;
    let missing = false;
    const cancelTimeout = setTimer(() => {
      if (ready || child !== current || status.state === "stopping") return;
      log(`[daemon] no ready line after ${startTimeoutMs} ms; stopping it`);
      current.kill("SIGKILL");
    }, startTimeoutMs);
    cancelStart = cancelTimeout;
    let rest = "";
    const read = (text: string) => {
      const parts = (rest + text).split(/\r?\n/);
      rest = (parts.pop() ?? "").slice(-65_536);
      for (const line of parts) {
        log(`[factoryd] ${line.replaceAll(token, "[token]")}`);
        if (!ready && NO_DAEMON.test(line)) missing = true;
        const found =
          ready || child !== current || status.state === "stopping" ? undefined : parseReady(line);
        if (!found) continue;
        ready = true;
        cancelTimeout();
        if (cancelStart === cancelTimeout) cancelStart = undefined;
        connection = { url: found.url, token };
        if (current.pid !== undefined) remember(current.pid);
        emit("running");
        schedulePoll(0);
      }
    };
    current.onStdout(read);
    current.onStderr(read);
    current.onExit((code, why) => {
      read("\n");
      cancelTimeout();
      if (cancelStart === cancelTimeout) cancelStart = undefined;
      if (child !== current) return;
      child = undefined;
      log(`[daemon] exited (code ${code}, signal ${why})`);
      if (status.state === "stopping") {
        forget();
        options.memory?.clear();
        lastExit = { code, signal: why, at: now() };
        emit("stopped");
      } else if (missing) {
        forget();
        log("[daemon] this factory has no daemon; terminals are off");
        emit("unavailable");
      } else ended(code, why);
    });
  }

  /** Attaches to the daemon an earlier launch left running, if it still answers as itself. */
  async function attach(): Promise<boolean> {
    const known = recall();
    if (!known) return false;
    const current = generation;
    const probed = await probeWithRetry(known);
    if (current !== generation) return true;
    if (probed.kind !== "ok") {
      // Preserve credentials when an inconclusive check happens while the remembered PID is alive.
      if (probed.kind === "inconclusive" && signal(known.pid, 0)) {
        connection = { url: known.url, token: known.token };
        health = { pid: known.pid, version: "unknown", activeSessions: 0, uptimeMs: 0 };
        attached = true;
        persisted = true;
        log(`[daemon] remembered pid ${known.pid} is alive but unresponsive; keeping credentials`);
        emit("unresponsive", { pid: known.pid });
        schedulePoll();
        return true;
      }
      options.memory?.clear();
      return false;
    }
    const answer = probed.health;
    if (answer.pid !== known.pid) {
      options.memory?.clear();
      return false;
    }
    connection = { url: known.url, token: known.token };
    health = answer;
    attached = true;
    persisted = true;
    startedAt = now() - answer.uptimeMs;
    log(`[daemon] attached to pid ${answer.pid} with ${answer.activeSessions} active sessions`);
    emit("running");
    schedulePoll();
    return true;
  }

  async function stop(): Promise<void> {
    cancelRetry?.();
    cancelRetry = undefined;
    const current = child;
    const pid = attached ? health?.pid : undefined;
    if (!current && pid === undefined) {
      forget();
      if (status.state !== "idle") emit("stopped");
      return;
    }
    generation++;
    cancelStart?.();
    cancelStart = undefined;
    cancelPoll?.();
    cancelPoll = undefined;
    emit("stopping");
    if (current) {
      const gone = new Promise<void>((resolve) => current.onExit(() => resolve()));
      current.kill("SIGTERM");
      const cancelKill = setTimer(() => current.kill("SIGKILL"), killTimeoutMs);
      await gone;
      cancelKill();
      return;
    }
    if (pid === undefined) return;
    // Already exited on its own.
    if (!signal(pid, 0)) {
      forget();
      options.memory?.clear();
      emit("stopped");
      return;
    }
    // A process id can be reused: signal it only after verifying it still answers with our token.
    const probed = connection
      ? await probeWithRetry(connection)
      : { kind: "inconclusive" as const };
    if (probed.kind === "inconclusive") {
      log(
        `[daemon] could not verify attached daemon pid ${pid} before stopping; keeping credentials`,
      );
      emit("unresponsive", { pid });
      schedulePoll();
      return;
    }
    if (probed.kind === "ok" && probed.health.pid === pid && signal(pid, "SIGTERM")) {
      const deadline = now() + killTimeoutMs;
      while (signal(pid, 0) && now() < deadline)
        await new Promise<void>((resolve) => void setTimer(resolve, 100));
      if (signal(pid, 0)) {
        signal(pid, "SIGKILL");
        const killDeadline = now() + Math.min(killTimeoutMs, 1000);
        while (signal(pid, 0) && now() < killDeadline)
          await new Promise<void>((resolve) => void setTimer(resolve, 50));
      }
      if (signal(pid, 0)) {
        log(`[daemon] attached daemon pid ${pid} is still alive after SIGKILL`);
        emit("unresponsive", { pid });
        schedulePoll();
        return;
      }
    }
    forget();
    options.memory?.clear();
    emit("stopped");
  }

  async function start(): Promise<void> {
    if (status.state !== "idle" && status.state !== "stopped") return;
    restarts = 0;
    failures = 0;
    emit("starting");
    const current = generation;
    // `stop` may have been called while we were looking for the old daemon.
    if (!(await attach()) && current === generation) launch();
  }

  return {
    get status(): DaemonStatus {
      return { ...status };
    },
    /** For the app's own client (daemon-client.ts). */
    get connection(): DaemonConnection | undefined {
      return connection && { ...connection };
    },
    start,
    /** Ends the daemon and with it every terminal. */
    stop,
    async restart(): Promise<void> {
      await stop();
      await start();
    },
    /**
     * Lets go without stopping it: the app quits or updates, and the next launch attaches again.
     * Returns false when no daemon will be left running.
     */
    detach(): boolean {
      // Not ready yet, or credentials couldn't be saved: next launch could not reattach, so stop it.
      if (!connection || (options.memory && !persisted)) return false;
      child = undefined;
      forget();
      status = { state: "idle", attached: false, restarts };
      return true;
    },
  };
}

export type DaemonSupervisor = ReturnType<typeof superviseDaemon>;

/**
 * The two processes the app looks after. The engine ends with the app, as it always has; its
 * runs resume from the event log. The daemon stays when the person wants sessions to survive.
 */
export function superviseDesktop(processes: {
  engine: Pick<EngineSupervisor, "start" | "stop">;
  daemon: Pick<DaemonSupervisor, "start" | "stop" | "detach">;
}) {
  const { engine, daemon } = processes;
  return {
    async start(): Promise<void> {
      engine.start();
      await daemon.start();
    },
    async quit({ keepSessions }: { keepSessions: boolean }): Promise<{ daemonKept: boolean }> {
      const daemonKept = keepSessions && daemon.detach();
      await Promise.all([engine.stop(), ...(daemonKept ? [] : [daemon.stop()])]);
      return { daemonKept };
    },
  };
}

/**
 * Starts the daemon detached from this process, with both output streams in `logPath`.
 * The file is read back for the ready line; a pipe would break when the app quits.
 */
export function detachedSpawn(options: { logPath: string; pollMs?: number }): DaemonSpawn {
  return (command, args, { env, cwd, stdin }) => {
    mkdirSync(dirname(options.logPath), { recursive: true, mode: 0o700 });
    // A fresh file for each daemon, so it can't grow for ever.
    closeSync(openSync(options.logPath, "w", 0o600));
    const out = openSync(options.logPath, "a");
    const input = openSync(options.logPath, "r");
    let at = 0;
    const child = spawnChild(command, args, {
      cwd,
      env: env as NodeJS.ProcessEnv | undefined,
      detached: true,
      stdio: ["pipe", out, out],
    });
    closeSync(out);
    child.stdin?.on("error", () => {}); // It may exit before reading the token.
    child.stdin?.end(stdin);
    child.unref();

    const listeners: ((text: string) => void)[] = [];
    const decoder = new TextDecoder();
    const buffer = Buffer.alloc(65_536);
    const drain = () => {
      for (;;) {
        const read = readSync(input, buffer, 0, buffer.length, at);
        if (read === 0) return;
        at += read;
        const text = decoder.decode(buffer.subarray(0, read), { stream: true });
        for (const listener of listeners) listener(text);
      }
    };
    const timer = setInterval(drain, options.pollMs ?? 50);
    timer.unref();

    let exit: [number | null, string | null] | undefined;
    const exits: ((code: number | null, signal: string | null) => void)[] = [];
    const finish = (code: number | null, signal: string | null) => {
      if (exit) return;
      exit = [code, signal];
      clearInterval(timer);
      drain();
      closeSync(input);
      for (const listener of exits) listener(code, signal);
    };
    child.once("exit", finish);
    child.once("error", () => finish(null, null));
    return {
      pid: child.pid,
      onStdout: (listener) => void listeners.push(listener),
      // Both streams share the file.
      onStderr: () => {},
      onExit(listener) {
        if (exit) listener(...exit);
        else exits.push(listener);
      },
      kill(signal) {
        try {
          child.kill(signal);
        } catch {}
      },
    };
  };
}
