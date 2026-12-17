/**
 * Reads `.factory/` at a pull request's base commit into a temporary directory, so validate's
 * loader can parse it. The head revision is never read.
 *
 * The commit comes from a local repository when it already has it (a GitHub Actions checkout,
 * a developer's clone): objects are content-addressed, so a commit id names exactly one tree
 * whatever else that repository holds. Otherwise the commit is fetched, shallow, from the
 * change's clone URL into a throwaway object store, with Git's ambient configuration, prompts
 * and redirects off (the same rules as the verifier's checkouts). Only regular files are
 * written; symlinks and submodules in the tree are skipped.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Change } from "@agentrail/gates";
import type { ConfigLoader, LoadConfigResult } from "./config.ts";
import { readBlobs } from "./git-blobs.ts";
import { isolatedGitEnv } from "./git-env.ts";

const run = promisify(execFile);

/** Returns the `Authorization` header value for a clone URL, or undefined for none. */
export type GitAuth = (
  url: URL,
  signal: AbortSignal,
) => Promise<{ authorization: string } | undefined>;

export type FactoryTreeOptions = {
  /** A repository that may already have the base commit (default: none). */
  localRepo?: string;
  gitAuth?: GitAuth;
  /** Most files read from `.factory/` (default 2,000). */
  maxFiles?: number;
  /** Most bytes read in total (default 8 MiB). */
  maxBytes?: number;
};

export type FactoryTree =
  | { ok: true; dir: string; dispose(): Promise<void> }
  | { ok: true; dir: undefined }
  | { ok: false; error: string };

const GIT_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** A path git stored in a tree, checked before it is joined onto a directory. */
function safeRelative(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || path.includes("\0"))
    return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

async function hasCommit(gitDir: string, sha: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  try {
    const { stdout } = await run("git", ["-C", gitDir, "cat-file", "-t", sha], { env, signal });
    return stdout.trim() === "commit";
  } catch {
    return false;
  }
}

async function source(url: string): Promise<string | URL> {
  if (/^https:\/\//i.test(url)) {
    const https = new URL(url);
    if (https.username || https.password || https.search || https.hash)
      throw new Error("use a clean HTTPS clone URL and supply Git authentication separately");
    return https;
  }
  if (url.includes("://") || url.includes("::"))
    throw new Error("only local paths and HTTPS clone URLs are fetched");
  return realpath(url);
}

/** Copies `.factory/` at `change.base.sha` into a temporary directory. */
export async function readFactoryTree(
  change: Change,
  signal: AbortSignal,
  options: FactoryTreeOptions = {},
): Promise<FactoryTree> {
  const sha = change.base.sha;
  if (!GIT_SHA.test(sha)) return { ok: false, error: "the base revision is not a full commit id" };
  const root = await mkdtemp(join(tmpdir(), "factory-base-config-"));
  const dispose = () => rm(root, { recursive: true, force: true });
  const env = isolatedGitEnv(root);
  try {
    let gitDir: string;
    if (options.localRepo && (await hasCommit(options.localRepo, sha, env, signal))) {
      gitDir = options.localRepo;
    } else {
      gitDir = join(root, "objects.git");
      await mkdir(gitDir);
      const format = sha.length === 64 ? "sha256" : "sha1";
      await run("git", ["init", "--bare", "--template=", `--object-format=${format}`, gitDir], {
        env,
        signal,
      });
      const from = await source(change.repo.url);
      const credential =
        typeof from === "string" ? undefined : await options.gitAuth?.(from, signal);
      if (credential && !/^[ -~]+$/.test(credential.authorization))
        throw new Error("invalid Git Authorization header");
      const fetchEnv = credential
        ? {
            ...env,
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "http.extraHeader",
            GIT_CONFIG_VALUE_0: `Authorization: ${credential.authorization}`,
          }
        : env;
      const protocol = typeof from === "string" ? "file" : "https";
      await run(
        "git",
        [
          "-C",
          gitDir,
          "-c",
          "protocol.allow=never",
          "-c",
          `protocol.${protocol}.allow=always`,
          "-c",
          "http.followRedirects=false",
          "-c",
          "uploadpack.allowAnySHA1InWant=true",
          "fetch",
          "--no-tags",
          "--no-recurse-submodules",
          "--depth=1",
          "--",
          from.toString(),
          sha,
        ],
        { env: fetchEnv, signal },
      );
      if (!(await hasCommit(gitDir, sha, env, signal)))
        throw new Error("the base revision is not a commit");
    }

    const listing = await run(
      "git",
      ["-C", gitDir, "ls-tree", "-r", "-z", "--long", sha, "--", ".factory"],
      {
        env,
        signal,
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    const entries = listing.stdout.split("\0").filter((line) => line !== "");
    if (entries.length === 0) {
      await dispose();
      return { ok: true, dir: undefined };
    }
    const maxFiles = options.maxFiles ?? 2000;
    const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
    let files = 0;
    let bytes = 0;
    const tree = join(root, "tree");
    const wanted: { path: string; oid: string; size: number }[] = [];
    for (const entry of entries) {
      // "<mode> <type> <object> <size>\t<path>"
      const tab = entry.indexOf("\t");
      const [mode, type, object, size] = entry.slice(0, tab).split(/\s+/);
      const path = entry.slice(tab + 1);
      if (type !== "blob" || (mode !== "100644" && mode !== "100755")) continue;
      if (!safeRelative(path) || !object) throw new Error(`unsafe path in the base tree: ${path}`);
      files++;
      bytes += Number(size);
      if (files > maxFiles || bytes > maxBytes)
        throw new Error(
          `.factory/ at the base revision is larger than ${maxFiles} files or ${maxBytes} bytes`,
        );
      wanted.push({ path, oid: object, size: Number(size) });
    }
    // One git process for all of them, not one each (#261).
    const blobs = await readBlobs(gitDir, wanted, { env, signal });
    for (const [i, { path }] of wanted.entries()) {
      const target = join(tree, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, blobs[i] as Buffer);
    }
    return { ok: true, dir: join(tree, ".factory"), dispose };
  } catch (error) {
    await dispose();
    signal.throwIfAborted();
    // Git's messages can echo the URL or headers; say only what failed.
    const message = error instanceof Error && !("code" in error) ? `: ${error.message}` : "";
    return { ok: false, error: `could not read .factory/ at base ${sha.slice(0, 12)}${message}` };
  }
}

/**
 * A ConfigLoader that reads `.factory/` at the base commit and hands the directory to `parse`
 * (for `factory gate run`, validate's loader). The directory is removed afterwards.
 */
export function baseConfigLoader(
  parse: (factoryDir: string) => LoadConfigResult | Promise<LoadConfigResult>,
  options: FactoryTreeOptions = {},
): ConfigLoader {
  return async (change, signal) => {
    const tree = await readFactoryTree(change, signal, options);
    if (!tree.ok) return tree;
    if (tree.dir === undefined)
      return {
        ok: true,
        config: undefined,
        detail: `the base revision ${change.base.sha.slice(0, 12)} has no .factory/ directory`,
      };
    try {
      return await parse(tree.dir);
    } finally {
      await tree.dispose();
    }
  };
}
