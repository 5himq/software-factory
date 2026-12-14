/**
 * Skills for an agent stage (architecture plan §5.7), from two places:
 *
 * - the agent's own `skills`, each `<https repository URL>#<directory>@<full commit>`, fetched
 *   with the host's git (`createGitSkillFetcher`);
 * - the skills a `ResourceResolver` (`@agentrail/resources`) resolved for the run's profile: its
 *   pinned bundle's skills and extra text skills from search, already checked against their
 *   digests (`fromResolved`).
 *
 * Both are fetched outside the sandbox, before it starts, and rendered into the run's own harness
 * config directory (never the developer's), one directory per skill name (`combineSkills`).
 */
import type { ErrorInfo } from "@agentrail/contracts";
import { type GitReaderOptions, openGitTree, type ResolvedSkill } from "@agentrail/resources";
import type { Sandbox } from "@agentrail/sandbox";
import type { Result } from "@agentrail/workflow";
import { fail, messageOf, ok, type Step } from "./errors.ts";

export type SkillRef = {
  /** The ref as the agent wrote it. */
  ref: string;
  url: string;
  /** The skill's directory inside the repository, without leading or trailing slashes. */
  directory: string;
  commit: string;
  /** The directory's last segment: where the skill is rendered. */
  name: string;
};

/** A file of a skill, relative to the skill's directory. */
export type SkillFile = { path: string; content: Uint8Array };

export interface SkillFetcher {
  /** The files under the skill's directory at its commit. Errors: `skill_fetch_failed`, `skill_invalid`. */
  fetch(skill: SkillRef, signal: AbortSignal): Promise<Result<SkillFile[], ErrorInfo>>;
}

/** A skill a resolver resolved from a profile's catalog: pinned by its digest, not a commit. */
export type CatalogSkillRef = {
  /** `<namespace>/<name>@<version>`. */
  ref: string;
  id: string;
  version: string;
  digest: string;
  /** The id's last segment: where the skill is rendered. */
  name: string;
};

export type FetchedSkill = { skill: SkillRef | CatalogSkillRef; files: SkillFile[] };

const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const MAX_SKILL_FILES = 200;
export const MAX_SKILL_BYTES = 4 * 1024 * 1024;

export function parseSkillRef(ref: string): Step<SkillRef> {
  const at = ref.lastIndexOf("@");
  // Leave at least one character in the directory, even when it ends in '#'.
  const hash = ref.lastIndexOf("#", at - 2);
  const url = ref.slice(0, hash);
  const rawDir = ref.slice(hash + 1, at);
  const commit = ref.slice(at + 1);
  if (
    hash < 0 ||
    !/^https:\/\/\S+$/.test(url) ||
    !/^[^@\s]+$/.test(rawDir) ||
    !COMMIT.test(commit)
  ) {
    return fail(
      "skill_invalid",
      `skill ${ref} is not '<https URL>#<directory>@<full commit>'`,
      false,
    );
  }
  const directory = rawDir.replace(/^\/+/, "").replace(/([^/])\/+$/, "$1");
  const segments = directory.split("/");
  if (!directory || segments.some((s) => s === "" || s === "." || s === "..")) {
    return fail("skill_invalid", `skill ${ref} has an invalid directory`, false);
  }
  const name = segments[segments.length - 1] as string;
  if (!SKILL_NAME.test(name)) {
    return fail("skill_invalid", `skill ${ref}: ${name} can't be a skill directory name`, false);
  }
  return ok({ ref, url, directory, commit, name });
}

/** A path inside a skill: relative, normalized, never escaping it. */
export function safeSkillPath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\0") || path.includes("\\")) return false;
  return path.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

export async function fetchSkills(
  refs: readonly string[],
  fetcher: SkillFetcher,
  signal: AbortSignal,
): Promise<Step<FetchedSkill[]>> {
  const parsed: SkillRef[] = [];
  const names = new Set<string>();
  for (const ref of refs) {
    const one = parseSkillRef(ref);
    if (!one.ok) return one;
    if (names.has(one.value.name)) {
      return fail(
        "skill_invalid",
        `two skills are named ${one.value.name}; rename one directory`,
        false,
      );
    }
    names.add(one.value.name);
    parsed.push(one.value);
  }
  const out: FetchedSkill[] = [];
  for (const skill of parsed) {
    const { ref } = skill;
    let fetched: Result<SkillFile[], ErrorInfo>;
    try {
      fetched = await fetcher.fetch(skill, signal);
    } catch (error) {
      return fail("skill_fetch_failed", `skill ${ref}: ${messageOf(error)}`, true);
    }
    if (!fetched.ok) {
      return fail(
        fetched.error.code,
        `skill ${ref}: ${fetched.error.message}`,
        fetched.error.code !== "skill_invalid",
      );
    }
    const files = fetched.value;
    const total = files.reduce((n, f) => n + f.content.byteLength, 0);
    if (files.length > MAX_SKILL_FILES || total > MAX_SKILL_BYTES) {
      return fail(
        "skill_invalid",
        `skill ${ref} is larger than ${MAX_SKILL_FILES} files or ${MAX_SKILL_BYTES} bytes`,
        false,
      );
    }
    const bad = files.find((f) => !safeSkillPath(f.path));
    if (bad)
      return fail(
        "skill_invalid",
        `skill ${ref} has an unsafe path ${JSON.stringify(bad.path)}`,
        false,
      );
    if (!files.some((f) => f.path === "SKILL.md")) {
      return fail("skill_invalid", `skill ${ref} has no SKILL.md`, false);
    }
    out.push({ skill, files });
  }
  return ok(out);
}

