import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { codeOwnerPrincipals, compilePattern, ownersOf, parseCodeOwners } from "../src/index.ts";

function owns(pattern: string, path: string): boolean {
  const matcher = compilePattern(pattern);
  if ("error" in matcher) throw Error(matcher.error);
  return matcher.test(path);
}

describe("CODEOWNERS patterns", () => {
  it("matches an unanchored name at any depth, as a file or a directory", () => {
    expect(owns("*.js", "index.js")).toBe(true);
    expect(owns("*.js", "src/deep/app.js")).toBe(true);
    expect(owns("*.js", "src/app.ts")).toBe(false);
    expect(owns("apps/", "apps/web/x.ts")).toBe(true);
    expect(owns("apps/", "pkg/apps/web/x.ts")).toBe(true);
    expect(owns("apps/", "apps")).toBe(false);
    expect(owns("logs", "a/logs/today.txt")).toBe(true);
    expect(owns("*", "any/thing/at/all.md")).toBe(true);
  });

  it("anchors a pattern with a leading or inner slash to the root", () => {
    expect(owns("/docs/", "docs/a.md")).toBe(true);
    expect(owns("/docs/", "pkg/docs/a.md")).toBe(false);
    expect(owns("build/logs/", "build/logs/x/y.log")).toBe(true);
    expect(owns("build/logs/", "src/build/logs/y.log")).toBe(false);
    expect(owns("/scripts", "scripts/ci/run.sh")).toBe(true);
  });

  it("matches only direct children for `dir/*`, as GitHub documents", () => {
    expect(owns("docs/*", "docs/getting-started.md")).toBe(true);
    expect(owns("docs/*", "docs/build-app/troubleshooting.md")).toBe(false);
  });

  it("supports ** for any depth", () => {
    expect(owns("**/logs", "logs/a")).toBe(true);
    expect(owns("**/logs", "x/y/logs/a")).toBe(true);
    expect(owns("docs/**", "docs/a/b/c.md")).toBe(true);
    expect(owns("docs/**/*.md", "docs/a.md")).toBe(true);
    expect(owns("docs/**/*.md", "docs/x/y/a.md")).toBe(true);
    expect(owns("docs/**/*.md", "src/docs/a.md")).toBe(false);
  });

  it("escapes regular-expression characters and supports ? and \\#", () => {
    expect(owns("a+b.txt", "a+b.txt")).toBe(true);
    expect(owns("a+b.txt", "aab.txt")).toBe(false);
    expect(owns("file?.md", "file1.md")).toBe(true);
    expect(owns("file?.md", "file/.md")).toBe(false);
    const file = parseCodeOwners("\\#notes.md @alice");
    expect(ownersOf(file, "#notes.md")).toEqual([{ kind: "user", login: "alice" }]);
  });

  it("rejects negation, character ranges and empty segments", () => {
    expect(compilePattern("!secret")).toEqual({ error: expect.stringContaining("negation") });
    expect(compilePattern("file[0-9].md")).toEqual({ error: expect.stringContaining("ranges") });
    expect(compilePattern("a//b")).toEqual({ error: expect.stringContaining("//") });
  });
});

describe("CODEOWNERS files", () => {
  const text = [
    "# Default owners",
    "*       @global-owner1 @org/core",
    "",
    "*.js    @js-owner # inline comment",
    "/docs/  docs@example.com @docs-lead",
    "/docs/generated/",
    "!*.lock @nobody",
    "src/    @bad_owner! @alice",
    "src/[ab].ts @alice",
    "/apps/  @Org/Web",
  ].join("\n");
  const file = parseCodeOwners(text);

  it("lets the last matching pattern win", () => {
    expect(ownersOf(file, "README.md")).toEqual([
      { kind: "user", login: "global-owner1" },
      { kind: "team", slug: "org/core" },
    ]);
    expect(ownersOf(file, "lib/app.js")).toEqual([{ kind: "user", login: "js-owner" }]);
    expect(ownersOf(file, "docs/intro.md")).toEqual([{ kind: "user", login: "docs-lead" }]);
  });

  it("leaves a file matched by a pattern with no owners unowned", () => {
    expect(ownersOf(file, "docs/generated/api.md")).toEqual([]);
  });

  it("skips comments and invalid lines, reports them, and ignores email owners", () => {
    expect(file.rules.map((r) => r.line)).toEqual([2, 4, 5, 6, 10]);
    expect(file.issues.map((i) => [i.line, i.kind])).toEqual([
      [5, "ignored_owner"],
      [7, "invalid_pattern"],
      [8, "invalid_owner"],
      [9, "invalid_pattern"],
    ]);
    // The invalid `src/` line is skipped as a whole: the global owners still apply.
    expect(ownersOf(file, "src/main.ts")[0]).toEqual({ kind: "user", login: "global-owner1" });
  });

  it("resolves users and teams to principals, and reports unknown teams", () => {
    const result = codeOwnerPrincipals(file, ["README.md", "apps/web/x.ts", "a.js"], {
      "org/core": [
        { kind: "user", id: "dana" },
        { kind: "bot", id: "ci" },
      ],
    });
    expect(result.principals).toEqual([
      { kind: "user", id: "global-owner1" },
      { kind: "user", id: "dana" },
      { kind: "user", id: "js-owner" },
    ]);
    expect(result.notes).toEqual(["CODEOWNERS team @Org/Web has no known members"]);
  });

  it("matches team keys case-insensitively and handles CRLF and leading slashes in paths", () => {
    const crlf = parseCodeOwners("/apps/ @Org/Web\r\n");
    const result = codeOwnerPrincipals(crlf, ["/apps/a.ts"], {
      "org/web": [{ kind: "user", id: "eve" }],
    });
    expect(result.principals).toEqual([{ kind: "user", id: "eve" }]);
  });
});

