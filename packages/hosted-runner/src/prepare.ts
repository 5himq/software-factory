import { execFile, spawn } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { CheckScriptError, isManifestPath, lstatIfPresent, runChecks } from "./checks.ts";
import { diagnostic, type RunnerFailureCode, RunnerPrepareError, redact } from "./failures.ts";
import { buildSpawnSpec, detectIsolation } from "./platform.ts";
import { captureTurn, TRANSCRIPT_LIMIT } from "./transcript.ts";
import type {
  Change,
  CheckScriptRunner,
  Exec,
  Job,
  PrepareOptions,
  RunnerCapabilities,
  RunnerGate,
} from "./types.ts";

export type { Change, CheckScriptRunner, Exec, Job, PrepareOptions, RunnerCapabilities };
export { RunnerPrepareError };

/** Characters of combined stdout/stderr kept on a failed command for diagnosis. */
const OUTPUT_TAIL = 16_384;

export function createExecutor(
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): Exec {
  return (program, args, cwd, signal, input, onChunk, envOverride) => {
    const spawnOptions = envOverride ? { ...options, env: envOverride } : options;
    let spec: ReturnType<typeof buildSpawnSpec>;
    try {
      spec = buildSpawnSpec(program, args, spawnOptions);
    } catch (error) {
      return Promise.reject(error);
    }
    if (onChunk) {
      return new Promise((accept, reject) => {
        const child = spawn(spec.command, spec.args, {
          cwd,
          signal,
          killSignal: "SIGKILL",
          shell: false,
          windowsHide: true,
          ...(envOverride ? { env: envOverride } : {}),
          ...(spec.viaShell ? { windowsVerbatimArguments: true } : {}),
        });
        let stderr = "";
        let streamError: unknown;
        child.stdout.on("data", (data: Buffer) => {
          try {
            onChunk(data);
          } catch (error) {
            streamError = error;
            child.kill("SIGKILL");
          }
        });
        child.stderr.setEncoding("utf8").on("data", (data: string) => {
          // Keep a prefix so a credential split across chunks still has its marker.
          stderr += data.slice(0, Math.max(0, 65536 - stderr.length));
        });
        child.on("error", (error) => {
          streamError ??= error;
        });
        // close follows process exit and draining stdout, also on abort or spawn failure.
        child.on("close", (code) => {
          if (streamError) reject(streamError);
          else if (code === 0) accept("");
          else {
            const err = new Error(
              `${program} failed (${code ?? "unknown"}): ${diagnostic(stderr)}`,
            ) as Error & {
              exitCode?: number;
            };
            if (typeof code === "number") err.exitCode = code;
            reject(err);
          }
        });
        child.stdin.on("error", () => {});
        child.stdin.end(input);
      });
    }
    return new Promise((accept, reject) => {
      const child = execFile(
        spec.command,
        spec.args,
        {
          cwd,
          signal,
          encoding: "utf8",
          maxBuffer: 2 * 1024 * 1024,
          shell: false,
          windowsHide: true,
          ...(envOverride ? { env: envOverride } : {}),
          ...(spec.viaShell ? { windowsVerbatimArguments: true } : {}),
        },
        (error, stdout, stderr) => {
          if (error) {
            const err = new Error(
              `${program} failed (${error.code ?? error.signal ?? "unknown"}): ${diagnostic(stderr ?? "")}`,
            ) as Error & { exitCode?: number; output?: string };
            if (typeof error.code === "number") err.exitCode = error.code;
            // Compilers and linters report on stdout, so keep both streams (redacted first,
            // so truncation cannot cut a credential and expose its tail).
            const output = [stdout, stderr].filter(Boolean).join("\n");
            if (output) err.output = redact(output).slice(-OUTPUT_TAIL);
            reject(err);
          } else {
            accept(stdout);
          }
        },
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    });
  };
}

export const execute: Exec = createExecutor();

export function previewChange(job: Job): Change {
  const note = "Dry run. No repository check was executed.";
  return {
    diff: `diff --git a/runner-preview.md b/runner-preview.md\nnew file mode 100644\n--- /dev/null\n+++ b/runner-preview.md\n@@ -0,0 +1 @@\n+Local runner preview for ${job.runId} revision ${job.revision}\n`,
    summary: `Dry run for ${job.title}`,
    results: {
      protected_paths: "skipped",
      secret_scan: "skipped",
      tests: "skipped",
      typecheck: "skipped",
      lint: "skipped",
    },
    evidence: {
      protected_paths: note,
      secret_scan: note,
      tests: note,
      typecheck: note,
      lint: note,
    },
  };
}

/** Strips markdown code fences and normalizes CRLF to LF for cross-platform `git apply`. */
export function normalizePatch(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/^```(?:diff|patch)?\n|^```\s*$/gm, "")
    .replace(/\n?$/, "\n");
}