/** Writes each skill to `<skillsDir>/<name>/` in the sandbox. `skillsDir` is workspace-relative. */
export async function renderSkills(
  sandbox: Sandbox,
  skillsDir: string,
  skills: readonly FetchedSkill[],
): Promise<void> {
  for (const { skill, files } of skills) {
    for (const file of files) {
      await sandbox.files.write(`${skillsDir}/${skill.name}/${file.path}`, file.content);
    }
  }
}

// ─── Skills from a profile's resources ──────────────────────────────────────────────────────

/**
 * Skills a `ResourceResolver` resolved (a profile's bundle, extra text skills), as skills to
 * render. The resolver has already checked their digests and paths; executables keep no mode in
 * the sandbox, as with the agent's own skills.
 */
export function fromResolved(
  skills: readonly Pick<ResolvedSkill, "id" | "name" | "version" | "digest" | "files">[],
): FetchedSkill[] {
  return skills.map((s) => ({
    skill: {
      ref: `${s.id}@${s.version}`,
      id: s.id,
      version: s.version,
      digest: s.digest,
      name: s.name,
    },
    files: s.files.map((f) => ({ path: f.path, content: f.content })),
  }));
}

/**
 * The skills to render, in order: the agent's own, then its profile's bundle, then extras. Each
 * renders into a directory named after it, so two with one name are refused, never merged or
 * overwritten.
 */
export function combineSkills(
  ...groups: readonly (readonly FetchedSkill[])[]
): Step<FetchedSkill[]> {
  const out: FetchedSkill[] = [];
  const by = new Map<string, string>();
  for (const group of groups) {
    for (const one of group) {
      const earlier = by.get(one.skill.name);
      if (earlier !== undefined) {
        return fail(
          "skill_invalid",
          `two skills are named ${one.skill.name} (${earlier} and ${one.skill.ref}); rename one`,
          false,
        );
      }
      by.set(one.skill.name, one.skill.ref);
      out.push(one);
    }
  }
  return ok(out);
}

// ─── A fetcher over the host's git ────────────────────────────────────────────────────────────

export type GitSkillFetcherOptions = {
  /** Default: `git` on PATH. */
  git?: string;
  /**
   * Rewrites a skill's URL before fetching. Tests only: a profile's catalog and the offline
   * mirror are `@agentrail/resources`' job, which checks digests.
   */
  rewriteUrl?: (url: string) => string;
  /** Allow `file:` URLs after rewriting. Tests only. */
  allowFileUrls?: boolean;
  timeoutMs?: number;
};

/**
 * Fetches a skill with the host's `git`, through `@agentrail/resources`' reader: a bare
 * repository in a temporary directory, the one pinned commit, and the blobs under the directory
 * read with `cat-file`. Nothing from the repository is checked out or run, and symlinks and
 * submodules in the skill are refused. Only https URLs are fetched (and `file:` when a test
 * allows it): a local path is never read in place.
 */
export function createGitSkillFetcher(options: GitSkillFetcherOptions = {}): SkillFetcher {
  const reader: GitReaderOptions = {
    ...(options.git ? { git: options.git } : {}),
    ...(options.allowFileUrls ? { allowFileUrls: true } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  };
  return {
    async fetch(skill, signal) {
      const url = options.rewriteUrl ? options.rewriteUrl(skill.url) : skill.url;
      // The reader also reads absolute paths in place; a skill URL is never one.
      if (!url.startsWith("https://") && !(url.startsWith("file://") && options.allowFileUrls)) {
        return {
          ok: false,
          error: { code: "skill_invalid", message: "only https skill URLs are fetched" },
        };
      }
      const opened = await openGitTree(url, skill.commit, reader, signal);
      if (!opened.ok) return { ok: false, error: skillError(opened.error) };
      try {
        const files = await opened.value.files(skill.directory, signal);
        if (!files.ok) return { ok: false, error: skillError(files.error) };
        if (files.value.length === 0) {
          return {
            ok: false,
            error: { code: "skill_invalid", message: `no files under ${skill.directory}` },
          };
        }
        return { ok: true, value: files.value.map((f) => ({ path: f.path, content: f.content })) };
      } finally {
        await opened.value.close();
      }
    },
  };
}

/** The reader's errors as a skill fetch's: unreachable is retryable, the rest is the skill's. */
function skillError(error: { code: string; message: string }): ErrorInfo {
  return {
    code: error.code === "resource_unavailable" ? "skill_fetch_failed" : "skill_invalid",
    message: error.message,
  };
}