// The regular-expression compiler this package used before the bounded matcher (#130). It is
// kept here only as an oracle: the new matcher must agree with it on every pattern and path.
function regexOracle(pattern: string): RegExp {
  const escapeChar = (ch: string) => (/[.*+?^${}()|[\]\\/]/.test(ch) ? `\\${ch}` : ch);
  const segment = (text: string) => {
    let out = "";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i] as string;
      if (ch === "\\") out += escapeChar(text[++i] as string);
      else if (ch === "*") {
        out += "[^/]*";
        while (text[i + 1] === "*") i++;
      } else if (ch === "?") out += "[^/]";
      else out += escapeChar(ch);
    }
    return out;
  };
  let p = pattern;
  const rooted = p.startsWith("/");
  if (rooted) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  if (p === "") return /^.+$/;
  const anchored = rooted || p.includes("/");
  const segments = p.split("/");
  let body = "";
  for (const [i, s] of segments.entries()) {
    const last = i === segments.length - 1;
    if (s === "**") body += last ? ".*" : "(?:.*/)?";
    else body += last ? segment(s) : `${segment(s)}/`;
  }
  const lastSegment = segments[segments.length - 1];
  let suffix = "(?:/.*)?";
  if (dirOnly) suffix = "/.+";
  else if (lastSegment === "**") suffix = "";
  else if (lastSegment === "*" && segments.length > 1) suffix = "";
  return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${body}${suffix}$`);
}

describe("CODEOWNERS matcher", () => {
  const name = fc.constantFrom("a", "b", "ab", "a.md", "x+y", "#n", "src", "docs");
  const patternSegment = fc.constantFrom(
    "a",
    "b",
    "*",
    "**",
    "?",
    "a*",
    "*.md",
    "a?",
    "x+y",
    "\\#n",
  );
  const pattern = fc
    .tuple(fc.boolean(), fc.array(patternSegment, { minLength: 1, maxLength: 4 }), fc.boolean())
    .map(([rooted, segments, dir]) => `${rooted ? "/" : ""}${segments.join("/")}${dir ? "/" : ""}`);
  const path = fc.array(name, { minLength: 1, maxLength: 6 }).map((s) => s.join("/"));

  it("agrees with the previous regular-expression semantics", () => {
    fc.assert(
      fc.property(pattern, path, (p, file) => {
        const matcher = compilePattern(p);
        if ("error" in matcher) return;
        expect(matcher.test(file)).toBe(regexOracle(p).test(file));
      }),
      { numRuns: 5_000 },
    );
  });

  it("returns a boolean for very deep paths instead of overflowing the stack", () => {
    const deep = Array.from({ length: 50_000 }, () => "a").join("/");
    expect(owns("z", deep)).toBe(false);
    expect(owns("*.js", deep)).toBe(false);
    expect(owns("docs/", deep)).toBe(false);
    expect(owns("a", deep)).toBe(true);
    expect(owns("**/a/**", deep)).toBe(true);
  });

  it("matches pathological patterns and paths in bounded time", () => {
    // Many `**` steps and star-heavy segments over a deep path that never matches the tail.
    const pattern = `${Array.from({ length: 40 }, () => "**/a*a*a*a*").join("/")}/c`;
    const path = Array.from({ length: 400 }, () => "aaaaaaaaaaaaaaaaaaab").join("/");
    const matcher = compilePattern(pattern);
    if ("error" in matcher) throw Error(matcher.error);
    const started = performance.now();
    expect(matcher.test(path)).toBe(false);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