/** Extracts `owner/repo` from HTTPS, SSH (`git@host:owner/repo.git`), or `ssh://` remotes. */
export function extractRepoPath(remoteUrl: string): string {
  return remoteUrl
    .trim()
    .replace(/\.git\/?$/, "")
    .replace(/\/$/, "")
    .split(/[:/]/)
    .filter(Boolean)
    .slice(-2)
    .join("/");
}

export async function repositoryOrigin(exec: Exec, repo: string, signal: AbortSignal) {
  const url = (await exec("git", ["remote", "get-url", "origin"], repo, signal)).trim();
  return extractRepoPath(url);
}

const COMMIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

/**
 * Checks whether the local repository's `HEAD` is strictly behind a locally fetched
 * `origin` default branch ref (`origin/HEAD`, `origin/main`, or `origin/master`).
 * Performs only local git queries (no network) and never mutates the repository.
 */
export async function resolveFresherBaseCommit(
  exec: Exec,
  repo: string,
  signal: AbortSignal,
): Promise<{ ref: string; sha: string; behind: number; from: string } | null> {
  const headSha = (
    await exec("git", ["rev-parse", "--verify", "HEAD"], repo, signal).catch(() => "")
  ).trim();
  if (!COMMIT_SHA_RE.test(headSha)) return null;

  const symbolic = (
    await exec("git", ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], repo, signal).catch(
      () => "",
    )
  ).trim();
  const candidates = [
    ...(symbolic.startsWith("refs/remotes/origin/") ? [symbolic] : []),
    "refs/remotes/origin/main",
    "refs/remotes/origin/master",
  ];
  let remoteRef = "";
  let remoteSha = "";
  for (const candidate of candidates) {
    const sha = (
      await exec("git", ["rev-parse", "--verify", "-q", candidate], repo, signal).catch(() => "")
    ).trim();
    if (COMMIT_SHA_RE.test(sha)) {
      remoteRef = candidate;
      remoteSha = sha;
      break;
    }
  }
  if (!remoteRef || !remoteSha || remoteSha === headSha) return null;

  try {
    await exec("git", ["merge-base", "--is-ancestor", headSha, remoteSha], repo, signal);
  } catch {
    // HEAD has diverged or is ahead (e.g. feature branch / local commits); preserve it.
    return null;
  }
  const behindRaw = (
    await exec("git", ["rev-list", "--count", `${headSha}..${remoteSha}`], repo, signal).catch(
      () => "0",
    )
  ).trim();
  const behind = Number(behindRaw);
  if (!Number.isSafeInteger(behind) || behind <= 0) return null;
  return { ref: remoteRef.replace(/^refs\/remotes\//, ""), sha: remoteSha, behind, from: headSha };
}

async function checkLinks(cwd: string, paths: string[]) {
  for (const path of paths) {
    if (!(await lstatIfPresent(join(cwd, path)))?.isSymbolicLink()) continue;
    // Walk components in filesystem order. Normalizing ".." before following a
    // link can hide an escape. Relative dangling links inside the clone are safe.
    const parent = dirname(path);
    const parts = parent === "." ? [] : parent.split(sep);
    const pending = [basename(path)];
    let links = 0;
    while (pending.length) {
      const part = pending.pop();
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!parts.pop()) throw new RunnerPrepareError("symlink_escape");
        continue;
      }
      if (part.toLowerCase() === ".git") throw new RunnerPrepareError("symlink_escape");
      const file = join(cwd, ...parts, part);
      if ((await lstatIfPresent(file))?.isSymbolicLink()) {
        const target = await readlink(file);
        if (isAbsolute(target) || ++links > 40) throw new RunnerPrepareError("symlink_escape");
        pending.push(...target.split(sep).reverse());
      } else {
        parts.push(part);
      }
    }
  }
}

const PROTECTED_PATH_RE =
  /(^|\/)(auth|billing|migrations|infra|\.factory|\.git(hub)?|\.env(?:\..*)?|\.claude)(\/|$)/i;
const SECRET_DIFF_RE =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|sfr_[a-z\d_-]{43}|\bsk-(?:ant-)?[a-z\d_-]{15,}|gh[pousr]_[a-z\d]{24,}|github_pat_[a-z\d_]{20,}|Bearer\s+[\w./+=-]{10,}|https?:\/\/[^/\s:@]+:[^/\s@]+@)/i;

