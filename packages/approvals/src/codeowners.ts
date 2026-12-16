import type { Principal } from "@agentrail/contracts";
import { teamMembers, uniquePrincipals } from "./principal.ts";

/**
 * A CODEOWNERS parser and matcher following GitHub's rules
 * (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners):
 *
 * - Each line is a pattern followed by owners. The last matching pattern wins; a matching
 *   pattern with no owners leaves the file without owners.
 * - Patterns follow gitignore, except that `!` negation and `[ ]` ranges are not supported, and
 *   `dir/*` matches only the files directly inside `dir`.
 * - Owners are `@user`, `@org/team` or an email address. Emails can't be mapped to a factory
 *   principal here, so they are ignored and reported.
 * - A line with invalid syntax is skipped as a whole and reported, as GitHub does.
 */

export type CodeOwner = { kind: "user"; login: string } | { kind: "team"; slug: string };

export type CodeOwnersRule = {
  /** One-based line number in the file. */
  line: number;
  pattern: string;
  owners: CodeOwner[];
  matcher: PathMatcher;
};

export type CodeOwnersIssue = {
  line: number;
  kind: "invalid_pattern" | "invalid_owner" | "ignored_owner";
  message: string;
};

export type CodeOwners = { rules: CodeOwnersRule[]; issues: CodeOwnersIssue[] };

const USER = /^@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)$/;
const TEAM = /^@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9_.-]+)$/;
const EMAIL = /^[^@\s]+@[^@\s][^.@\s]*\.[^@\s]+$/;

/** Splits a line into whitespace-separated fields; `\ ` keeps a space inside a pattern. */
function fields(line: string): string[] {
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (ch === "\\" && i + 1 < line.length) {
      current += ch + (line[i + 1] as string);
      i++;
    } else if (ch === " " || ch === "\t") {
      if (current) out.push(current);
      current = "";
    } else if (ch === "#" && current === "") {
      // A `#` that starts a field starts a comment.
      break;
    } else current += ch;
  }
  if (current) out.push(current);
  return out;
}

/**
 * A compiled CODEOWNERS pattern. Patterns and paths both come from the pull request, so the
 * matcher never builds a regular expression: it compares segment by segment in time bounded
 * by pattern length × path length, and no pattern can make it backtrack exponentially.
 */
export type PathMatcher = {
  /** True when the pattern owns the repository-relative `path`. */
  test(path: string): boolean;
};

type Token = { kind: "literal"; char: string } | { kind: "one" } | { kind: "star" };

/**
 * One step of a compiled pattern: a segment that must match exactly one path segment, or a
 * run of whole path segments (`min` is 0 for "any number" and 1 for "at least one").
 */
type Step = { kind: "segment"; tokens: Token[] } | { kind: "any"; min: 0 | 1 };

function segmentTokens(segment: string): Token[] | { error: string } {
  const tokens: Token[] = [];
  const chars = Array.from(segment);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] as string;
    if (ch === "\\") {
      const next = chars[i + 1];
      if (next === undefined) return { error: "a pattern can't end with a backslash" };
      tokens.push({ kind: "literal", char: next });
      i++;
    } else if (ch === "*") {
      // Inside a segment `**` is the same as `*`.
      if (tokens.at(-1)?.kind !== "star") tokens.push({ kind: "star" });
    } else if (ch === "?") tokens.push({ kind: "one" });
    else if (ch === "[" || ch === "]")
      return { error: "character ranges ([ ]) are not supported in CODEOWNERS" };
    else tokens.push({ kind: "literal", char: ch });
  }
  return tokens;
}

/** Wildcard match inside one segment. Backtracks only to the latest star, so it stays cheap. */
function matchSegment(tokens: readonly Token[], text: string): boolean {
  const chars = Array.from(text);
  let t = 0;
  let c = 0;
  let starToken = -1;
  let starChar = -1;
  while (c < chars.length) {
    const token = tokens[t];
    if (token && token.kind !== "star" && (token.kind === "one" || token.char === chars[c])) {
      t++;
      c++;
    } else if (token?.kind === "star") {
      starToken = t++;
      starChar = c;
    } else if (starToken !== -1) {
      t = starToken + 1;
      c = ++starChar;
    } else {
      return false;
    }
  }
  while (tokens[t]?.kind === "star") t++;
  return t === tokens.length;
}

/**
 * Matches a compiled pattern against path segments. `next[p]` says whether steps `p..` match the
 * segments after `s`; `cur[p]` the same from `s`. Filled bottom-up from the end of the path, so
 * it uses two rows of memory and no recursion: a path with tens of thousands of segments can't
 * overflow the stack.
 */
function matchSteps(steps: readonly Step[], path: readonly string[]): boolean {
  const n = steps.length;
  let next = new Uint8Array(n + 1);
  let cur = new Uint8Array(n + 1);
  for (let s = path.length; s >= 0; s--) {
    const more = s < path.length;
    cur[n] = more ? 0 : 1;
    for (let p = n - 1; p >= 0; p--) {
      const step = steps[p] as Step;
      let ok: boolean;
      if (step.kind === "segment")
        ok = more && next[p + 1] === 1 && matchSegment(step.tokens, path[s] as string);
      else if (step.min === 0) ok = cur[p + 1] === 1 || (more && next[p] === 1);
      else ok = more && (next[p + 1] === 1 || next[p] === 1);
      cur[p] = ok ? 1 : 0;
    }
    [next, cur] = [cur, next];
  }
  return next[0] === 1;
}

