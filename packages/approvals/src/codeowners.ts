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
  matcher: RegExp;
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

function escapeRegex(ch: string): string {
  return /[.*+?^${}()|[\]\\/]/.test(ch) ? `\\${ch}` : ch;
}

function segmentSource(segment: string): string | { error: string } {
  let out = "";
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i] as string;
    if (ch === "\\") {
      const next = segment[i + 1];
      if (next === undefined) return { error: "a pattern can't end with a backslash" };
      out += escapeRegex(next);
      i++;
    } else if (ch === "*") {
      out += "[^/]*";
      while (segment[i + 1] === "*") i++;
    } else if (ch === "?") out += "[^/]";
    else if (ch === "[" || ch === "]")
      return { error: "character ranges ([ ]) are not supported in CODEOWNERS" };
    else out += escapeRegex(ch);
  }
  return out;
}

/** Compiles one CODEOWNERS pattern to a regular expression over repository-relative paths. */
export function compilePattern(pattern: string): RegExp | { error: string } {
  if (pattern.startsWith("!")) return { error: "negation (!) is not supported in CODEOWNERS" };
  let p = pattern;
  const rooted = p.startsWith("/");
  if (rooted) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  if (p === "") return rooted ? /^.+$/ : { error: "empty pattern" };
  // A slash anywhere but the end anchors the pattern to the repository root.
  const anchored = rooted || p.includes("/");
  const segments = p.split("/");
  if (segments.some((s) => s === "")) return { error: "a pattern can't contain `//`" };
  let body = "";
  for (const [i, segment] of segments.entries()) {
    const last = i === segments.length - 1;
    if (segment === "**") {
      body += last ? ".*" : "(?:.*/)?";
      continue;
    }
    const source = segmentSource(segment);
    if (typeof source !== "string") return source;
    body += last ? source : `${source}/`;
  }
  const lastSegment = segments[segments.length - 1];
  let suffix: string;
  if (dirOnly) suffix = "/.+";
  else if (lastSegment === "**") suffix = "";
  // GitHub: `docs/*` matches `docs/a.md` but not `docs/sub/b.md`.
  else if (lastSegment === "*" && segments.length > 1) suffix = "";
  // Otherwise the pattern names a file, or a directory and everything under it.
  else suffix = "(?:/.*)?";
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}${suffix}$`);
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
    if (!(matcher instanceof RegExp)) {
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
