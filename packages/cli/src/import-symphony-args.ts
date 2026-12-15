/** Command-line options of `factory import-symphony`. */

export interface ImportSymphonyArgs {
  /** The Symphony WORKFLOW.md to read. */
  file: string;
  /** The repository directory to write `.factory/` into; default the current directory. */
  out: string | undefined;
  /** Overwrite files that exist. */
  force: boolean;
  /** Say what would be written and write nothing. */
  dryRun: boolean;
}

export type ImportSymphonyParsed =
  | { ok: true; args: ImportSymphonyArgs }
  | { ok: false; message: string }
  | "help";

export function parseImportSymphonyArgs(argv: readonly string[]): ImportSymphonyParsed {
  let file: string | undefined;
  let out: string | undefined;
  let force = false;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "-h" || a === "--help") return "help";
    if (a === "--force") force = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--out" || a.startsWith("--out=")) {
      out = a === "--out" ? argv[++i] : a.slice("--out=".length);
      if (!out || out.startsWith("--")) return { ok: false, message: "--out needs a directory" };
    } else if (a.startsWith("-")) return { ok: false, message: `unknown option: ${a}` };
    else if (file !== undefined) return { ok: false, message: `unexpected argument: ${a}` };
    else file = a;
  }
  if (file === undefined)
    return { ok: false, message: "import-symphony needs the path of a WORKFLOW.md" };
  return { ok: true, args: { file, out, force, dryRun } };
}

export const IMPORT_SYMPHONY_USAGE_LINE =
  "factory import-symphony <path-to-WORKFLOW.md> [--out <dir>] [--force] [--dry-run]";

export const IMPORT_SYMPHONY_USAGE = `import-symphony
          Write .factory/ from an OpenAI Symphony WORKFLOW.md. Starts from what \`init\` writes for
          the repository, then takes the prompt (agents/implement.md), the intake label, the
          concurrency and turn limits, and the Codex model from the file. Every setting with no
          equivalent is printed as a warning. Offline: it runs none of the file's hooks or
          commands.

import-symphony options:
  --out <dir>    The repository to write .factory/ into (default: the current directory).
  --force        Overwrite files that already exist. Without it, nothing is written when a file
                 exists with other content.
  --dry-run      Print what would be written, and the warnings, and write nothing.

import-symphony exit codes: 0 written and the result validates (warnings don't change it),
1 the result does not validate, 2 usage, an unreadable WORKFLOW.md, or existing files.
`;
