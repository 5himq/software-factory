import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const IMAGE = "cr.agentgateway.dev/agentgateway:v1.7.0@sha256:60216aaf";

/** Runs docker-pull.sh against a fake `docker` that fails its first `failures` pulls. */
function pull(failures: number, image = IMAGE) {
  const dir = mkdtempSync(join(tmpdir(), "sf-docker-pull-"));
  try {
    const log = join(dir, "calls");
    writeFileSync(log, "");
    writeFileSync(
      join(dir, "docker"),
      `#!/bin/sh\necho "$*" >> "${log}"\n[ "$(wc -l < "${log}")" -gt ${failures} ]\n`,
      { mode: 0o755 },
    );
    const run = spawnSync("bash", [join(import.meta.dirname, "docker-pull.sh"), image], {
      env: { PATH: `${dir}:${process.env.PATH}`, SF_PULL_DELAY: "0", SF_PULL_ATTEMPTS: "3" },
      encoding: "utf8",
    });
    return { code: run.status, stderr: run.stderr, calls: readFileSync(log, "utf8").trim() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("retries a failed pull of the same pinned reference until it succeeds", () => {
  const r = pull(2);
  expect(r.code).toBe(0);
  expect(r.calls.split("\n")).toEqual([`pull ${IMAGE}`, `pull ${IMAGE}`, `pull ${IMAGE}`]);
});

it("gives up after the last attempt, and refuses a reference without a digest", () => {
  const failed = pull(3);
  expect(failed.code).toBe(1);
  expect(failed.stderr).toContain("failed after 3 attempts");
  const unpinned = pull(0, "cr.agentgateway.dev/agentgateway:v1.7.0");
  expect(unpinned.code).toBe(2);
  expect(unpinned.calls).toBe("");
});
