import { existsSync, lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { parseGlobs, parsePathsFile } from "@agentrail/gates";
import { nameHint } from "../hints.ts";
import type { Reporter } from "../report.ts";
import type { Kind } from "../seams.ts";
import { hasTemplate, isRec, matchPath, type Rec, suggest, walkStrings } from "../util.ts";
import { type DocEntry, entriesOf, type Workspace } from "../workspace.ts";
import type { Effective } from "./extends.ts";

type Target =
  | "gate"
  | "approval"
  | "profile"
  | "runner"
  | "router"
  | "stage"
  | "artifact"
  | "workflow"
  | "rubric"
  | "pool";

interface Site {
  kind: Kind;
  pattern: string[];
  target: Target;
  /** Defaults to "error". */
  severity?: "error" | "warning";
}

const p = (s: string) => s.split(".");

/**
 * Every place a name refers to something else. One table, so adding a reference is one line.
 * Values that contain a `{{ template }}` are skipped: they can only be resolved at run time.
 */
const SITES: Site[] = [
  { kind: "WorkflowTemplate", pattern: p("spec.stages.*.gates.*"), target: "gate" },
  { kind: "WorkflowTemplate", pattern: p("spec.stages.*.gates.add.*"), target: "gate" },
  { kind: "WorkflowTemplate", pattern: p("spec.stages.*.approval"), target: "approval" },
  { kind: "WorkflowTemplate", pattern: p("spec.stages.*.policy"), target: "approval" },
  { kind: "WorkflowTemplate", pattern: p("spec.stages.*.profile"), target: "profile" },
  { kind: "WorkflowTemplate", pattern: p("spec.stages.*.runner"), target: "runner" },
  { kind: "WorkflowTemplate", pattern: p("spec.stages.*.router"), target: "router" },
  { kind: "WorkflowTemplate", pattern: p("spec.stages.*.stage.router"), target: "router" },
  { kind: "WorkflowTemplate", pattern: p("spec.defaults.profile"), target: "profile" },
  { kind: "WorkflowTemplate", pattern: p("spec.defaults.runner"), target: "runner" },
  { kind: "WorkflowTemplate", pattern: p("spec.defaults.router"), target: "router" },
  { kind: "BenchmarkSuite", pattern: p("spec.workflow"), target: "workflow" },
  { kind: "BenchmarkSuite", pattern: p("spec.variants.*.router"), target: "router" },
  { kind: "BenchmarkSuite", pattern: p("spec.variants.*.profile"), target: "profile" },
  { kind: "BenchmarkSuite", pattern: p("spec.variants.*.runner"), target: "runner" },
  {
    kind: "WorkflowTemplate",
    pattern: p("spec.stages.*.on_gate_fail.feedback_to"),
    target: "stage",
  },
  // Outputs in the plan's own sketch aren't all declared under `artifacts`, so this only warns.
  {
    kind: "WorkflowTemplate",
    pattern: p("spec.approvals.*.binds_to"),
    target: "artifact",
    severity: "warning",
  },
  { kind: "WorkflowTemplate", pattern: p("spec.gates.*.rubric"), target: "rubric" },
  { kind: "Gate", pattern: p("spec.rubric"), target: "rubric" },
  { kind: "Runner", pattern: p("spec.pool"), target: "pool" },
  { kind: "Factory", pattern: p("spec.routing.*.pool"), target: "pool" },
  { kind: "Factory", pattern: p("spec.routing.*.default"), target: "pool" },
  { kind: "Factory", pattern: p("**.workflow"), target: "workflow" },
  { kind: "Factory", pattern: p("**.profile"), target: "profile" },
  { kind: "Factory", pattern: p("**.runner"), target: "runner" },
  { kind: "Factory", pattern: p("**.router"), target: "router" },
];

/** True when the value at `path` names another object (a gate, a profile, a runner and so on). */
export function isReferenceSite(kind: Kind, path: ReadonlyArray<string | number>): boolean {
  return SITES.some((site) => site.kind === kind && matchPath(site.pattern, path));
}

/**
 * Targets that can live in other files. A single file given on its own can't resolve them: a gate
 * or an approval policy a workflow doesn't define inline may be in .factory/gates/ or
 * .factory/approvals/, as `factory init` writes its gates.
 */
const CROSS_FILE: ReadonlySet<Target> = new Set([
  "gate",
  "approval",
  "profile",
  "runner",
  "router",
  "workflow",
  "rubric",
  "pool",
]);

/**
 * A `builtin.protected_paths` gate's `paths_file`, checked the way the gate reads it at run
 * time: the file must exist under `.factory/`, be a regular file (a symlink's target path
 * would be parsed as the glob list, protecting nothing), and hold only globs the gate can
 * read. Without this, `factory validate` and `factory doctor` report ok and every
 * `factory gate run` then errors on the hard-mandatory gate. The working tree is read here;
 * the gate reads the base revision, so this catches the mistake before it is committed.
 */
/**
 * A `paths_file` the gate would accept: a plain relative path that stays under `.factory/`,
 * judged the way `safeRelative` in @agentrail/verify judges change paths, plus absolute
 * containment once resolved.
 */
function safePathsFile(root: string, file: string): boolean {
  if (
    file === "" ||
    file.startsWith("/") ||
    file.includes("\\") ||
    file.includes("\0") ||
    isAbsolute(file) ||
    /^[A-Za-z]:/.test(file)
  )
    return false;
  if (!file.split("/").every((part) => part !== "" && part !== "." && part !== "..")) return false;
  const base = resolve(root);
  return resolve(base, file).startsWith(base + sep);
}

function checkProtectedPathsFiles(
  ws: Workspace,
  entry: DocEntry,
  kind: Kind,
  effective: Effective | undefined,
  r: Reporter,
): void {
  if (ws.single || !isRec(entry.data)) return;
  const specs: Array<{ spec: Rec; path: string[] }> = [];
  if (kind === "Gate" && isRec(entry.data.spec))
    specs.push({ spec: entry.data.spec, path: ["spec", "paths_file"] });
  if (kind === "WorkflowTemplate" && isRec(entry.data.spec) && isRec(entry.data.spec.gates)) {
    // A workflow overlay may only patch `paths_file` and inherit `kind` (and inline `paths`)
    // from its base, as the `factory init` overlay does, so resolve each gate this file
    // declares or patches through the effective spec and fall back to the raw gate. Gates the
    // overlay doesn't mention are checked on the base file that declares them. The diagnostic
    // pointer stays on this file's `paths_file`.
    const effectiveGates =
      effective !== undefined && isRec(effective.spec.gates) ? effective.spec.gates : undefined;
    for (const [name, gate] of Object.entries(entry.data.spec.gates)) {
      if (!isRec(gate)) continue;
      const merged = effectiveGates?.[name];
      specs.push({
        spec: isRec(merged) ? merged : gate,
        path: ["spec", "gates", name, "paths_file"],
      });
    }
  }

  for (const { spec, path } of specs) {
    if (spec.kind !== "builtin.protected_paths") continue;
    const file = spec.paths_file;
    if (typeof file !== "string" || hasTemplate(file)) continue;
    if (!safePathsFile(ws.root, file)) {
      r.add(
        entry,
        "error",
        "invalid-paths-file",
        `paths_file ${JSON.stringify(file)} must be a path relative to .factory/ and stay inside it; the protected_paths gate refuses it`,
        path,
      );
      continue;
    }
    const display = `${ws.rootDisplay}/${file}`;
    // A symlinked parent directory escapes `.factory/` just as a symlinked file does, and
    // `lstatSync` on the file itself wouldn't see it, so walk the intermediate segments.
    const segments = file.split("/");
    let symlinkedParent: string | undefined;
    for (let i = 1; i < segments.length; i++) {
      try {
        if (lstatSync(join(ws.root, ...segments.slice(0, i))).isSymbolicLink())
          symlinkedParent = segments.slice(0, i).join("/");
      } catch {
        break; // a missing parent is reported as a missing file below
      }
      if (symlinkedParent !== undefined) break;
    }
    if (symlinkedParent !== undefined) {
      r.add(
        entry,
        "error",
        "invalid-paths-file",
        `paths_file ${file} passes through the symlinked directory ${symlinkedParent}; protected_paths needs a regular file under ${ws.rootDisplay}/`,
        path,
      );
      continue;
    }
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(join(ws.root, file));
    } catch {
      r.add(
        entry,
        "error",
        "missing-paths-file",
        `paths_file ${file} not found under ${ws.rootDisplay}/; the protected_paths gate errors on every run without it`,
        path,
      );
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      r.add(
        entry,
        "error",
        "invalid-paths-file",
        `paths_file ${file} is ${stat.isSymbolicLink() ? "a symlink" : "not a regular file"}; protected_paths needs a regular file under ${ws.rootDisplay}/`,
        path,
      );
      continue;
    }
    let text: string;
    try {
      text = readFileSync(join(ws.root, file), "utf8");
    } catch {
      r.add(
        entry,
        "error",
        "missing-paths-file",
        `paths_file ${file} could not be read under ${ws.rootDisplay}/; the protected_paths gate errors on every run without it`,
        path,
      );
      continue;
    }
    const patterns = parsePathsFile(text);
    // The line each glob came from, mirroring parsePathsFile's trimming and skipping.
    const lines = text
      .split(/\r?\n/)
      .map((line, i) => ({ glob: line.trim(), line: i + 1 }))
      .filter(({ glob }) => glob !== "" && !glob.startsWith("#"));
    for (const bad of parseGlobs(patterns).invalid) {
      // Consume the matched line, so a repeated invalid glob reports each occurrence's line.
      const index = lines.findIndex(({ glob }) => glob === bad.pattern);
      const at = index === -1 ? undefined : lines.splice(index, 1)[0];
      r.add(
        entry,
        "error",
        "invalid-paths-glob",
        `${display}${at === undefined ? "" : `:${at.line}`}: protected-path glob ${JSON.stringify(bad.pattern)} could not be read (${bad.error}); the protected_paths gate refuses it`,
        path,
      );
    }
    const inline = Array.isArray(spec.paths) ? spec.paths.length : 0;
    if (patterns.length === 0 && inline === 0)
      r.add(
        entry,
        "error",
        "empty-paths-file",
        `paths_file ${file} holds no globs and the gate sets no inline paths; the protected_paths gate errors with "No protected paths are configured"`,
        path,
      );
  }
}

