/**
 * `factory init`: writes `.factory/` for a repository from what is detected in it (detect.ts,
 * init-templates.ts), with the JSON Schemas and the editor mapping (editor.ts), and validates
 * the result.
 *
 * It never changes a file that exists unless `--force` is given: an existing file is reported
 * as skipped, and the rest are still written, so running it again after deleting one file
 * restores just that file. It reads files and runs nothing but `git config` (for the origin
 * remote); no network.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { defaultSeams } from "./defaults.ts";
import { detectStack, type Stack } from "./detect.ts";
import { vscodeSettings, withModeline } from "./editor.ts";
import { formatHuman, problemJson } from "./format.ts";
import type { InitArgs } from "./init-args.ts";
import { initFiles, runnerImage } from "./init-templates.ts";
import {
  type CommandRuntime,
  editorOutcome,
  type FileOutcome,
  outcomeLine,
  writeSchemas,
} from "./schemas-cmd.ts";
import type { Seams } from "./seams.ts";
import { type ValidationReport, validateAndCompile, validateFactory } from "./validate.ts";

export interface InitRuntime extends CommandRuntime {
  seams?: Seams;
  /** The origin remote's URL for a directory (default: asks git). Injected in tests. */
  remoteUrl?: (dir: string) => string | undefined;
}

/** A name the schemas accept (`Name` in common.schema.json), from a directory name. */
export function factoryName(dir: string): string {
  const name = basename(resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 63)
    .replace(/([a-z0-9])[^a-z0-9]+$/, "$1");
  return name === "" ? "factory" : name;
}

export function gitRemote(dir: string): string | undefined {
  try {
    return execFileSync("git", ["-C", dir, "config", "--get", "remote.origin.url"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    }).trim();
  } catch {
    return undefined;
  }
}

/** "owner/name" when the URL is a github.com remote. */
export function githubSlug(url: string | undefined): string | undefined {
  const m =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      (url ?? "").trim(),
    );
  return m ? `${m[1]}/${m[2]}` : undefined;
}

export interface InitResult {
  ok: boolean;
  root: string;
  mode: "verify-only" | "full";
  dryRun: boolean;
  stack: Stack;
  files: FileOutcome[];
  /** Null on a dry run, when nothing was written to validate. */
  validation: ValidationReport | null;
  next: string[];
}

/**
 * What the runner image must hold, and the worked example to start from. With agents, the one
 * runner `init` writes is also where the agents run, so it needs git and the `claude` CLI too.
 */
function runnerNeeds(verifyOnly: boolean): { contents: string; example: string } {
  return verifyOnly
    ? {
        contents: "the toolchain, the installed dependencies and Python 3.12+",
        example: "action/runner/Dockerfile in the software-factory repository is a worked example",
      }
    : {
        contents:
          "the toolchain, the installed dependencies, Python 3.12+, git and the `claude` CLI, since the agents run in it too",
        example:
          "action/runner/Dockerfile.agent in the software-factory repository is a worked example for agents, action/runner/Dockerfile for the gates alone",
      };
}

