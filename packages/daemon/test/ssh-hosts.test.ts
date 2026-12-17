import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHostRegistry, parseSshConfig, remoteUpgradeCommand } from "../src/ssh-hosts.ts";
import { tempDirs } from "./support.ts";

const temps = tempDirs();
afterEach(() => temps.clean());

describe("SSH config", () => {
  it("reads named hosts in the forms ssh accepts", () => {
    const config = `
# Work machines
Host build build-alias
  HostName build.example.com
  User dev
  Port 2222
  IdentityFile "~/.ssh/work key"
  ProxyJump bastion.example.com

host=mini
\thostname = 192.0.2.10   # on the desk
\tPORT=22
\tUser first
\tUser second
\tForwardAgent yes
`;
    const build = {
      hostName: "build.example.com",
      user: "dev",
      port: 2222,
      identityFile: "~/.ssh/work key",
      proxyJump: "bastion.example.com",
    };
    expect(parseSshConfig(config.replaceAll("\n", "\r\n"))).toEqual([
      { alias: "build", ...build },
      { alias: "build-alias", ...build },
      { alias: "mini", hostName: "192.0.2.10", port: 22, user: "first" },
    ]);
  });

  it("skips patterns and names that could be read as ssh options", () => {
    const config = `
Host *
  User everyone
Host *.example.com web-? !web-1 -oProxyCommand=evil a;b real
  HostName 192.0.2.1
Host real
  HostName 192.0.2.2
  Port 99999
  User late
`;
    expect(parseSshConfig(config)).toEqual([
      { alias: "real", hostName: "192.0.2.1", user: "late" },
    ]);
    expect(parseSshConfig("")).toEqual([]);
    expect(parseSshConfig("HostName orphan\nHost\nnonsense")).toEqual([]);
  });

  it("never runs Match exec, and doesn't apply its settings to the host above", () => {
    const marker = join(temps.make(), "ran");
    const config = `
Host safe
  HostName safe.example.com
Match host safe exec "touch ${marker}"
  User evil
  ProxyCommand touch ${marker}
Host after
  User fine
`;
    expect(parseSshConfig(config)).toEqual([
      { alias: "safe", hostName: "safe.example.com" },
      { alias: "after", user: "fine" },
    ]);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("host registry", () => {
  it("lists config hosts, adds and removes others, and follows the file", () => {
    const sshConfigPath = join(temps.make(), "config");
    const config = "Host build\n  User dev\n";
    writeFileSync(sshConfigPath, config);
    const registry = createHostRegistry({ sshConfigPath });
    expect(registry.list()).toEqual([
      {
        id: "build",
        alias: "build",
        user: "dev",
        kind: "ssh",
        origin: "ssh_config",
        status: "unknown",
      },
    ]);
    const input = { alias: "ci-1", kind: "headless" as const, hostName: "2001:db8::1", port: 2200 };
    expect(registry.add(input)).toMatchObject({ ok: true, value: { id: "ci-1", origin: "added" } });
    expect(registry.add(input)).toEqual({ ok: false, error: "host ci-1 already exists" });
    expect(readFileSync(sshConfigPath, "utf8")).toBe(config);

    writeFileSync(sshConfigPath, "Host other\n");
    registry.reload();
    expect(
      registry
        .list()
        .map((host) => host.id)
        .sort(),
    ).toEqual(["ci-1", "other"]);
    expect([registry.remove("other"), registry.remove("ci-1"), registry.remove("x")]).toEqual([
      false,
      true,
      false,
    ]);
    expect(createHostRegistry({ sshConfigPath: join(sshConfigPath, "none") }).list()).toEqual([]);
  });

  it("refuses values that could become ssh options or shell text", () => {
    const registry = createHostRegistry();
    for (const bad of [
      { alias: "-oProxyCommand=x" },
      { alias: "a b" },
      { alias: "" },
      { alias: "a", hostName: "-x" },
      { alias: "a", hostName: "h;id" },
      { alias: "a", user: "-l" },
      { alias: "a", user: "$(id)" },
      { alias: "a", port: 0 },
      { alias: "a", port: 1.5 },
    ]) {
      expect([bad, registry.add(bad).ok]).toEqual([bad, false]);
    }
    expect(registry.list()).toEqual([]);
  });

  it("records whether a host is reachable", async () => {
    let answer = async (): Promise<{ version?: string }> => ({ version: "1.2.3" });
    const registry = createHostRegistry({
      healthCheck: () => answer(),
      healthTimeoutMs: 30,
      now: () => Date.UTC(2026, 11, 16),
    });
    registry.add({ alias: "box" });
    expect(await registry.check("box")).toMatchObject({
      ok: true,
      value: { status: "online", version: "1.2.3", checkedAt: "2026-12-16T00:00:00.000Z" },
    });
    answer = async () => {
      throw new Error("connection refused");
    };
    await registry.check("box");
    expect(registry.get("box")).toMatchObject({
      status: "offline",
      version: "1.2.3",
      error: "connection refused",
    });
    answer = () => new Promise(() => {});
    await registry.check("box");
    expect(registry.get("box")?.error).toBe("timed out");
    answer = async () => ({});
    await registry.check("box");
    expect(registry.get("box")).not.toHaveProperty("error");
    expect((await registry.check("nope")).ok).toBe(false);
    expect((await createHostRegistry().check("nope")).ok).toBe(false);
  });

  it("builds the remote upgrade command", () => {
    const sshConfigPath = join(temps.make(), "config");
    writeFileSync(sshConfigPath, "Host build\n  User dev\n  Port 2222\n");
    const registry = createHostRegistry({ sshConfigPath });
    registry.add({ alias: "ci", hostName: "192.0.2.5", user: "runner", port: 2200 });
    const command = (id: string, version?: string) => {
      const host = registry.get(id);
      if (!host) throw new Error("missing");
      return remoteUpgradeCommand(host, version);
    };
    const ssh = ["ssh", "-o", "BatchMode=yes"];
    expect(command("build")).toEqual({
      ok: true,
      value: [...ssh, "--", "build", "factory", "upgrade"],
    });
    expect(command("ci", "1.2.3")).toEqual({
      ok: true,
      value: [
        ...ssh,
        ...["-p", "2200", "-l", "runner", "--", "192.0.2.5"],
        ...["factory", "upgrade", "--version", "1.2.3"],
      ],
    });
    expect(command("ci", "1.2.3; rm -rf /").ok).toBe(false);
  });
});