export function checkReferences(
  ws: Workspace,
  entry: DocEntry,
  kind: Kind,
  effective: Effective | undefined,
  r: Reporter,
): void {
  checkProtectedPathsFiles(ws, entry, kind, effective, r);
  const names = new Map<Target, Set<string>>();
  const repoNames = (k: Kind) => new Set(entriesOf(ws, k).flatMap((e) => (e.name ? [e.name] : [])));
  names.set("profile", repoNames("TaskProfile"));
  names.set("runner", repoNames("Runner"));
  names.set("router", repoNames("ModelRouter"));
  names.set("workflow", repoNames("WorkflowTemplate"));
  const factory = entriesOf(ws, "Factory")[0]?.data;
  const inlinePools =
    isRec(factory) && isRec(factory.spec) && isRec(factory.spec.pools)
      ? Object.keys(factory.spec.pools)
      : [];
  names.set("pool", new Set([...repoNames("Pool"), ...inlinePools]));
  // Names that can come from a base template are only known when the whole chain resolved.
  const known = effective?.complete ?? true;
  if (kind === "WorkflowTemplate") {
    const spec = effective?.spec ?? {};
    const keys = (v: unknown) => (isRec(v) ? Object.keys(v) : []);
    names.set("gate", new Set([...repoNames("Gate"), ...keys(spec.gates)]));
    names.set("approval", new Set([...repoNames("ApprovalPolicy"), ...keys(spec.approvals)]));
    names.set("artifact", new Set(keys(spec.artifacts)));
    names.set(
      "stage",
      new Set(
        Array.isArray(spec.stages)
          ? spec.stages.flatMap((s) => (isRec(s) && typeof s.id === "string" ? [s.id] : []))
          : [],
      ),
    );
  }
  const needsBase: Target[] = ["gate", "approval", "artifact", "stage"];

  walkStrings(entry.data, (path, value) => {
    for (const site of SITES) {
      if (site.kind !== kind || !matchPath(site.pattern, path)) continue;
      if (hasTemplate(value)) return;
      if (!known && needsBase.includes(site.target)) return;
      if (ws.single && CROSS_FILE.has(site.target)) return;
      const severity = site.severity ?? "error";
      if (site.target === "rubric") {
        if (!existsSync(join(ws.root, value))) {
          r.add(
            entry,
            severity,
            "missing-rubric",
            `rubric file ${value} not found under ${ws.rootDisplay}/`,
            path,
          );
        }
        return;
      }
      const existing = names.get(site.target) ?? new Set<string>();
      if (site.target === "workflow") {
        const bare = value.split("@")[0] as string;
        if (!existing.has(bare)) {
          r.add(
            entry,
            severity,
            "unknown-workflow",
            `no workflow named ${JSON.stringify(value)} in .factory/workflows`,
            path,
            "value",
            { hint: referenceHint("workflow", bare, existing) },
          );
        }
        return;
      }
      if (!existing.has(value)) {
        r.add(
          entry,
          severity,
          `unknown-${site.target}`,
          unknownMessage(site.target, value),
          path,
          "value",
          { hint: referenceHint(site.target, value, existing) },
        );
      }
      return;
    }
  });
}

