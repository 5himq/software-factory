/**
 * The git catalog backend (ADR-0003's default): resources under `.factory/resources/` at one
 * reviewed commit of a repository, with the lock beside them.
 *
 * ```
 * .factory/resources/
 *   resources.lock.json
 *   bundles/<namespace>/<name>/<version>/bundle.yaml   (and its prompts)
 *   skills/<namespace>/<name>/<version>/SKILL.md       (and the skill's other files)
 * ```
 *
 * It reports what the lock says and the bytes it read; the resolver compares them. A bundle
 * naming a skill the lock doesn't list is a lock mismatch: the lock must cover everything.
 *
 * Lock problems are `lock_mismatch`, apart from an absent resource (`resource_not_found`: the
 * lock doesn't pin it and the catalog has no files for it):
 * - no lock file, or one that can't be read or parsed;
 * - a resource the catalog carries but the lock doesn't pin;
 * - a pin whose resource the catalog doesn't carry.
 *
 * Reads are bounded: a bundle with all its skills shares one read budget, and a search reads at
 * most `MAX_SEARCH_SCAN` skills' `SKILL.md` and `MAX_SEARCH_BYTES` in all.
 */
import { type GitReaderOptions, type GitTree, openGitTree, type ReadBudget } from "./git.ts";
import { type CatalogLock, LOCK_FILE, parseLock, pinKey } from "./lock.ts";
import {
  asText,
  frontMatter,
  MAX_QUERY_WORDS,
  MAX_SEARCH_BYTES,
  MAX_SEARCH_SCAN,
  MAX_TOTAL_BYTES,
  MAX_TOTAL_FILES,
  nameOf,
  namespaceOf,
  parseManifest,
} from "./rules.ts";
import {
  err,
  type FetchedSkill,
  ok,
  type Provenance,
  type ResourceBackend,
  type Result,
  type SkillCandidate,
} from "./types.ts";
import { compareVersions } from "./version.ts";

export type GitCatalogOptions = GitReaderOptions & {
  /** An absolute path to a local repository, or an https URL. */
  repository: string;
  /** The reviewed revision every read comes from. */
  commit: string;
  /** Default `.factory/resources`. */
  root?: string;
};

