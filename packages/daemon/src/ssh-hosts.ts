/**
 * Remote machines: the hosts in the user's SSH config, read-only, plus ones added by hand.
 *
 * The parser never runs anything. `Match` blocks (whose `exec` runs a command) are ignored and
 * `Include` isn't followed: `ssh` itself still applies both when it connects by alias.
 */
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import type { DaemonResult } from "./pty-manager.ts";

export type SshHost = {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  proxyJump?: string;
};

/** An alias becomes an argument to `ssh`, so it can't start with a dash or hold anything odd. */
const ALIAS = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/;
const USER = /^[A-Za-z0-9_][A-Za-z0-9._@\\+-]{0,127}$/;
/** As `factory upgrade --version` accepts it. */
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const isHostName = (text: string) => ALIAS.test(text) || isIP(text) !== 0;

function parsePort(text: string): number | undefined {
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  return port >= 1 && port <= 65_535 ? port : undefined;
}

/** `keyword value` or `keyword = value`, as arguments with quotes removed and comments dropped. */
function splitLine(line: string): { keyword: string; args: string[] } | undefined {
  const match = /^\s*([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(line);
  if (!match) return undefined;
  const args: string[] = [];
  for (const part of (match[2] ?? "").matchAll(/"([^"]*)"|(\S+)/g)) {
    if (part[2]?.startsWith("#")) break;
    args.push(part[1] ?? part[2] ?? "");
  }
  return { keyword: (match[1] ?? "").toLowerCase(), args };
}

/** The named hosts in an SSH config. As in `ssh`, the first value given for an option wins. */
export function parseSshConfig(text: string): SshHost[] {
  const hosts = new Map<string, SshHost>();
  let current: SshHost[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parsed = splitLine(line);
    if (!parsed) continue;
    const { keyword, args } = parsed;
    if (keyword === "match") {
      current = [];
      continue;
    }
    if (keyword === "host") {
      current = args
        .filter((alias) => ALIAS.test(alias))
        .map((alias) => {
          const host = hosts.get(alias) ?? { alias };
          hosts.set(alias, host);
          return host;
        });
      continue;
    }
    const value = args[0];
    if (!value) continue;
    for (const host of current) {
      if (keyword === "hostname") host.hostName ??= value;
      else if (keyword === "user") host.user ??= value;
      else if (keyword === "identityfile") host.identityFile ??= value;
      else if (keyword === "proxyjump") host.proxyJump ??= value;
      else if (keyword === "port") {
        const port = parsePort(value);
        if (port !== undefined) host.port ??= port;
      }
    }
  }
  return [...hosts.values()];
}

export type HostStatus = "unknown" | "online" | "offline";

export type DaemonHostView = SshHost & {
  /** The alias: what sessions name in `hostId`. */
  id: string;
  /** `headless` hosts run a factory runner with no one signed in. */
  kind: "ssh" | "headless";
  origin: "ssh_config" | "added";
  status: HostStatus;
  version?: string;
  checkedAt?: string;
  error?: string;
};

export type HostInput = {
  alias: string;
  kind?: "ssh" | "headless";
  hostName?: string;
  user?: string;
  port?: number;
};

export type HostHealthCheck = (host: DaemonHostView) => Promise<{ version?: string }>;

export interface HostRegistry {
  list(): DaemonHostView[];
  get(id: string): DaemonHostView | undefined;
  add(input: HostInput): DaemonResult<DaemonHostView>;
  /** Forgets a host that was added. One from the SSH config comes back when it's read again. */
  remove(id: string): boolean;
  /** Reads the SSH config again, keeping what is known about each host. */
  reload(): void;
  /** Runs the health check. A host that can't be reached is a result, not an error. */
  check(id: string): Promise<DaemonResult<DaemonHostView>>;
}

/** The arguments that make `ssh` reach this host, ending with the destination. */
function destination(host: DaemonHostView): string[] {
  // An alias from the SSH config carries its own settings.
  if (host.origin === "ssh_config") return ["--", host.alias];
  return [
    ...(host.port === undefined ? [] : ["-p", String(host.port)]),
    ...(host.user === undefined ? [] : ["-l", host.user]),
    "--",
    host.hostName ?? host.alias,
  ];
}

/** The command that updates `factory` on a host, for `spawn`: no local shell is involved. */
export function remoteUpgradeCommand(
  host: DaemonHostView,
  version?: string,
): DaemonResult<string[]> {
  if (version !== undefined && !VERSION.test(version)) {
    return { ok: false, error: "the version must be a release such as 1.2.3" };
  }
  const remote = ["factory", "upgrade", ...(version === undefined ? [] : ["--version", version])];
  return { ok: true, value: ["ssh", "-o", "BatchMode=yes", ...destination(host), ...remote] };
}

export function createHostRegistry(
  options: {
    /** Usually `~/.ssh/config`. Never written. */
    sshConfigPath?: string;
    /** How to ask a host for its version. Without one, hosts stay `unknown`. */
    healthCheck?: HostHealthCheck;
    healthTimeoutMs?: number;
    now?: () => number;
  } = {},
): HostRegistry {
  const { healthCheck, healthTimeoutMs = 10_000, now = Date.now } = options;
  const hosts = new Map<string, DaemonHostView>();

  function reload() {
    let text = "";
    if (options.sshConfigPath) {
      try {
        text = readFileSync(options.sshConfigPath, "utf8");
      } catch {
        // No SSH config, or not ours to read.
      }
    }
    const found = new Map(parseSshConfig(text).map((host) => [host.alias, host]));
    for (const [id, host] of hosts) {
      if (host.origin === "ssh_config" && !found.has(id)) hosts.delete(id);
    }
    for (const [id, host] of found) {
      const known = hosts.get(id);
      if (known?.origin === "added") continue;
      const { status = "unknown", version, checkedAt, error } = known ?? {};
      hosts.set(id, {
        ...host,
        id,
        kind: "ssh",
        origin: "ssh_config",
        status,
        ...(version === undefined ? {} : { version }),
        ...(checkedAt === undefined ? {} : { checkedAt }),
        ...(error === undefined ? {} : { error }),
      });
    }
  }
  reload();

  return {
    list: () => [...hosts.values()].map((host) => ({ ...host })),
    get(id) {
      const host = hosts.get(id);
      return host && { ...host };
    },
    add(input) {
      const { alias, kind = "ssh", hostName, user, port } = input;
      const invalid = (what: string) => ({ ok: false as const, error: `invalid ${what}` });
      if (!ALIAS.test(alias)) return invalid("alias");
      if (hostName !== undefined && !isHostName(hostName)) return invalid("hostName");
      if (user !== undefined && !USER.test(user)) return invalid("user");
      if (port !== undefined && parsePort(String(port)) === undefined) return invalid("port");
      if (hosts.has(alias)) return { ok: false, error: `host ${alias} already exists` };
      const host: DaemonHostView = {
        id: alias,
        alias,
        kind,
        origin: "added",
        status: "unknown",
        ...(hostName === undefined ? {} : { hostName }),
        ...(user === undefined ? {} : { user }),
        ...(port === undefined ? {} : { port }),
      };
      hosts.set(alias, host);
      return { ok: true, value: { ...host } };
    },
    remove(id) {
      return hosts.get(id)?.origin === "added" && hosts.delete(id);
    },
    reload,
    async check(id) {
      const host = hosts.get(id);
      if (!host) return { ok: false, error: "no such host" };
      if (!healthCheck) return { ok: false, error: "no health check is configured" };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), healthTimeoutMs);
      });
      const { error: _error, ...rest } = host;
      let next: DaemonHostView;
      try {
        const { version } = await Promise.race([healthCheck({ ...host }), late]);
        next = { ...rest, status: "online", ...(version === undefined ? {} : { version }) };
      } catch (error) {
        next = { ...rest, status: "offline", error: (error as Error).message };
      } finally {
        clearTimeout(timer);
      }
      next.checkedAt = new Date(now()).toISOString();
      // It may have been removed while the check ran.
      if (hosts.has(id)) hosts.set(id, next);
      return { ok: true, value: { ...next } };
    },
  };
}