const TARGET_WORDS: Record<Target, string> = {
  gate: "gate",
  approval: "approval policy",
  profile: "task profile",
  runner: "runner",
  router: "model router",
  stage: "stage",
  artifact: "artifact",
  workflow: "workflow",
  rubric: "rubric",
  pool: "pool",
};

/** What to change: the name that was probably meant, or the names that exist. */
function referenceHint(target: Target, value: string, known: ReadonlySet<string>): string {
  const close = suggest(value, [...known], value.length < 6 ? 1 : 2);
  if (close !== undefined)
    return `Change it to ${JSON.stringify(close)}, the closest name that exists.`;
  return nameHint(TARGET_WORDS[target], value, known);
}

function unknownMessage(target: Target, value: string): string {
  const q = JSON.stringify(value);
  switch (target) {
    case "gate":
      return `unknown gate ${q}: not defined in this workflow's \`gates\` or in .factory/gates/`;
    case "approval":
      return `unknown approval policy ${q}: not defined in this workflow's \`approvals\` or in .factory/approvals/`;
    case "profile":
      return `unknown task profile ${q}: no file in .factory/profiles/ has that metadata.name`;
    case "runner":
      return `unknown runner ${q}: no file in .factory/runners/ has that metadata.name`;
    case "router":
      return `unknown model router ${q}: no file in .factory/routers/ has that metadata.name`;
    case "pool":
      return `unknown pool ${q}: not in factory.yaml's \`pools\` or in .factory/pools/`;
    case "stage":
      return `unknown stage ${q}: no stage in this workflow has that id`;
    case "artifact":
      return `${q} isn't declared under \`spec.artifacts\``;
    default:
      return `unknown ${target} ${q}`;
  }
}
