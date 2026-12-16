import { execFileSync } from "node:child_process";

type Scope = "docs" | "web" | "mobile" | "deploy" | "full";

// Other Markdown files include executable quickstart examples, decision records
// and test matrices. Only known prose may accompany a narrowly scoped change.
const prose = new Set([
  "README.md",
  "CONTRIBUTING.md",
  "docs/README.md",
  "docs/ci.md",
  "docs/approvals.md",
  "docs/config-studio.md",
  "docs/team-context.md",
  "docs/release.md",
  "docs/verify-only.md",
  "deploy/agentrail-get/README.md",
]);

const webInputs = new Set([
  "apps/web/affectui.json",
  "apps/web/affectui.lock.json",
  "apps/web/scripts/affectui-check.ts",
]);

export function scopeForPaths(paths: string[]): Scope {
  if (!paths.length) return "full";
  let scope: Scope = "docs";
  for (const path of paths) {
    if (prose.has(path)) continue;
    let next: Scope;
    if (webInputs.has(path) || /^apps\/web\/(src|test|public)\//.test(path)) next = "web";
    else if (/^apps\/mobile\/(app|src|test)\//.test(path)) next = "mobile";
    else if (path === "deploy/agentrail-get/vercel.json") next = "deploy";
    else return "full";
    if (scope !== "docs" && scope !== next) return "full";
    scope = next;
  }
  return scope;
}

// The PR checkout is GitHub's merge commit with both parents at depth two.
// Compare its actual tree with the base, including BOTH paths of renames.
export function detectScope(event: string, base: string, head: string, cwd = process.cwd()): Scope {
  if (event !== "pull_request" || !base || !head) return "full";
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    if (git("rev-parse", "HEAD^1", "HEAD^2").trim() !== [base, head].join("\n")) return "full";
    const diff = git("diff", "--no-renames", "--name-only", "-z", base, "HEAD");
    // The root README is a required archive input, even on a prose-only PR.
    if (!git("ls-tree", "HEAD", "--", "README.md").startsWith("100644 blob ")) return "full";
    return scopeForPaths(diff.split("\0").filter(Boolean));
  } catch {
    console.warn("Cannot establish the complete PR diff. Running full CI.");
    return "full";
  }
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME, BASE_SHA, HEAD_SHA } = process.env;
  console.log(`scope=${detectScope(GITHUB_EVENT_NAME ?? "", BASE_SHA ?? "", HEAD_SHA ?? "")}`);
}