function nextSteps(
  stack: Stack,
  image: { image: string; placeholder: boolean },
  verifyOnly: boolean,
) {
  const steps: string[] = [];
  const { contents, example } = runnerNeeds(verifyOnly);
  if (stack.devcontainer)
    steps.push(
      `Build an image from ${stack.devcontainer} (${contents}) and set it as \`environment.image\` in .factory/runners/default.yaml: the verifier can't build a devcontainer yet.`,
    );
  else if (image.placeholder)
    steps.push(
      `Build the runner image ${image.image} (${contents}; ${example}), or set \`environment.image\` in .factory/runners/default.yaml to one you have.`,
    );
  else
    steps.push(
      `The runner uses ${image.image}, which has no project dependencies${verifyOnly ? "" : ", git or `claude` CLI"}. Build an image with ${contents} (${example}), and set \`environment.image\` in .factory/runners/default.yaml.`,
    );
  if (!stack.commands.test)
    steps.push(
      "No test command was found. Add `verify_commands.test` to .factory/runners/default.yaml and a `tests` gate in .factory/gates/ (kind: command), then list it in the workflow.",
    );
  steps.push(
    "Run `factory baseline`: it runs the command gates once on this commit in the verifier's sandbox, so you see whether the runner image can run them and whether they already fail.",
  );
  steps.push("Review .factory/, then commit it. `factory plan` shows what a later change changes.");
  if (verifyOnly) {
    steps.push(
      "Run the gates on pull requests: `factory github-app create`, then `factory up --verify`; or copy action/examples/factory-gates.yml into .github/workflows/.",
    );
    steps.push("Label a pull request `factory:verify` (agent bot authors match without a label).");
    return steps;
  }
  steps.push(
    '`factory simulate --title "Fix the typo in the README"` walks dev.issue-to-pr without running anything; add `--scenario` to try a gate failure or a plan approval.',
  );
  // The default preset (1a) only reads pull requests; agents push branches and open them.
  steps.push(
    "Create the factory's GitHub App and install it on this repository: `factory github-app create --preset 1b`.",
  );
  // Plain `factory up` serves the web app without running agent work.
  steps.push(
    "Start the factory with agents: `factory up --agents`, with ANTHROPIC_API_KEY in its environment and Docker running. It prints the web app's address.",
  );
  steps.push(
    "Label an issue `factory`. Approve the plan (medium and high risk) and the change in the web app; the factory opens the pull request and merges it.",
  );
  return steps;
}

/**
 * `factory init`. The result is validated with `validateFactory`; `initAsync` (what the binary
 * runs) also compiles the agent workflow, as `factory validate` does.
 */
export function runInit(args: InitArgs, rt: InitRuntime): InitResult | string {
  const root = resolve(rt.cwd, args.dir ?? ".");
  if (!existsSync(root) || !statSync(root).isDirectory())
    return `not a directory: ${args.dir ?? "."}`;
  const stack = detectStack(root);
  const name = factoryName(root);
  const repo = githubSlug((rt.remoteUrl ?? gitRemote)(root));
  const input = {
    name,
    stack,
    repo,
    verifyOnly: args.verifyOnly,
    ...(args.agentrailJob && { agentrailJob: args.agentrailJob }),
  };
  const factoryDir = join(root, ".factory");
  const write = !args.dryRun;

  const files: FileOutcome[] = [];
  for (const file of initFiles(input)) {
    const abs = join(factoryDir, file.path);
    const path = `.factory/${file.path}`;
    const content = withModeline(file.content, file.path);
    const current = existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
    if (current === content) files.push({ path, action: "unchanged" });
    else if (current !== undefined && !args.force)
      files.push({ path, action: "skipped", why: "exists; --force overwrites it" });
    else {
      if (write) {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content);
      }
      files.push({ path, action: current === undefined ? "created" : "updated" });
    }
  }
  files.push(
    ...writeSchemas(factoryDir, ".factory", { overwrite: args.force, write }).map((f) =>
      // On a dry run the schemas report what is missing; say it the way the other files do.
      f.action === "missing"
        ? { ...f, action: "created" as const }
        : f.action === "stale"
          ? args.force
            ? { ...f, action: "updated" as const }
            : { ...f, action: "skipped" as const, why: "exists and differs; --force overwrites it" }
          : f,
    ),
  );
  if (args.editor)
    files.push(editorOutcome(vscodeSettings(root, factoryDir, { merge: args.force, write })));

  const validation =
    write && existsSync(factoryDir)
      ? validateFactory({ dir: factoryDir, cwd: root, seams: rt.seams ?? defaultSeams() })
      : null;
  const next = nextSteps(stack, runnerImage(input), args.verifyOnly);
  if (args.agentrailJob) {
    const existing = files.some(
      (f) => f.path.startsWith(".factory/workflows/") && f.action === "skipped",
    );
    if (existing)
      next.unshift(
        "Existing workflows were preserved. Add agentrail to the gate lists where you want the simulation to run.",
      );
    next.push(
      "Review .factory/gates/agentrail.yaml and set AGENTRAIL_API_KEY on the coordinator. Each simulation checks the deployed product and uses Agentrail quota. Open the run’s Gates tab to inspect the verdict.",
    );
  }
  return {
    ok: validation?.ok ?? true,
    root,
    mode: args.verifyOnly ? "verify-only" : "full",
    dryRun: args.dryRun,
    stack,
    files,
    validation,
    next,
  };
}

