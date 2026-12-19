import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDaemonToken,
  type DaemonMemory,
  type DaemonSpawn,
  type DaemonStatus,
  type DaemonSupervisor,
  detachedSpawn,
  superviseDaemon,
  superviseDesktop,
} from "../src/daemon-supervisor.ts";

const URL_ = "http://127.0.0.1:41000";
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function memoryOf(initial: string | null = null): DaemonMemory & { value: string | null } {
  return {
    value: initial,
    get() {
      return this.value;
    },
    set(value) {
      this.value = value;
    },
    clear() {
      this.value = null;
    },
  };
}

/** A supervisor over fake processes, a fake health endpoint and a hand-driven clock. */
function setup(options: { memory?: DaemonMemory; pid?: number } = {}) {
  const children: {
    args: string[];
    stdin: string;
    env: unknown;
    say(text: string): void;
    exit(code: number | null, signal?: string | null): void;
    signals: string[];
  }[] = [];
  const states: DaemonStatus[] = [];
  const logs: string[] = [];
  const signals: [number, unknown][] = [];
  const timers = new Set<{ fn: () => void; ms: number }>();
  const alive = new Set<number>();
  let time = 1_000_000;
  let health: { pid: number; token?: string; activeSessions: number } | undefined;

  const spawn: DaemonSpawn = (_command, args, { stdin, env }) => {
    const out: ((t: string) => void)[] = [];
    const exits: ((c: number | null, s: string | null) => void)[] = [];
    const child = {
      args,
      stdin,
      env,
      signals: [] as string[],
      say: (text: string) => {
        for (const listener of out) listener(text);
      },
      exit: (code: number | null, signal: string | null = null) => {
        for (const listener of exits) listener(code, signal);
      },
    };
    children.push(child);
    return {
      pid: 500 + children.length,
      onStdout: (l) => void out.push(l),
      onStderr: () => {},
      onExit: (l) => void exits.push(l),
      kill: (s) => {
        child.signals.push(s);
        if (s === "SIGTERM") child.exit(null, s);
      },
    };
  };
  const supervisor = superviseDaemon({
    command: ["factory"],
    args: ["--state-dir", "/tmp/state"],
    env: { PATH: "/usr/bin" },
    spawn,
    ...(options.memory ? { memory: options.memory } : {}),
    fetch: async (_url, init) => {
      if (!health) throw new TypeError("connection refused");
      const sent = new Headers(init.headers).get("authorization");
      if (health.token && sent !== `Bearer ${health.token}`)
        return new Response("{}", { status: 401 });
      return Response.json({ ok: true, version: "1.0.0", uptimeMs: 1, ...health });
    },
    log: (line) => logs.push(line),
    onStatus: (s) => states.push(s),
    signal: (pid, s) => {
      signals.push([pid, s]);
      if (s === "SIGTERM") alive.delete(pid);
      return s === 0 ? alive.has(pid) : true;
    },
    now: () => time,
    setTimer: (fn, ms) => {
      const timer = { fn, ms };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  });
  return {
    supervisor,
    children,
    states,
    logs,
    signals,
    alive,
    setHealth: (next: typeof health) => {
      health = next;
    },
    /** Runs the timers that are due within `ms`, but not the ones they set. */
    async tick(ms: number) {
      time += ms;
      for (const timer of [...timers].filter((t) => t.ms <= ms)) {
        timers.delete(timer);
        timer.fn();
      }
      await settle();
    },
    ready: async (index = 0) => {
      children[index]?.say(
        `${JSON.stringify({ event: "ready", url: URL_, port: 41000, version: "1.0.0" })}\n`,
      );
      await settle();
    },
  };
}

describe("starting the daemon", () => {
  it("passes a fresh 256-bit token on standard input and nowhere else", async () => {
    const t = setup();
    await t.supervisor.start();
    const [child] = t.children;
    expect(child?.args).toEqual([
      "daemon",
      "--port",
      "0",
      "--ready-json",
      "--token-stdin",
      "--state-dir",
      "/tmp/state",
    ]);
    const token = child?.stdin.trim() ?? "";
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    await t.ready();
    expect(t.supervisor.connection).toEqual({ url: URL_, token });
    for (const seen of [child?.args, child?.env, t.logs, t.states, t.supervisor.status])
      expect(JSON.stringify(seen)).not.toContain(token);
    expect(createDaemonToken()).not.toBe(createDaemonToken());
  });

  it("follows its health", async () => {
    const t = setup();
    t.setHealth({ pid: 501, activeSessions: 3 });
    await t.supervisor.start();
    await t.ready();
    await t.tick(0);
    expect(t.supervisor.status).toMatchObject({ state: "running", pid: 501, activeSessions: 3 });
    t.setHealth({ pid: 501, activeSessions: 4 });
    await t.tick(10_000);
    expect(t.supervisor.status.activeSessions).toBe(4);
  });

  it("restarts a crashed daemon with growing pauses and a new token each time", async () => {
    const t = setup();
    await t.supervisor.start();
    const waits: (number | undefined)[] = [];
    for (let i = 0; i < 7; i++) {
      t.children[i]?.exit(1);
      waits.push(t.supervisor.status.retryInMs);
      await t.tick(t.supervisor.status.retryInMs ?? 0);
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
    expect(new Set(t.children.map((c) => c.stdin)).size).toBe(8);
    expect(t.supervisor.status.restarts).toBe(7);
  });

  it("says so once when this factory has no daemon, and stops trying", async () => {
    const t = setup();
    await t.supervisor.start();
    t.children[0]?.say("factory: unknown command: daemon\n");
    t.children[0]?.exit(2);
    expect(t.supervisor.status.state).toBe("unavailable");
    await t.tick(60_000);
    expect(t.children).toHaveLength(1);
  });

  it("stops a daemon that never gets ready", async () => {
    const t = setup();
    await t.supervisor.start();
    await t.tick(20_000);
    expect(t.children[0]?.signals).toEqual(["SIGKILL"]);
  });
});

describe("a daemon that stops answering", () => {
  it("is reported but never killed, and recovers", async () => {
    const t = setup();
    t.setHealth({ pid: 501, activeSessions: 1 });
    await t.supervisor.start();
    await t.ready();
    await t.tick(0);
    t.setHealth(undefined);
    await t.tick(10_000);
    await t.tick(10_000);
    expect(t.supervisor.status.state).toBe("running");
    await t.tick(10_000);
    expect(t.supervisor.status.state).toBe("unresponsive");
    for (let i = 0; i < 5; i++) await t.tick(10_000);
    expect(t.children[0]?.signals).toEqual([]);
    expect(t.children).toHaveLength(1);
    t.setHealth({ pid: 501, activeSessions: 1 });
    await t.tick(10_000);
    expect(t.supervisor.status.state).toBe("running");
  });
});

describe("outliving the app", () => {
  it("lets go of the daemon on quit and attaches to it at the next launch", async () => {
    const memory = memoryOf();
    const first = setup({ memory });
    first.setHealth({ pid: 501, activeSessions: 2 });
    await first.supervisor.start();
    await first.ready();
    const token = first.children[0]?.stdin.trim() as string;
    expect(first.supervisor.detach()).toBe(true);
    expect(first.children[0]?.signals).toEqual([]);

    const second = setup({ memory });
    second.setHealth({ pid: 501, token, activeSessions: 2 });
    second.alive.add(501);
    await second.supervisor.start();
    expect(second.children).toHaveLength(0);
    expect(second.supervisor.status).toMatchObject({
      state: "running",
      attached: true,
      pid: 501,
      activeSessions: 2,
    });
    expect(second.supervisor.connection?.token).toBe(token);

    await second.supervisor.stop();
    expect(second.signals).toContainEqual([501, "SIGTERM"]);
    expect(second.supervisor.status.state).toBe("stopped");
    expect(memory.value).toBeNull();
  });

  it("starts a new one when the remembered daemon is gone or is someone else", async () => {
    const remembered = JSON.stringify({ url: URL_, token: createDaemonToken(), pid: 77 });
    for (const health of [undefined, { pid: 78, activeSessions: 0 }]) {
      const t = setup({ memory: memoryOf(remembered) });
      t.setHealth(health);
      await t.supervisor.start();
      expect(t.children).toHaveLength(1);
      expect(t.signals.filter(([, s]) => s !== 0)).toEqual([]);
    }
  });

  it("never sends the token to an address that isn't loopback", async () => {
    const token = createDaemonToken();
    const t = setup({
      memory: memoryOf(JSON.stringify({ url: "http://evil.example", token, pid: 1 })),
    });
    t.setHealth({ pid: 1, activeSessions: 0 });
    await t.supervisor.start();
    expect(t.children).toHaveLength(1);
  });

  it("replaces an attached daemon that died", async () => {
    const memory = memoryOf(JSON.stringify({ url: URL_, token: createDaemonToken(), pid: 77 }));
    const t = setup({ memory });
    t.setHealth({ pid: 77, activeSessions: 0 });
    t.alive.add(77);
    await t.supervisor.start();
    expect(t.supervisor.status.attached).toBe(true);
    t.setHealth(undefined);
    t.alive.delete(77);
    await t.tick(10_000);
    expect(t.supervisor.status.state).toBe("restarting");
    await t.tick(1000);
    expect(t.children).toHaveLength(1);
  });

  it("doesn't signal a process that took over the daemon's id and preserves credentials on inconclusive stop", async () => {
    const memory = memoryOf(JSON.stringify({ url: URL_, token: createDaemonToken(), pid: 77 }));
    const t = setup({ memory });
    t.setHealth({ pid: 77, activeSessions: 0 });
    t.alive.add(77);
    await t.supervisor.start();
    t.setHealth(undefined);
    await t.supervisor.stop();
    expect(t.signals.filter(([, s]) => s !== 0)).toEqual([]);
    expect(t.supervisor.status.state).toBe("unresponsive");
    expect(memory.value).not.toBeNull();
  });

  it("restarts a running daemon cleanly, but respects the unresponsive guard on an attached daemon", async () => {
    const clean = setup();
    await clean.supervisor.start();
    await clean.ready();
    await clean.supervisor.restart();
    expect(clean.children).toHaveLength(2);
    expect(clean.children[0]?.signals).toEqual(["SIGTERM"]);
    expect(clean.supervisor.status.state).toBe("starting");

    const memory = memoryOf(JSON.stringify({ url: URL_, token: createDaemonToken(), pid: 77 }));
    const t = setup({ memory });
    t.setHealth({ pid: 77, activeSessions: 3 });
    t.alive.add(77);
    await t.supervisor.start();
    t.setHealth(undefined);
    t.states.length = 0;

    await t.supervisor.restart();
    expect(t.children).toHaveLength(0);
    expect(t.signals.filter(([, sig]) => sig !== 0)).toEqual([]);
    expect(t.states.map((st) => st.state)).toEqual(["stopping", "unresponsive"]);
    expect(t.supervisor.status).toMatchObject({
      state: "unresponsive",
      attached: true,
      pid: 77,
      version: "1.0.0",
      activeSessions: 3,
    });
    expect(memory.value).not.toBeNull();
  });

  it("ignores an in-flight health poll and late ready output while stopping", async () => {
    let releaseFetch: (() => void) | undefined;
    let finishChildExit: (() => void) | undefined;
    const timers: { fn: () => void; ms: number }[] = [];
    const states: string[] = [];
    let sayReady: ((text: string) => void) | undefined;

    const sup = superviseDaemon({
      command: ["factory"],
      spawn: () => {
        const out: ((text: string) => void)[] = [];
        const exits: ((code: number | null, signal: string | null) => void)[] = [];
        sayReady = (text) => {
          for (const listener of out) listener(text);
        };
        return {
          pid: 501,
          onStdout: (listener) => void out.push(listener),
          onStderr: () => {},
          onExit: (listener) => void exits.push(listener),
          kill: () => {
            finishChildExit = () => {
              for (const listener of exits) listener(0, "SIGTERM");
            };
          },
        };
      },
      fetch: () =>
        new Promise<Response>((resolve) => {
          releaseFetch = () =>
            resolve(
              Response.json({
                ok: true,
                version: "1.0.0",
                pid: 501,
                activeSessions: 0,
                uptimeMs: 10,
              }),
            );
        }),
      onStatus: (st) => states.push(st.state),
      setTimer: (fn, ms) => {
        const timer = { fn, ms };
        timers.push(timer);
        return () => {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
        };
      },
    });

    await sup.start();
    sayReady?.(`${JSON.stringify({ event: "ready", url: URL_, port: 41000, version: "1.0.0" })}\n`);
    timers.find((timer) => timer.ms === 0)?.fn();

    states.length = 0;
    const stopping = sup.stop();
    releaseFetch?.();
    await settle();
    finishChildExit?.();
    await stopping;

    expect(states).toEqual(["stopping", "stopped"]);
    expect(sup.status.state).toBe("stopped");
    expect(sup.status.restarts).toBe(0);
    expect(timers).toHaveLength(0);

    let emitLateReady: (() => void) | undefined;
    let completeExit: (() => void) | undefined;
    const lateSignals: string[] = [];
    const lateTimers: { fn: () => void; ms: number }[] = [];
    const lateSup = superviseDaemon({
      command: ["factory"],
      startTimeoutMs: 5_000,
      killTimeoutMs: 10_000,
      spawn: () => {
        const out: ((text: string) => void)[] = [];
        const exits: ((code: number | null, signal: string | null) => void)[] = [];
        emitLateReady = () => {
          for (const listener of out) {
            listener(
              `${JSON.stringify({ event: "ready", url: URL_, port: 41000, version: "1.0.0" })}\n`,
            );
          }
        };
        return {
          pid: 502,
          onStdout: (listener) => void out.push(listener),
          onStderr: () => {},
          onExit: (listener) => void exits.push(listener),
          kill: (sig) => {
            lateSignals.push(sig);
            completeExit = () => {
              for (const listener of exits) listener(0, "SIGTERM");
            };
          },
        };
      },
      setTimer: (fn, ms) => {
        const timer = { fn, ms };
        lateTimers.push(timer);
        return () => {
          const index = lateTimers.indexOf(timer);
          if (index >= 0) lateTimers.splice(index, 1);
        };
      },
    });
    await lateSup.start();
    expect(lateTimers.map((timer) => timer.ms)).toEqual([5_000]);
    const stopLate = lateSup.stop();
    // Explicit shutdown retires the startup watchdog and leaves only the shutdown grace timer.
    expect(lateTimers.map((timer) => timer.ms)).toEqual([10_000]);
    emitLateReady?.();
    expect(lateSignals).toEqual(["SIGTERM"]);
    completeExit?.();
    await stopLate;
    expect(lateSup.status.state).toBe("stopped");
    expect(lateSup.status.restarts).toBe(0);
    expect(lateTimers).toHaveLength(0);
  });

  it("refuses to detach when credential persistence fails", async () => {
    const unwritable: DaemonMemory = {
      get: () => null,
      set: () => false,
      clear: () => {},
    };
    const t = setup({ memory: unwritable });
    await t.supervisor.start();
    t.children[0]?.say(
      `${JSON.stringify({ event: "ready", url: URL_, port: 41000, pid: 501, version: "0.3.0" })}\n`,
    );
    await settle();
    expect(t.supervisor.detach()).toBe(false);
    await t.supervisor.stop();
  });
});

describe("superviseDesktop", () => {
  const parts = (left: boolean) => {
    const calls: string[] = [];
    const desktop = superviseDesktop({
      engine: {
        start: () => void calls.push("engine start"),
        stop: async () => void calls.push("engine stop"),
      },
      daemon: {
        start: async () => void calls.push("daemon start"),
        stop: async () => void calls.push("daemon stop"),
        detach: () => {
          calls.push("daemon detach");
          return left;
        },
      },
    });
    return { desktop, calls };
  };

  it("starts both and, on quit, ends the engine but keeps the sessions", async () => {
    const { desktop, calls } = parts(true);
    await desktop.start();
    expect(await desktop.quit({ keepSessions: true })).toEqual({ daemonKept: true });
    expect(calls).toEqual(["engine start", "daemon start", "daemon detach", "engine stop"]);
  });

  it("ends both when asked to, and when the daemon can't be left", async () => {
    const asked = parts(true);
    await asked.desktop.quit({ keepSessions: false });
    expect(asked.calls).toEqual(["engine stop", "daemon stop"]);
    const early = parts(false);
    expect(await early.desktop.quit({ keepSessions: true })).toEqual({ daemonKept: false });
    expect(early.calls).toContain("daemon stop");
  });
});

describe("with a real process", () => {
  let dir: string;
  let running: DaemonSupervisor | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "sf-daemon-"));
  });
  afterEach(async () => {
    await running?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const launch = (memory: DaemonMemory, logs: string[] = []) =>
    superviseDaemon({
      command: [process.execPath, join(import.meta.dirname, "fixtures", "fake-daemon.mjs")],
      args: ["--report", join(dir, "report.json")],
      env: { PATH: process.env.PATH },
      spawn: detachedSpawn({ logPath: join(dir, "factoryd.log"), pollMs: 10 }),
      memory,
      log: (line) => logs.push(line),
    });

  it("runs detached, is found again by the next launch, and stops when asked", async () => {
    const memory = memoryOf();
    const logs: string[] = [];
    const first = launch(memory, logs);
    running = first;
    await first.start();
    for (let i = 0; i < 500 && first.status.activeSessions === undefined; i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(first.status.activeSessions).toBe(2);
    const { pid } = first.status;
    const token = first.connection?.token as string;
    const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as {
      args: string[];
      env: Record<string, string>;
      tokenLength: number;
    };
    expect(report.tokenLength).toBe(43);
    expect(JSON.stringify([report.args, report.env])).not.toContain(token);
    expect(logs.join("\n")).toContain("token is [token]");
    expect(logs.join("\n")).not.toContain(token);

    expect(first.detach()).toBe(true);
    const second = launch(memory);
    running = second;
    await second.start();
    expect(second.status).toMatchObject({ state: "running", attached: true, pid });
    await second.stop();
    expect(() => process.kill(pid as number, 0)).toThrow();
  });
});
