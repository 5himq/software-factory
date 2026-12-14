import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  execute,
  extractRepoPath,
  normalizePatch,
  prepareChange,
  previewChange,
} from "../src/prepare.ts";
import type { Job } from "../src/types.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempRepo(scripts: Record<string, string> = { test: "echo ok" }) {
  const dir = await mkdtemp(join(tmpdir(), "sf-hosted-runner-test-"));
  tempDirs.push(dir);
  const signal = new AbortController().signal;
  const git = (...args: string[]) => execute("git", args, dir, signal);
  await git("init");
  await git("remote", "add", "origin", "https://github.com/acme/service.git");
  await writeFile(join(dir, "README.md"), "old\n");
  await writeFile(join(dir, "package.json"), JSON.stringify({ scripts }));
  await git("add", ".");
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-m",
    "Initial commit",
  );
  return dir;
}

const sampleJob: Job = {
  runId: "r_test1",
  revision: 1,
  title: "Update README",
  repo: "acme/service",
};

const validPatch =
  "```diff\r\ndiff --git a/README.md b/README.md\r\n--- a/README.md\r\n+++ b/README.md\r\n@@ -1 +1 @@\r\n-old\r\n+new\r\n```\r\n";

describe("prepare helpers", () => {
  it("strips fences and normalizes CRLF patches", () => {
    expect(normalizePatch(validPatch)).toBe(
      "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n",
    );
  });

  it("extracts owner/repo across HTTPS and SSH remote formats", () => {
    expect(extractRepoPath("https://github.com/acme/service.git")).toBe("acme/service");
    expect(extractRepoPath("https://github.com/acme/service/")).toBe("acme/service");
    expect(extractRepoPath("git@github.com:acme/service.git")).toBe("acme/service");
    expect(extractRepoPath("ssh://git@gitlab.example.test/acme/service.git")).toBe("acme/service");
  });

  it("builds a dry-run preview change", () => {
    const change = previewChange(sampleJob);
    expect(change.summary).toBe("Dry run for Update README");
    expect(change.diff).toContain("r_test1");
    expect(change.evidence.tests).toContain("Dry run");
    expect(Object.values(change.results ?? {})).toEqual(Array(5).fill("skipped"));
  });

  it("runs checks directly in preisolated mode without Docker and preserves operator repo", async () => {
    const repoDir = await makeTempRepo({ test: "echo tests", lint: "echo lint" });
    await mkdir(join(repoDir, "node_modules"));
    await writeFile(join(repoDir, "node_modules", "state"), "original");
    const signal = new AbortController().signal;
    const ranScripts: string[] = [];

    const change = await prepareChange(
      sampleJob,
      repoDir,
      { claude: true, codex: false, docker: false, os: "linux" },
      async (program, args, cwd, sig, input, _chunk, env) => {
        if (program === "claude") {
          // The agent keeps its model credentials but never the runner identity.
          expect(env).toEqual({ PATH: "/test/bin", OPENAI_API_KEY: "test-token-model" });
          return Promise.resolve(validPatch);
        }
        if (program === "bun") {
          expect(env).toEqual({ PATH: "/test/bin" });
          ranScripts.push(args.join(" "));
          await writeFile(join(cwd, "node_modules", "state"), "changed");
          return Promise.resolve("");
        }
        return execute(program, args, cwd, sig, input);
      },
      signal,
      {
        isolation: "preisolated",
        checks: "host",
        env: {
          PATH: "/test/bin",
          FACTORY_RUNNER_TOKEN: "test-token-runner",
          FACTORY_ENROLL_TOKEN: "test-token-enroll",
          OPENAI_API_KEY: "test-token-model",
        },
      },
    );

    expect(ranScripts).toEqual(["run test", "run lint"]);
    expect(change.results).toEqual({
      protected_paths: "pass",
      secret_scan: "pass",
      tests: "pass",
      typecheck: "skipped",
      lint: "pass",
    });
    expect(change.evidence.tests).toContain("pre-isolated sandbox");
    expect(change.evidence.lint).toContain("pre-isolated sandbox");
    expect(await readFile(join(repoDir, "README.md"), "utf8")).toBe("old\n");
    expect(await readFile(join(repoDir, "node_modules", "state"), "utf8")).toBe("original");
  });

  it("never falls back to host checks on macOS with dependencies and Docker unavailable", async () => {
    const repoDir = await makeTempRepo({ test: "echo tests" });
    await mkdir(join(repoDir, "node_modules"));
    const signal = new AbortController().signal;
    const commands: string[] = [];
    for (const checks of ["auto", "host"] as const) {
      await expect(
        prepareChange(
          sampleJob,
          repoDir,
          { claude: true, codex: false, docker: false, os: "darwin" },
          async (program, args, cwd, sig, input) => {
            if (program === "git") return execute(program, args, cwd, sig, input);
            if (program === "claude") return validPatch;
            commands.push(program);
            return "";
          },
          signal,
          { isolation: "docker", checks },
        ),
      ).rejects.toMatchObject({ code: checks === "auto" ? "docker_required" : "checks_failed" });
    }
    expect(commands).toEqual([]);
  });

  it("rejects a committed edit followed by another uncommitted edit before checking", async () => {
    const repoDir = await makeTempRepo();
    let checked = false;
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: true },
        async (program, args, cwd, sig, input) => {
          if (program === "git") return execute(program, args, cwd, sig, input);
          if (program === "claude") {
            await writeFile(join(cwd, "README.md"), "committed\n");
            await execute(
              "git",
              ["-c", "user.name=T", "-c", "user.email=t@example.test", "commit", "-am", "edit"],
              cwd,
              sig,
            );
            await writeFile(join(cwd, "notes.md"), "uncommitted\n");
          } else checked = true;
          return "";
        },
        new AbortController().signal,
        { isolation: "docker" },
      ),
    ).rejects.toMatchObject({ code: "patch_invalid" });
    expect(checked).toBe(false);
  });

  it("rebuilds the exact reported tree for Docker checks without ignored agent files", async () => {
    const repoDir = await makeTempRepo();
    await mkdir(join(repoDir, "node_modules"));
    const signal = new AbortController().signal;
    let agentDir = "";
    let checkedTree = "";
    const change = await prepareChange(
      sampleJob,
      repoDir,
      { claude: true, codex: false, docker: true, os: "darwin" },
      async (program, args, cwd, sig, input) => {
        if (program === "git") return execute(program, args, cwd, sig, input);
        if (program === "claude") {
          agentDir = cwd;
          await writeFile(join(cwd, "README.md"), "updated\n");
          await writeFile(join(cwd, ".gitignore"), "scratch.txt\n");
          await writeFile(join(cwd, "scratch.txt"), "not in patch");
          return "";
        }
        expect([program, args[0]]).toEqual(["docker", "run"]);
        const network = args.indexOf("--network");
        expect(args.slice(network, network + 2)).toEqual(["--network", "none"]);
        expect(cwd).not.toBe(agentDir);
        expect(await readFile(join(cwd, "README.md"), "utf8")).toBe("updated\n");
        expect(await lstat(join(cwd, "scratch.txt")).catch(() => null)).toBeNull();
        checkedTree = (await execute("git", ["write-tree"], cwd, sig)).trim();
        return "";
      },
      signal,
      { isolation: "docker" },
    );
    expect(checkedTree).toMatch(/^[0-9a-f]{40,64}$/);
    expect(change.treeSha).toBe(checkedTree);
    expect(change.diff).not.toContain("not in patch");
  });

  it("rejects a patch that applies cleanly but differs from the agent's staged tree", async () => {
    const repoDir = await makeTempRepo();
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: true },
        async (program, args, cwd, sig, input) => {
          if (program === "claude") return validPatch;
          if (program !== "git") throw Error("Checks should not run");
          const result = await execute(program, args, cwd, sig, input);
          return args.includes("--binary") ? result.replace("+new", "+different") : result;
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow("The patch did not reproduce the submitted tree.");
  });

  it("supports native isolation with a supplied host driver and fails closed without one", async () => {
    const repoDir = await makeTempRepo({ check: "echo check" });
    const signal = new AbortController().signal;

    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: false },
        (program, args, cwd, sig, input) =>
          program === "claude"
            ? Promise.resolve(validPatch)
            : execute(program, args, cwd, sig, input),
        signal,
        { isolation: "native" },
      ),
    ).rejects.toThrow(/Native isolation requires a host driver/);

    const seen: string[] = [];
    const change = await prepareChange(
      sampleJob,
      repoDir,
      { claude: true, codex: false, docker: false },
      (program, args, cwd, sig, input) =>
        program === "claude"
          ? Promise.resolve(validPatch)
          : execute(program, args, cwd, sig, input),
      signal,
      {
        isolation: "native",
        runNativeCheck: async (script) => {
          seen.push(script);
          return `native VM ran ${script}`;
        },
      },
    );
    expect(seen).toEqual(["check"]);
    expect(change.evidence.tests).toBe("native VM ran check");
    expect(change.evidence.typecheck).toBe("native VM ran check");
    expect(change.evidence.lint).toBe("native VM ran check");
  });

  it("rejects protected paths, secrets in diffs, and repository mismatches", async () => {
    const repoDir = await makeTempRepo({});
    await mkdir(join(repoDir, ".github"), { recursive: true });
    const signal = new AbortController().signal;

    await expect(
      prepareChange(
        { ...sampleJob, repo: "other/repo" },
        repoDir,
        { claude: true, codex: false, docker: false },
        execute,
        signal,
      ),
    ).rejects.toMatchObject({ code: "repo_mismatch" });

    const protectedPatch = [
      "diff --git a/.env b/.env",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/.env",
      "@@ -0,0 +1 @@",
      "+FOO=bar",
      "",
    ].join("\n");
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: false },
        (program, args, cwd, sig, input) =>
          program === "claude"
            ? Promise.resolve(protectedPatch)
            : execute(program, args, cwd, sig, input),
        signal,
      ),
    ).rejects.toMatchObject({ code: "protected_path" });

    const secretPatch = [
      "diff --git a/README.md b/README.md",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1 +1 @@",
      "-old",
      "+sk-ant-test-token-1234567890abcdef",
      "",
    ].join("\n");
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: false },
        (program, args, cwd, sig, input) =>
          program === "claude"
            ? Promise.resolve(secretPatch)
            : execute(program, args, cwd, sig, input),
        signal,
      ),
    ).rejects.toMatchObject({ code: "secret_detected" });
  });

  it("tolerates pre-existing base check failures only when asked, and reports them", async () => {
    const repoDir = await makeTempRepo({ check: "echo check" });
    const signal = new AbortController().signal;
    const makeExitErr = (code: number) =>
      Object.assign(new Error(`bun failed (${code}): type error`), { exitCode: code });

    // Off by default: a failing check fails the revision without consulting the base.
    let defaultCalls = 0;
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: false, os: "linux" },
        (program, args, cwd, sig, input) => {
          if (program === "claude") return Promise.resolve(validPatch);
          if (program === "bun") {
            defaultCalls += 1;
            return Promise.reject(makeExitErr(1));
          }
          return execute(program, args, cwd, sig, input);
        },
        signal,
        { isolation: "preisolated", checkRepairAttempts: 0 },
      ),
    ).rejects.toMatchObject({ code: "checks_failed" });
    expect(defaultCalls).toBe(1);

    // Opted in and the base commit already fails check -> keep the diff, flag the gates.
    const preexisting = await prepareChange(
      sampleJob,
      repoDir,
      { claude: true, codex: false, docker: false, os: "linux" },
      (program, args, cwd, sig, input) => {
        if (program === "claude") return Promise.resolve(validPatch);
        if (program === "bun") return Promise.reject(makeExitErr(1));
        return execute(program, args, cwd, sig, input);
      },
      signal,
      { isolation: "preisolated", baselineTolerance: true },
    );
    expect(preexisting.diff).toContain("+new");
    expect(preexisting.evidence.tests).toContain("pre-existing baseline failure");
    expect(preexisting.baselineFailures).toEqual(["tests", "typecheck", "lint"]);
    expect(preexisting.results?.tests).toBe("inconclusive");

    // Base commit passes check, proposed change fails -> reject with checks_failed when repair is disabled.
    let bunCalls = 0;
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: false, os: "linux" },
        (program, args, cwd, sig, input) => {
          if (program === "claude") return Promise.resolve(validPatch);
          if (program === "bun") {
            bunCalls += 1;
            return bunCalls === 1 ? Promise.reject(makeExitErr(1)) : Promise.resolve("");
          }
          return execute(program, args, cwd, sig, input);
        },
        signal,
        { isolation: "preisolated", checkRepairAttempts: 0, baselineTolerance: true },
      ),
    ).rejects.toMatchObject({ code: "checks_failed" });
    expect(bunCalls).toBe(2);

    // Bounded repair loop: agent fixes a genuine regression on a follow-up turn.
    let agentTurns = 0;
    const prompts: string[] = [];
    const repaired = await prepareChange(
      sampleJob,
      repoDir,
      { claude: true, codex: false, docker: false, os: "linux" },
      async (program, args, cwd, sig, input) => {
        if (program === "claude") {
          agentTurns += 1;
          prompts.push(input ?? "");
          await writeFile(join(cwd, "README.md"), agentTurns === 1 ? "broken\n" : "fixed\n");
          return agentTurns === 1 ? "Initial edit" : "Fixed check error";
        }
        if (program === "bun") {
          const content = await readFile(join(cwd, "README.md"), "utf8");
          if (content === "broken\n") throw makeExitErr(1);
          return "";
        }
        return execute(program, args, cwd, sig, input);
      },
      signal,
      { isolation: "preisolated", checkRepairAttempts: 1 },
    );
    expect(agentTurns).toBe(2);
    expect(prompts[1]).toContain("Verification checks failed after your edits");
    expect(prompts[1]).toContain("Failing check script: check (exit code 1)");
    expect(prompts[1]).toContain("type error");
    expect(repaired.diff).toContain("+fixed");
    expect(repaired.evidence.tests).toContain("exited successfully");
    expect(repaired.baselineFailures).toBeUndefined();
  });

  it("repairs from a clean tree: no node_modules link, check artifacts or lost transcript", async () => {
    const repoDir = await makeTempRepo({ test: "echo tests" });
    await writeFile(join(repoDir, ".gitignore"), "node_modules/\n");
    await execute("git", ["add", ".gitignore"], repoDir, new AbortController().signal);
    await execute(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@example.test", "commit", "-m", "ignore"],
      repoDir,
      new AbortController().signal,
    );
    await mkdir(join(repoDir, "node_modules", "dep"), { recursive: true });
    const signal = new AbortController().signal;
    let turns = 0;
    const prompts: string[] = [];
    let linkDuringRepair: boolean | undefined;
    const change = await prepareChange(
      sampleJob,
      repoDir,
      { claude: true, codex: false, docker: false, os: "darwin" },
      async (program, args, cwd, sig, input) => {
        if (program === "claude") {
          turns += 1;
          prompts.push(input ?? "");
          if (turns === 2) {
            linkDuringRepair = Boolean(await lstat(join(cwd, "node_modules")).catch(() => null));
            expect(await readFile(join(cwd, "README.md"), "utf8")).toBe("broken\n");
          }
          await writeFile(join(cwd, "README.md"), turns === 1 ? "broken\n" : "fixed\n");
          return turns === 1 ? "Initial edit" : "Fixed";
        }
        if (program === "bun") {
          // Checks leave artifacts behind and print their errors on stdout.
          await writeFile(join(cwd, "coverage-summary.json"), "{}\n");
          await writeFile(join(cwd, "README.md.orig"), "tmp\n");
          if ((await readFile(join(cwd, "README.md"), "utf8")) === "broken\n")
            throw Object.assign(new Error("bun failed (1): ELIFECYCLE"), {
              exitCode: 1,
              output: "README.md:1 expected heading, got 'broken'\nELIFECYCLE",
            });
          return "";
        }
        return execute(program, args, cwd, sig, input);
      },
      signal,
      { isolation: "preisolated" },
    );
    expect(turns).toBe(2);
    expect(linkDuringRepair).toBe(false);
    expect(prompts[1]).toContain("expected heading");
    const files = [...change.diff.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]);
    expect(files).toEqual(["README.md"]);
    // Both turns are kept, numbered, with sequence numbers that keep increasing.
    const records = (change.transcript ?? "").split("\n").map((line) => JSON.parse(line));
    expect(new Set(records.map((r) => r.turn))).toEqual(new Set([1, 2]));
    const seqs = records.map((r) => r.seq as number);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    // The operator's node_modules is untouched.
    expect((await lstat(join(repoDir, "node_modules"))).isDirectory()).toBe(true);
  });

  it("reports the check failure, not a timeout, when the repair turn runs out of time", async () => {
    const repoDir = await makeTempRepo({ test: "echo tests" });
    const control = new AbortController();
    let turns = 0;
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: false, os: "linux" },
        async (program, args, cwd, sig, input) => {
          if (program === "claude") {
            turns += 1;
            if (turns === 2) {
              control.abort();
              throw new Error("claude failed (SIGKILL): aborted");
            }
            await writeFile(join(cwd, "README.md"), "broken\n");
            return "Edit";
          }
          if (program === "bun")
            throw Object.assign(new Error("bun failed (1): failing test"), { exitCode: 1 });
          return execute(program, args, cwd, sig, input);
        },
        control.signal,
        { isolation: "preisolated" },
      ),
    ).rejects.toMatchObject({ code: "checks_failed" });
    expect(turns).toBe(2);
  });

  it("does not repair failures that are not a check script exiting non-zero", async () => {
    const repoDir = await makeTempRepo({ test: "echo tests" });
    let turns = 0;
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: false, os: "linux" },
        async (program, args, cwd, sig, input) => {
          if (program === "claude") {
            turns += 1;
            await writeFile(join(cwd, "README.md"), "edit\n");
            return "Edit";
          }
          // 127: the check command was not found, an environment problem the agent cannot fix.
          if (program === "bun")
            throw Object.assign(new Error("bun failed (127): not found"), { exitCode: 127 });
          return execute(program, args, cwd, sig, input);
        },
        new AbortController().signal,
        { isolation: "preisolated" },
      ),
    ).rejects.toMatchObject({ code: "checks_failed" });
    expect(turns).toBe(1);
  });

  it("starts temporary run clones from origin/main when local HEAD is behind it", async () => {
    const repoDir = await makeTempRepo({});
    const signal = new AbortController().signal;
    const git = (...args: string[]) => execute("git", args, repoDir, signal);
    const oldSha = (await git("rev-parse", "HEAD")).trim();
    await writeFile(join(repoDir, "README.md"), "upstream\n");
    await git("add", "README.md");
    await git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "-m",
      "Upstream commit",
    );
    const upstreamSha = (await git("rev-parse", "HEAD")).trim();
    await git("update-ref", "refs/remotes/origin/main", upstreamSha);
    await git("reset", "--hard", oldSha);

    let seenReadme = "";
    const logs: string[] = [];
    const change = await prepareChange(
      sampleJob,
      repoDir,
      { claude: true, codex: false, docker: false },
      async (program, args, cwd, sig, input) => {
        if (program === "claude") {
          seenReadme = await readFile(join(cwd, "README.md"), "utf8");
          await writeFile(join(cwd, "README.md"), "upstream + edit\n");
          return "Updated";
        }
        return execute(program, args, cwd, sig, input);
      },
      signal,
      { checks: "skip", log: (message) => logs.push(message) },
    );

    expect(seenReadme).toBe("upstream\n");
    expect(change.baseSha).toBe(upstreamSha);
    expect(change.results?.tests).toBe("skipped");
    expect(logs.join("\n")).toContain(
      `origin/main (${upstreamSha.slice(0, 12)}), 1 commit(s) ahead`,
    );
    expect(change.diff).toContain("-upstream");
    expect(change.diff).toContain("+upstream + edit");
    // Operator's checkout stays untouched at oldSha.
    expect((await git("rev-parse", "HEAD")).trim()).toBe(oldSha);
    expect(await readFile(join(repoDir, "README.md"), "utf8")).toBe("old\n");
  });

  async function repoBehindOrigin(upstream: Record<string, string>) {
    const repoDir = await makeTempRepo({});
    const signal = new AbortController().signal;
    const git = (...args: string[]) => execute("git", args, repoDir, signal);
    const oldSha = (await git("rev-parse", "HEAD")).trim();
    for (const [file, content] of Object.entries(upstream))
      await writeFile(join(repoDir, file), content);
    await git("add", ".");
    await git("-c", "user.name=T", "-c", "user.email=t@example.test", "commit", "-m", "Up");
    const upstreamSha = (await git("rev-parse", "HEAD")).trim();
    await git("update-ref", "refs/remotes/origin/main", upstreamSha);
    await git("reset", "--hard", oldSha);
    return { repoDir, oldSha, upstreamSha };
  }

  it("falls back to the local checkout when the fresher base cannot be fetched", async () => {
    const { repoDir, oldSha } = await repoBehindOrigin({ "README.md": "upstream\n" });
    const logs: string[] = [];
    const change = await prepareChange(
      sampleJob,
      repoDir,
      { claude: true, codex: false, docker: false },
      async (program, args, cwd, sig, input) => {
        if (program === "git" && args[0] === "fetch")
          throw new Error("git failed (128): simulated fetch failure");
        if (program === "claude") {
          await writeFile(join(cwd, "README.md"), "local edit\n");
          return "Updated";
        }
        return execute(program, args, cwd, sig, input);
      },
      new AbortController().signal,
      { checks: "skip", log: (message) => logs.push(message) },
    );
    expect(change.diff).toContain("-old");
    expect(change.baseSha).toBe(oldSha);
    expect(logs.join("\n")).toContain("preparing on the local checkout instead");
  });

  it("treats dependency drift on the fresher base as a manifest change", async () => {
    const { repoDir } = await repoBehindOrigin({
      "package.json": JSON.stringify({
        scripts: { test: "echo tests" },
        dependencies: { zod: "4" },
      }),
    });
    await mkdir(join(repoDir, "node_modules"), { recursive: true });
    const logs: string[] = [];
    let ranHostCheck = false;
    // Drift is still surfaced to the operator even when Docker is unavailable.
    await expect(
      prepareChange(
        sampleJob,
        repoDir,
        { claude: true, codex: false, docker: false, os: "darwin" },
        async (program, args, cwd, sig, input) => {
          if (program === "claude") {
            await writeFile(join(cwd, "README.md"), "edit\n");
            return "Updated";
          }
          if (program === "bun") ranHostCheck = true;
          return execute(program, args, cwd, sig, input);
        },
        new AbortController().signal,
        { checks: "auto", log: (message) => logs.push(message) },
      ),
    ).rejects.toMatchObject({ code: "docker_required" });
    expect(ranHostCheck).toBe(false);
    expect(logs.join("\n")).toContain("dependency manifests differ");
  });
});