function matcherOf(steps: readonly Step[]): PathMatcher {
  return { test: (path) => matchSteps(steps, path.split("/")) };
}

/** Compiles one CODEOWNERS pattern to a matcher over repository-relative paths. */
export function compilePattern(pattern: string): PathMatcher | { error: string } {
  if (pattern.startsWith("!")) return { error: "negation (!) is not supported in CODEOWNERS" };
  let p = pattern;
  const rooted = p.startsWith("/");
  if (rooted) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  if (p === "") return rooted ? { test: (path) => path !== "" } : { error: "empty pattern" };
  // A slash anywhere but the end anchors the pattern to the repository root.
  const anchored = rooted || p.includes("/");
  const segments = p.split("/");
  if (segments.some((s) => s === "")) return { error: "a pattern can't contain `//`" };
  const steps: Step[] = anchored ? [] : [{ kind: "any", min: 0 }];
  for (const [i, segment] of segments.entries()) {
    const last = i === segments.length - 1;
    if (segment === "**") {
      // A middle `**` matches zero or more directories; a trailing one, everything below.
      steps.push({ kind: "any", min: last ? 1 : 0 });
      continue;
    }
    const tokens = segmentTokens(segment);
    if (!Array.isArray(tokens)) return tokens;
    steps.push({ kind: "segment", tokens });
  }
  const lastSegment = segments[segments.length - 1];
  if (dirOnly) steps.push({ kind: "any", min: 1 });
  else if (lastSegment === "**") {
    // Nothing more: the trailing `**` already covers everything below.
  }
  // GitHub: `docs/*` matches `docs/a.md` but not `docs/sub/b.md`.
  else if (lastSegment === "*" && segments.length > 1) {
    // The pattern ends at the direct child.
  }
  // Otherwise the pattern names a file, or a directory and everything under it.
  else steps.push({ kind: "any", min: 0 });
  return matcherOf(steps);
}

export function parseCodeOwners(text: string): CodeOwners {
  const rules: CodeOwnersRule[] = [];
  const issues: CodeOwnersIssue[] = [];
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    const parts = fields(raw.trim());
    const [pattern, ...ownerFields] = parts;
    if (pattern === undefined) continue;
    const matcher = compilePattern(pattern);
    if ("error" in matcher) {
      issues.push({ line, kind: "invalid_pattern", message: `${pattern}: ${matcher.error}` });
      continue;
    }
    const owners: CodeOwner[] = [];
    const lineIssues: CodeOwnersIssue[] = [];
    let invalid = false;
    for (const field of ownerFields) {
      const team = TEAM.exec(field);
      const user = USER.exec(field);
      if (team) owners.push({ kind: "team", slug: team[1] as string });
      else if (user) owners.push({ kind: "user", login: user[1] as string });
      else if (EMAIL.test(field))
        lineIssues.push({
          line,
          kind: "ignored_owner",
          message: `${field}: email owners can't be mapped to a factory principal and are ignored`,
        });
      else {
        invalid = true;
        issues.push({ line, kind: "invalid_owner", message: `${field}: not a valid owner` });
      }
    }
    if (invalid) continue;
    issues.push(...lineIssues);
    rules.push({ line, pattern, owners, matcher });
  }
  return { rules, issues };
}

/** The rule that decides `path`'s owners (the last matching one), or undefined. */
export function matchingRule(file: CodeOwners, path: string): CodeOwnersRule | undefined {
  const normalized = path.replace(/^\/+/, "");
  for (let i = file.rules.length - 1; i >= 0; i--) {
    const rule = file.rules[i] as CodeOwnersRule;
    if (rule.matcher.test(normalized)) return rule;
  }
  return undefined;
}

export function ownersOf(file: CodeOwners, path: string): CodeOwner[] {
  return matchingRule(file, path)?.owners ?? [];
}

/**
 * The factory principals who own any of `paths`. `@user` becomes `user:<login>`; `@org/team`
 * is expanded through `teams` (keyed by `org/team`). Unknown teams resolve to nobody and are
 * reported in `notes`.
 */
export function codeOwnerPrincipals(
  file: CodeOwners,
  paths: readonly string[],
  teams: Record<string, Principal[]> | undefined,
  resolveTeam = (slug: string) => teamMembers(teams, slug),
): { principals: Principal[]; notes: string[] } {
  const principals: Principal[] = [];
  const notes: string[] = [];
  const unknownTeams = new Set<string>();
  for (const path of paths)
    for (const owner of ownersOf(file, path)) {
      if (owner.kind === "user") {
        principals.push({ kind: "user", id: owner.login });
        continue;
      }
      const members = resolveTeam(owner.slug);
      if (members) principals.push(...members.filter((m) => m.kind === "user"));
      else unknownTeams.add(owner.slug);
    }
  for (const slug of unknownTeams) notes.push(`CODEOWNERS team @${slug} has no known members`);
  return { principals: uniquePrincipals(principals), notes };
}
