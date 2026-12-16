/**
 * Runs `run.ts --live` end to end with a fake `claude` and a fake upstream, so the live path's
 * plumbing is tested without any agent CLI or model: the proxy starts, the run token is issued,
 * the harness gets a clean environment, the fake `claude` calls the proxy, the real (fake) key
 * reaches the fake upstream, and the comparison runs on what the fake printed.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeInitBaseline, claudeInitRecipe, probeRecipe } from "./samples.ts";

const RUN_TS = fileURLToPath(new URL("../run.ts", import.meta.url));
const REAL_KEY = "test-key-anthropic-REAL-0099";
const hasCurl = spawnSync("curl", ["--version"]).status === 0;

let dir: string;
let upstream: ReturnType<typeof createServer>;
let seen: { headers: Record<string, unknown>; body: string }[];
let upstreamUrl: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "sf-p0-04-live-"));
  seen = [];
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ headers: req.headers, body: Buffer.concat(chunks).toString() });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ usage: { input_tokens: 3, output_tokens: 2 } }));
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterEach(async () => {
  upstream.closeAllConnections();
  await new Promise<void>((r) => upstream.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for the `claude` binary. It prints a canned init event and writes a canned probe log. */
function fakeClaude(init: unknown, probe: unknown[]): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(dir, "init.json"), JSON.stringify(init));
  writeFileSync(join(dir, "probe.jsonl"), `${probe.map((l) => JSON.stringify(l)).join("\n")}\n`);
  const script = `#!/bin/sh
cat "${join(dir, "probe.jsonl")}" >> "$CANARY_PROBE_LOG"
curl -s -X POST "$ANTHROPIC_BASE_URL/v1/messages" -H "x-api-key: $ANTHROPIC_API_KEY" \\
  -H 'content-type: application/json' \\
  -d '{"model":"claude-haiku-5-5","max_tokens":10,"messages":[]}' > /dev/null
cat "${join(dir, "init.json")}"
echo
`;
  writeFileSync(join(bin, "claude"), script);
  chmodSync(join(bin, "claude"), 0o755);
  return bin;
}

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Async, because the fake upstream lives in this process and must keep answering while run.ts runs. */
function runTs(args: string[], env: Record<string, string>): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RUN_TS, ...args], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString();
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString();
    });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/**
 * A port nothing is listening on right now. A fixed port collided when several checkouts ran
 * this suite at once (parallel agents), and the losing run printed nothing.
 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function runLive(bin: string): Promise<Result> {
  const port = await freePort();
  return runTs(
    [
      "--live",
      "--scenario",
      "claude.recipe",
      "--out",
      join(dir, "out"),
      "--proxy-port",
      String(port),
    ],
    {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      SF_ALLOW_LIVE: "1",
      ANTHROPIC_API_KEY: REAL_KEY,
      ANTHROPIC_UPSTREAM_URL: upstreamUrl,
    },
  );
}

describe.skipIf(!hasCurl)("run.ts --live with a fake claude", () => {
  it("passes when the fake loads only factory material, and the upstream sees the real key", async () => {
    const r = await runLive(fakeClaude(claudeInitRecipe, probeRecipe));
    expect(r.stdout + r.stderr).toContain("PASS claude.recipe");
    expect(r.status).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers["x-api-key"]).toBe(REAL_KEY);
    // What the harness printed and logged never held the real key.
    const evidence = readFileSync(
      join(dir, "out/claude.recipe/evidence/claude-init.stdout"),
      "utf8",
    );
    expect(evidence).not.toContain(REAL_KEY);
  });

  it("fails and says why when the developer's canaries leak into the recipe", async () => {
    const r = await runLive(fakeClaude(claudeInitBaseline, probeRecipe));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("FAIL claude.recipe");
    expect(r.stdout).toContain("claude.devhome.skill");
  });

  it("refuses to run without the confirmation variable", async () => {
    const r = await runTs(["--live"], {
      PATH: process.env.PATH ?? "",
      ANTHROPIC_API_KEY: REAL_KEY,
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("SF_ALLOW_LIVE=1");
  });

  it("refuses to run in CI", async () => {
    const r = await runTs(["--live"], {
      PATH: process.env.PATH ?? "",
      CI: "true",
      SF_ALLOW_LIVE: "1",
      ANTHROPIC_API_KEY: REAL_KEY,
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("CI");
  });
});
