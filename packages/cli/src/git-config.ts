/**
 * Reads a `.factory/` directory as it is at a git revision, into a temporary directory that
 * validate's loader can read. `factory plan` compares that with the working tree (or with a
 * second revision).
 *
 * Only git objects are read: no checkout, no hooks, no file from the revision is executed. Git's
 * ambient configuration, prompts and replacement objects are off, through the same
 * `isolatedGitEnv` the verify pipeline uses (packages/verify/src/git-env.ts). Only regular files
 * are written; symlinks and submodules in the tree are skipped.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { isolatedGitEnv, readBlobs } from "@agentrail/verify";

const run = promisify(execFile);

export type GitResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string | undefined> {
  try {
    const { stdout } = await run("git", ["-C", cwd, ...args], {
      env: isolatedGitEnv(),
      maxBuffer: 64 * 1024 * 1024,
      ...(signal ? { signal } : {}),
    });
    return stdout;
  } catch {
    return undefined;
  }
}

/** The top of the working tree that holds `dir`, or undefined outside a git repository. */
export async function gitTop(dir: string): Promise<string | undefined> {
  return (await git(dir, ["rev-parse", "--show-toplevel"]))?.trim() || undefined;
}

/** The full commit id a revision names. */
export async function resolveCommit(top: string, rev: string): Promise<GitResult<string>> {
  // A revision that starts with "-" would be read as an option.
  if (rev === "" || rev.startsWith("-") || /[\s\0]/.test(rev))
    return { ok: false, error: `not a git revision: ${JSON.stringify(rev)}` };
  const sha = (
    await git(top, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`])
  )?.trim();
  return sha
    ? { ok: true, value: sha }
    : { ok: false, error: `no commit named ${JSON.stringify(rev)} in this repository` };
}

export interface BaseChoice {
  /** The revision as a person would write it, such as `origin/main`. */
  rev: string;
  commit: string;
  /** `merge-base`: where HEAD left the default branch. `head`: the last commit. */
  how: "merge-base" | "head";
}

/**
 * The base to compare with when none is given: the commit where HEAD left the default branch
 * (`origin/HEAD`, else `origin/main`, `origin/master`, `main`, `master`), so the plan covers
 * everything a pull request from this branch would change. Without such a branch: HEAD, so the
 * plan covers what isn't committed yet.
 */
export async function defaultBase(top: string): Promise<GitResult<BaseChoice>> {
  const head = await resolveCommit(top, "HEAD");
  if (!head.ok)
    return { ok: false, error: "this repository has no commit yet; pass --base <revision>" };
  const remoteHead = (
    await git(top, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
  )?.trim();
  const candidates = [remoteHead, "origin/main", "origin/master", "main", "master"].filter(
    (c): c is string => !!c,
  );
  for (const rev of candidates) {
    const tip = await resolveCommit(top, rev);
    if (!tip.ok) continue;
    const base = (await git(top, ["merge-base", "HEAD", tip.value]))?.trim();
    if (base) return { ok: true, value: { rev, commit: base, how: "merge-base" } };
  }
  return { ok: true, value: { rev: "HEAD", commit: head.value, how: "head" } };
}

/** A path git stored in a tree, checked before it is joined onto a directory. */
function safeRelative(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || path.includes("\0"))
    return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export interface TreeCopy {
  /** The copied `.factory` directory, or undefined when the revision has none. */
  dir: string | undefined;
  dispose(): Promise<void>;
}

const MAX_FILES = 2000;
const MAX_BYTES = 16 * 1024 * 1024;

/**
 * Copies the directory `rel` (a path from the repository top, `/`-separated) at `commit` into a
 * temporary directory named `.factory`, so display paths read the same as the working tree's.
 */
export async function readTreeAt(
  top: string,
  commit: string,
  rel: string,
): Promise<GitResult<TreeCopy>> {
  if (!safeRelative(rel)) return { ok: false, error: `not a path inside the repository: ${rel}` };
  const listing = await git(top, ["ls-tree", "-r", "-z", "--long", commit, "--", rel]);
  if (listing === undefined)
    return { ok: false, error: `could not read ${rel} at ${commit.slice(0, 12)}` };
  const entries = listing.split("\0").filter((line) => line !== "");
  if (entries.length === 0) return { ok: true, value: { dir: undefined, dispose: async () => {} } };

  const root = await mkdtemp(join(tmpdir(), "factory-plan-"));
  const dispose = () => rm(root, { recursive: true, force: true });
  const target = join(root, ".factory");
  try {
    let files = 0;
    let bytes = 0;
    const wanted: { inside: string; oid: string; size: number }[] = [];
    for (const entry of entries) {
      // "<mode> <type> <object> <size>\t<path>"
      const tab = entry.indexOf("\t");
      const [mode, type, object, size] = entry.slice(0, tab).split(/\s+/);
      const path = entry.slice(tab + 1);
      if (type !== "blob" || (mode !== "100644" && mode !== "100755")) continue;
      const inside = path.startsWith(`${rel}/`) ? path.slice(rel.length + 1) : "";
      if (!object || !safeRelative(inside)) throw new Error(`unsafe path in the tree: ${path}`);
      files++;
      bytes += Number(size);
      if (files > MAX_FILES || bytes > MAX_BYTES)
        throw new Error(`${rel} is larger than ${MAX_FILES} files or ${MAX_BYTES} bytes`);
      wanted.push({ inside, oid: object, size: Number(size) });
    }
    // One git process for all of them, not one each (#261).
    const blobs = await readBlobs(top, wanted, { env: isolatedGitEnv() });
    for (const [i, { inside }] of wanted.entries()) {
      const file = join(target, inside);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, blobs[i] as Buffer);
    }
    if (files === 0) {
      await dispose();
      return { ok: true, value: { dir: undefined, dispose: async () => {} } };
    }
    return { ok: true, value: { dir: target, dispose } };
  } catch (error) {
    await dispose();
    const why = error instanceof Error && !("code" in error) ? `: ${error.message}` : "";
    return { ok: false, error: `could not read ${rel} at ${commit.slice(0, 12)}${why}` };
  }
}