function agentArgs(agent: "claude" | "codex"): string[] {
  return agent === "claude"
    ? [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--setting-sources",
        "user",
        "--strict-mcp-config",
        "--settings",
        '{"disableAllHooks":true}',
        "--disable-slash-commands",
        "--no-session-persistence",
        "--permission-mode",
        "acceptEdits",
        "--tools",
        "Read,Glob,Grep,Edit,Write",
        "--allowedTools",
        "Read,Glob,Grep,Edit,Write",
      ]
    : ["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "-"];
}

function mergeTelemetry(
  previous: Change["telemetry"],
  next: NonNullable<Change["telemetry"]>,
): NonNullable<Change["telemetry"]> {
  if (!previous) return next;
  return {
    harness: next.harness,
    ...(next.model || previous.model ? { model: next.model ?? previous.model } : {}),
    activeMs: previous.activeMs + next.activeMs,
    costUsd: previous.costUsd + next.costUsd,
    ...(previous.inputTokens !== undefined || next.inputTokens !== undefined
      ? { inputTokens: (previous.inputTokens ?? 0) + (next.inputTokens ?? 0) }
      : {}),
    ...(previous.outputTokens !== undefined || next.outputTokens !== undefined
      ? { outputTokens: (previous.outputTokens ?? 0) + (next.outputTokens ?? 0) }
      : {}),
  };
}

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");

/** Readable, redacted tail of a failed check for the repair prompt. */
function checkFailureDetail(error: CheckScriptError): string {
  const text = redact(error.output || error.message)
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/\r\n?/g, "\n")
    .replace(/(?![\n\t])\p{Cc}/gu, " ")
    .trim();
  return text.length > 4000 ? `...${text.slice(-4000)}` : text;
}