export function createGitCatalog(options: GitCatalogOptions): ResourceBackend {
  const root = (options.root ?? ".factory/resources")
    .replace(/^\/+/, "")
    .replace(/([^/])\/+$/, "$1");
  const provenance: Provenance = {
    served: "git",
    origin: "git",
    repository: options.repository,
    commit: options.commit,
  };

  async function withTree<T>(
    signal: AbortSignal,
    body: (tree: GitTree, lock: CatalogLock) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    const opened = await openGitTree(options.repository, options.commit, options, signal);
    if (!opened.ok) return opened;
    const tree = opened.value;
    try {
      const raw = await tree.file(`${root}/${LOCK_FILE}`, signal);
      if (!raw.ok) {
        if (raw.error.code === "resource_unavailable") return raw;
        return err("lock_mismatch", `the catalog's lock is damaged: ${raw.error.message}`);
      }
      if (raw.value === undefined) {
        return err("lock_mismatch", `the catalog has no ${root}/${LOCK_FILE} at ${options.commit}`);
      }
      const lock = parseLock(asText(raw.value) ?? "");
      if (!lock.ok) return err("lock_mismatch", `the catalog's lock is damaged: ${lock.message}`);
      return await body(tree, lock.value);
    } finally {
      await tree.close();
    }
  }

  /**
   * A resource the lock doesn't pin: absent when the catalog has nothing at its directory, a
   * lock mismatch when it does.
   */
  async function unpinned(
    tree: GitTree,
    kind: "bundle" | "skill",
    key: string,
    directory: string,
    signal: AbortSignal,
  ): Promise<Result<never>> {
    const there = await tree.has(directory, signal);
    if (!there.ok) return there;
    return there.value
      ? err("lock_mismatch", `the catalog carries ${kind} ${key}, but its lock doesn't pin it`)
      : err("resource_not_found", `the catalog has no ${kind} ${key}`);
  }

  async function readSkill(
    tree: GitTree,
    lock: CatalogLock,
    id: string,
    version: string,
    signal: AbortSignal,
    budget: ReadBudget,
  ): Promise<Result<FetchedSkill>> {
    const key = pinKey(id, version);
    const directory = `${root}/skills/${id}/${version}`;
    const locked = lock.skills[key];
    if (!locked) return unpinned(tree, "skill", key, directory, signal);
    const files = await tree.files(directory, signal, budget);
    if (!files.ok) return files;
    if (files.value.length === 0) {
      return err("lock_mismatch", `the catalog's lock pins skill ${key}, which it doesn't carry`);
    }
    return ok({ id, version, locked, files: files.value, provenance });
  }

  const totalBudget = (): ReadBudget => ({ files: MAX_TOTAL_FILES, bytes: MAX_TOTAL_BYTES });

  return {
    kind: "git",
    bundle(pin, signal) {
      return withTree(signal, async (tree, lock) => {
        const key = pinKey(pin.agent, pin.version);
        const directory = `${root}/bundles/${pin.agent}/${pin.version}`;
        const locked = lock.bundles[key];
        if (!locked) return unpinned(tree, "bundle", key, directory, signal);
        // The bundle and all its skills share one budget, checked as each blob loads.
        const budget = totalBudget();
        const files = await tree.files(directory, signal, budget);
        if (!files.ok) return files;
        if (files.value.length === 0) {
          return err(
            "lock_mismatch",
            `the catalog's lock pins bundle ${key}, which it doesn't carry`,
          );
        }
        const manifest = parseManifest(files.value);
        if (!manifest.ok) return err("resource_invalid", `bundle ${key}: ${manifest.message}`);
        const skills: FetchedSkill[] = [];
        for (const s of manifest.value.skills) {
          const one = await readSkill(tree, lock, s.id, s.version, signal, budget);
          if (!one.ok) return one;
          skills.push(one.value);
        }
        return ok({ locked, files: files.value, skills, provenance });
      });
    },
    skill(id, version, signal) {
      return withTree(signal, (tree, lock) =>
        readSkill(tree, lock, id, version, signal, totalBudget()),
      );
    },
    search(query, { namespaces, limit }, signal) {
      return withTree(signal, async (tree, lock) => {
        // The newest approved version of each skill in an allowed namespace.
        const latest = new Map<string, { version: string; locked: string }>();
        for (const [key, locked] of Object.entries(lock.skills)) {
          const at = key.lastIndexOf("@");
          const id = key.slice(0, at);
          const version = key.slice(at + 1);
          if (!namespaces.includes(namespaceOf(id))) continue;
          const seen = latest.get(id);
          if (!seen || compareVersions(version, seen.version) > 0)
            latest.set(id, { version, locked });
        }
        // Bounded work: so many skills read, so many bytes, so many words scored.
        if (latest.size > MAX_SEARCH_SCAN) {
          return err(
            "resource_invalid",
            `the catalog approves more than ${MAX_SEARCH_SCAN} skills in ${namespaces.join(", ")}; search fewer namespaces`,
          );
        }
        const budget: ReadBudget = { files: MAX_SEARCH_SCAN, bytes: MAX_SEARCH_BYTES };
        const words = tokens(query).slice(0, MAX_QUERY_WORDS);
        const found: SkillCandidate[] = [];
        for (const [id, { version, locked }] of latest) {
          const doc = await tree.file(`${root}/skills/${id}/${version}/SKILL.md`, signal, budget);
          if (!doc.ok) return doc;
          const description =
            (doc.value && frontMatter(asText(doc.value) ?? "")?.description) || "";
          const score = scoreOf(words, id, description);
          if (words.length > 0 && score === 0) continue;
          found.push({ id, version, locked, description, score });
        }
        found.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        return ok(found.slice(0, limit));
      });
    },
  };
}

export function tokens(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 1),
    ),
  ];
}

/** Two points for each query word in the skill's name, one for each in its description. */
export function scoreOf(words: readonly string[], id: string, description: string): number {
  const name = new Set(tokens(nameOf(id)));
  const desc = new Set(tokens(description));
  return words.reduce((n, w) => n + (name.has(w) ? 2 : 0) + (desc.has(w) ? 1 : 0), 0);
}