function formatInit(result: InitResult): string {
  const { stack } = result;
  const lines: string[] = [];
  lines.push(
    `factory init: ${result.root} (${result.mode}${result.dryRun ? ", dry run: nothing is written" : ""})`,
  );
  lines.push(
    `detected: ${stack.kind}${stack.packageManager && stack.packageManager !== stack.kind ? ` (${stack.packageManager})` : ""}${stack.alsoFound.length ? `; also found, not used: ${stack.alsoFound.join(", ")}` : ""}`,
  );
  for (const e of stack.evidence) lines.push(`  ${e}`);
  const commands = (["test", "lint", "typecheck", "build"] as const).flatMap((n) =>
    stack.commands[n] ? [`${n}: ${stack.commands[n]}`] : [],
  );
  lines.push(`commands: ${commands.length ? commands.join("; ") : "none found"}`);
  lines.push("");
  let text = `${lines.join("\n")}\n`;
  const schemaFiles = result.files.filter((f) => f.path.startsWith(".factory/.schemas/"));
  for (const f of result.files.filter((f) => !schemaFiles.includes(f))) text += outcomeLine(f);
  // The schemas are many generated files; one line for all of them, unless something is off.
  const odd = schemaFiles.filter((f) => f.action === "skipped");
  const actions = [...new Set(schemaFiles.map((f) => f.action))];
  if (odd.length > 0) for (const f of odd) text += outcomeLine(f);
  else if (schemaFiles.length > 0)
    text += `  ${(actions.length === 1 ? (actions[0] as string) : "updated").padEnd(9)} .factory/.schemas/ (${schemaFiles.length} files)\n`;
  const written = result.files.filter((f) => f.action === "created" || f.action === "updated");
  if (written.length === 0 && !result.dryRun)
    text += "Nothing was written: every file already exists. --force overwrites them.\n";
  if (result.validation) text += `\n${formatHuman(result.validation)}`;
  text += `\nNext:\n${result.next.map((s, i) => `  ${i + 1}. ${s}`).join("\n")}\n`;
  return text;
}

/** `runInit`, then the compile pass of `validateAndCompile` on what was written. */
export async function runInitAsync(args: InitArgs, rt: InitRuntime): Promise<InitResult | string> {
  const result = runInit(args, rt);
  if (typeof result === "string" || result.validation === null || !result.validation.ok)
    return result;
  const factoryDir = join(result.root, ".factory");
  const validation = await validateAndCompile({
    dir: factoryDir,
    cwd: result.root,
    seams: rt.seams ?? defaultSeams(),
  });
  return { ...result, ok: validation.ok, validation };
}

export function init(args: InitArgs, rt: InitRuntime): number {
  return print(args, rt, runInit(args, rt));
}

export async function initAsync(args: InitArgs, rt: InitRuntime): Promise<number> {
  return print(args, rt, await runInitAsync(args, rt));
}

function print(args: InitArgs, rt: InitRuntime, result: InitResult | string): number {
  if (typeof result === "string") {
    rt.err(`factory: ${result}\n`);
    return 2;
  }
  if (args.json)
    rt.out(
      `${JSON.stringify(
        {
          ...result,
          validation: result.validation && {
            ...result.validation,
            problems: result.validation.problems.map(problemJson),
          },
        },
        null,
        2,
      )}\n`,
    );
  else rt.out(formatInit(result));
  return result.ok ? 0 : 1;
}