async function collectAndValidateDiff(
  run: (name: string, args: string[], input?: string) => Promise<string>,
  cwd: string,
  output: string,
  baseSha: string,
): Promise<{ diff: string; treeSha: string }> {
  if ((await run("git", ["rev-parse", "--verify", "HEAD"])).trim() !== baseSha)
    throw new RunnerPrepareError("patch_invalid", "The agent moved HEAD from the pinned base.");
  if (await run("git", ["status", "--porcelain", "-z"])) {
    const paths = await run("git", [
      "ls-files",
      "--modified",
      "--others",
      "--exclude-standard",
      "-z",
    ]);
    await checkLinks(cwd, paths.split("\0").filter(Boolean));
    await run("git", ["add", "-A"]);
  } else {
    const normalized = normalizePatch(output);
    const start = normalized.search(/^diff --git /m);
    if (start < 0) throw new RunnerPrepareError("no_changes");
    const patch = normalized.slice(start).split(/^```[ \t]*$/m)[0] ?? "";
    await run("git", ["apply", "--index", "--whitespace=nowarn", "-"], patch.replace(/\n?$/, "\n"));
  }
  const diff = await run("git", [
    "diff",
    "--cached",
    "--binary",
    "--no-ext-diff",
    "--no-textconv",
    baseSha,
    "--",
  ]);
  if (!diff.trim()) throw new RunnerPrepareError("no_changes");
  if (SECRET_DIFF_RE.test(diff)) throw new RunnerPrepareError("secret_detected");
  const treeSha = (await run("git", ["write-tree"])).trim();
  if (!COMMIT_SHA_RE.test(treeSha)) throw new RunnerPrepareError("patch_invalid");
  return { diff, treeSha };
}

// Reconstruct from the operator's repository, never the agent's mutable clone. Only
// the patch is transferred; ignored files and repository-local settings stay behind.
async function reconstruct(
  exec: Exec,
  repo: string,
  dir: string,
  signal: AbortSignal,
  baseSha: string,
  diff: string,
  treeSha: string,
) {
  const cwd = join(dir, "repo");
  await exec(
    "git",
    [
      "clone",
      "--local",
      "--no-hardlinks",
      "--no-checkout",
      "-c",
      "core.autocrlf=false",
      "--",
      repo,
      cwd,
    ],
    dir,
    signal,
  );
  const git = (args: string[], input?: string) => exec("git", args, cwd, signal, input);
  await git(["checkout", "--detach", baseSha]);
  await git(["apply", "--index", "--whitespace=nowarn", "-"], diff);
  if ((await git(["write-tree"])).trim() !== treeSha)
    throw new RunnerPrepareError(
      "patch_invalid",
      "The patch did not reproduce the submitted tree.",
    );
  const paths = await git(["diff", "--cached", "--name-only", "--no-renames", "-z", baseSha, "--"]);
  const changed = paths.split("\0").filter(Boolean);
  if (changed.some((p) => PROTECTED_PATH_RE.test(p)))
    throw new RunnerPrepareError("protected_path");
  await checkLinks(cwd, changed);
  return { cwd, changed };
}

export async function prepareChange(
  job: Job,
  repoDir: string,
  caps: RunnerCapabilities,
  exec: Exec,
  signal: AbortSignal,
  options: PrepareOptions = {},
): Promise<Change> {
  const agent =
    options.agent && options.agent !== "auto" ? options.agent : caps.claude ? "claude" : "codex";
  if (!caps[agent]) throw new RunnerPrepareError("agent_missing");
  const platform = options.platform ?? process.platform;
  const isolation = detectIsolation(options.isolation, options.env);
  // In preisolated mode the agent CLI runs in this process's environment,
  // steered by job content (title/body/feedback). It needs its own model
  // credentials, but never the runner's factory identity: without an
  // envOverride the child inherits FACTORY_RUNNER_TOKEN (see createExecutor),
  // letting a prompt-injected agent read the token from its environment and
  // claim jobs as this runner. Mirror the check scripts' scrub (checks.ts),
  // keeping model keys the agent legitimately operates with.
  const agentEnv =
    isolation === "preisolated"
      ? Object.fromEntries(
          Object.entries(options.env ?? process.env).filter(
            ([key]) => !/^(FACTORY_RUNNER_TOKEN|FACTORY_ENROLL_TOKEN)$/i.test(key),
          ),
        )
      : undefined;
  const repo = resolve(repoDir);
  const maxRepairAttempts = Math.max(0, Math.min(3, options.checkRepairAttempts ?? 1));
  let stage: RunnerFailureCode = "repo_mismatch";
  let capture: ReturnType<typeof captureTurn> | undefined;
  let trace: Pick<Change, "transcript" | "telemetry"> = {};
  let turn = 0;
  let nextSeq = 1;
  // A check failure the repair turn has not resolved yet; it outranks a later timeout.
  let pendingCheckFailure: CheckScriptError | undefined;
  let tmp: string | undefined;
  // Keep every turn's records: the first turn wrote most of the change.
  const settle = (finished: ReturnType<ReturnType<typeof captureTurn>["finish"]>) => {
    capture = undefined;
    nextSeq += finished.records;
    const transcript = [trace.transcript, finished.transcript].filter(Boolean).join("\n");
    trace = {
      ...(transcript && { transcript }),
      telemetry: mergeTelemetry(trace.telemetry, finished.telemetry),
    };
    return finished;
  };
  try {
    if ((await repositoryOrigin(exec, repo, signal)).toLowerCase() !== job.repo.toLowerCase())
      throw new RunnerPrepareError("repo_mismatch");
    stage = "clone_failed";
    tmp = await mkdtemp(join(tmpdir(), "sf-local-runner-"));
    const cwd = join(tmp, "repo");
    await exec(
      "git",
      ["clone", "--local", "--no-hardlinks", "-c", "core.autocrlf=false", "--", repo, cwd],
      tmp,
      signal,
    );
    const run = (name: string, args: string[], input?: string) =>
      exec(name, args, cwd, signal, input);
    // Keep locally generated dependencies out of the proposed patch.
    await mkdir(join(cwd, ".git", "info"), { recursive: true });
    await appendFile(join(cwd, ".git", "info", "exclude"), "\n/node_modules\n");

    let baseManifestChanged = false;
    const fresher = await resolveFresherBaseCommit(exec, repo, signal).catch(() => null);
    if (fresher) {
      const moved = await run("git", ["fetch", "--no-tags", "--", repo, fresher.sha])
        .then(() => run("git", ["checkout", "--detach", "FETCH_HEAD"]))
        .then(
          () => true,
          () => false,
        );
      signal.throwIfAborted();
      if (moved) {
        // The operator's node_modules match their checkout, not the fresher base.
        const drift = await run("git", [
          "diff",
          "--name-only",
          "--no-renames",
          "-z",
          fresher.from,
          fresher.sha,
        ]).catch(() => null);
        baseManifestChanged = drift === null || drift.split("\0").some(isManifestPath);
        options.log?.(
          `Preparing on ${diagnostic(fresher.ref)} (${fresher.sha.slice(0, 12)}), ${fresher.behind} commit(s) ahead of the local checkout${baseManifestChanged ? "; dependency manifests differ, so host checks treat dependencies as changed" : ""}.`,
        );
      } else {
        options.log?.(
          `Could not check out ${diagnostic(fresher.ref)}; preparing on the local checkout instead.`,
        );
      }
    }
    const baseSha = (await run("git", ["rev-parse", "--verify", "HEAD"])).trim();
    if (!COMMIT_SHA_RE.test(baseSha)) throw new RunnerPrepareError("clone_failed");

    const runAgent = async (prompt: string, turnSuffix = "") => {
      stage = "agent_failed";
      turn += 1;
      const turnCapture = captureTurn(
        agent,
        `${job.runId}-${job.revision}${turnSuffix}`,
        options.onEvent,
        {
          turn,
          firstSeq: nextSeq,
          budget:
            TRANSCRIPT_LIMIT - (trace.transcript ? Buffer.byteLength(trace.transcript) + 1 : 0),
        },
      );
      capture = turnCapture;
      const raw = await exec(
        agent,
        agentArgs(agent),
        cwd,
        signal,
        prompt,
        turnCapture.chunk,
        agentEnv,
      );
      const finished = settle(turnCapture.finish(raw, false));
      if (finished.failed) throw new RunnerPrepareError("agent_failed");
      return finished.output;
    };

    const initialPrompt = [
      "Edit or create files directly in this repository to implement the task. Do not commit. Avoid protected paths (.git, .github, .env, .claude, auth, billing, migrations, infra, .factory). Finish with a brief 1-2 sentence summary.",
      job.title,
      job.body,
      job.feedback,
    ]
      .filter(Boolean)
      .join("\n\n");

    let output = await runAgent(initialPrompt);
    let diff = "";
    let treeSha = "";
    let results: Change["results"];
    let evidence: Change["evidence"] | undefined;
    let baselineFailures: RunnerGate[] = [];

    for (let attempt = 0; ; attempt += 1) {
      stage = "patch_invalid";
      ({ diff, treeSha } = await collectAndValidateDiff(run, cwd, output, baseSha));
      const scratch = await mkdtemp(join(tmpdir(), "sf-local-runner-check-"));
      try {
        const verified = await reconstruct(exec, repo, scratch, signal, baseSha, diff, treeSha);
        stage = "checks_failed";
        ({ evidence, results, baselineFailures } = await runChecks(
          exec,
          repo,
          verified.cwd,
          signal,
          caps,
          verified.changed,
          options.checks,
          {
            isolation,
            platform,
            baseManifestChanged,
            ...(options.baselineTolerance === true && { baselineTolerance: true }),
            ...(options.env ? { env: options.env } : {}),
            ...(options.runNativeCheck ? { runNativeCheck: options.runNativeCheck } : {}),
          },
        ));
        pendingCheckFailure = undefined;
        break;
      } catch (checkError) {
        if (
          !(checkError instanceof CheckScriptError) ||
          attempt >= maxRepairAttempts ||
          signal.aborted
        )
          throw checkError;
        pendingCheckFailure = checkError;
        // The original checkout has only the agent edits. Unstage them for the repair turn.
        await run("git", ["reset", "--quiet"]);
        const detail = checkFailureDetail(checkError);
        output = await runAgent(
          [
            "Verification checks failed after your edits. Fix the failing check errors below directly in the repository without committing or touching protected paths (.git, .github, .env, .claude, auth, billing, migrations, infra, .factory). Finish with a brief 1-2 sentence summary.",
            `Failing check script: ${checkError.script} (exit code ${checkError.exitCode ?? "unknown"}).`,
            detail && `Check output (tail):\n${detail}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          `-repair-${attempt + 1}`,
        );
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    }
    signal.throwIfAborted();
    return {
      diff,
      summary: job.title,
      evidence,
      ...(baselineFailures.length > 0 && { baselineFailures }),
      baseSha,
      treeSha,
      results,
      ...trace,
    };
  } catch (error) {
    const failure =
      error instanceof RunnerPrepareError && error.code === "secret_detected"
        ? error
        : signal.aborted
          ? pendingCheckFailure
            ? new RunnerPrepareError(
                "checks_failed",
                `${pendingCheckFailure.message} The repair turn did not finish before the deadline.`,
              )
            : new RunnerPrepareError("timeout")
          : error instanceof RunnerPrepareError
            ? error
            : new RunnerPrepareError(stage, error instanceof Error ? error.message : "");
    if (capture) settle(capture.finish("", true));
    if (trace.telemetry) failure.telemetry = trace.telemetry;
    if (failure.code !== "secret_detected" && trace.transcript)
      failure.transcript = trace.transcript;
    throw failure;
  } finally {
    if (tmp) await rm(tmp, { recursive: true, force: true });
  }
}
