import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseArgs, USAGE } from "../src/args.ts";
import {
  COMMON_FLAGS,
  COMPLETION_COMMANDS,
  type CompletionCommand,
  SHELLS,
  TOP_LEVEL_FLAGS,
} from "../src/completion.ts";
import { run } from "../src/main.ts";
import { isPhase4Command } from "../src/phase4/index.ts";

const complete = (...args: string[]) => run(["completion", ...args], { cwd: "." });

const ALL_ENTRIES: readonly CompletionCommand[] = [
  ...COMPLETION_COMMANDS,
  ...TOP_LEVEL_FLAGS,
  ...COMMON_FLAGS,
];

/** The line in each script that registers the completion for `factory`. */
const REGISTRATION = {
  bash: "complete -o default -F _factory factory",
  zsh: "compdef _factory factory",
  fish: "complete -c factory",
} as const;

/** Whether a working bash is on PATH. Without one, the test that runs the bash script passes. */
const hasBash =
  spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8", timeout: 10_000 }).stdout?.trim() ===
  "ok";

/** Bash 4+: notes when the script turns file names off (bash allows that only during a Tab). */
const WITH_COMPOPT = `compopt() { if [ "$*" = "+o default" ]; then files_off=1; fi; }`;
/** Bash 3.2, macOS's built-in bash, has no `compopt`. (`enable` fails there, which is fine.) */
const WITHOUT_COMPOPT = "enable -n compopt 2>/dev/null";

/** What `bashTab` returns when bash falls back to file names. */
const FILE_NAMES = ["<file names>"];

/**
 * Loads the bash script into a real bash and presses Tab after `words` (the last one is the
 * word being typed). Returns what bash would offer: the script's words, `FILE_NAMES` when it
 * falls back to file names (`complete -o default`), or an empty list for nothing.
 *
 * Everything goes through stdin: on Windows `bash` may be WSL's, which doesn't inherit our
 * environment variables and expands `$` in its arguments before the script runs.
 */
function bashTab(words: string[], setup = WITH_COMPOPT): string[] {
  const quoted = words.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ");
  const input = `${setup}
${complete("bash").stdout}
COMP_WORDS=(${quoted}); COMP_CWORD=${words.length - 1}; files_off=
_factory
if [ \${#COMPREPLY[@]} -gt 0 ]; then printf '%s\\n' "\${COMPREPLY[@]}"
elif [ -z "$files_off" ]; then echo '${FILE_NAMES[0]}'; fi
`;
  const result = spawnSync("bash", [], { input, encoding: "utf8", timeout: 10_000 });
  expect(result.stderr).toBe("");
  return result.stdout.split("\n").filter((line) => line !== "");
}

/** The first word of every `factory <command>` line in the help text. */
function commandsInUsage(): Set<string> {
  return new Set(
    [...USAGE.matchAll(/^\s+factory ([a-z][a-z-]*)/gm)].map((match) => match[1] as string),
  );
}

describe("factory completion <shell>", () => {
  for (const shell of SHELLS) {
    it(`prints a ${shell} script with every command and flag`, () => {
      const outcome = complete(shell);
      expect(outcome.code).toBe(0);
      expect(outcome.stderr).toBe("");
      expect(outcome.stdout).toContain(REGISTRATION[shell]);
      expect(outcome.stdout.endsWith("\n")).toBe(true);
      for (const entry of COMPLETION_COMMANDS) expect(outcome.stdout).toContain(entry.name);
      // fish writes a long flag without its dashes (`-l json`), the other shells as `--json`.
      for (const flag of [...TOP_LEVEL_FLAGS, ...COMMON_FLAGS]) {
        expect(outcome.stdout).toContain(shell === "fish" ? `-l ${flag.name.slice(2)}` : flag.name);
      }
    });
  }

  it("prints descriptions in the zsh and fish scripts, which show them", () => {
    for (const shell of ["zsh", "fish"] as const) {
      const { stdout } = complete(shell);
      for (const entry of COMPLETION_COMMANDS) expect(stdout).toContain(entry.description);
    }
  });

  it("offers the commands and --version only as the first word, and --json only after it", () => {
    const bash = complete("bash").stdout;
    const [firstWord, afterCommand] = [...bash.matchAll(/compgen -W "([^"]*)"/g)].map((match) =>
      (match[1] as string).split(" "),
    );
    expect(firstWord).toEqual([...COMPLETION_COMMANDS, ...TOP_LEVEL_FLAGS].map((c) => c.name));
    expect(afterCommand).toEqual(COMMON_FLAGS.map((f) => f.name));
  });

  it("completes file names after a command, unless the word starts with -", () => {
    // bash: an empty COMPREPLY plus `-o default` falls back to file names (checked by running
    // the script below); zsh: `_files`; fish: no `-f` except before the command.
    expect(complete("bash").stdout).toContain('[[ "$cur" == -* ]]');
    expect(complete("zsh").stdout).toContain("[[ $PREFIX == -* ]]");
    expect(complete("zsh").stdout).toContain("_files");
    const fishNoFiles = complete("fish")
      .stdout.split("\n")
      .filter((line) => / -f$/.test(line));
    expect(fishNoFiles).toEqual(["complete -c factory -n __fish_use_subcommand -f"]);
  });

  it("offers the right words when the bash script runs in bash", () => {
    if (!hasBash) return;
    expect(bashTab(["factory", "pl"])).toEqual(["plan"]);
    expect(bashTab(["factory", "--v"])).toEqual(["--version"]);
    expect(bashTab(["factory", "c"])).toEqual([
      "change-group",
      "connect",
      "coordinator",
      "calibration",
      "completion",
    ]);
    expect(bashTab(["factory", "validate", "--"])).toEqual(COMMON_FLAGS.map((f) => f.name));
    expect(bashTab(["factory", "validate", "--s"])).toEqual(["--state-dir"]);
    expect(bashTab(["factory", "gate", "run", "--js"])).toEqual(["--json"]);
  });

  it("falls back to file names in bash only for a word after a command without a -", () => {
    if (!hasBash) return;
    expect(bashTab(["factory", "validate", ""])).toEqual(FILE_NAMES);
    expect(bashTab(["factory", "validate", "pl"])).toEqual(FILE_NAMES);
    expect(bashTab(["factory", "./"])).toEqual([]);
    expect(bashTab(["factory", "--bog"])).toEqual([]);
    expect(bashTab(["factory", "validate", "--bog"])).toEqual([]);
  });

  it("still completes in a bash without compopt, where file names can't be turned off", () => {
    if (!hasBash) return;
    expect(bashTab(["factory", "pl"], WITHOUT_COMPOPT)).toEqual(["plan"]);
    expect(bashTab(["factory", "validate", "--s"], WITHOUT_COMPOPT)).toEqual(["--state-dir"]);
    expect(bashTab(["factory", "validate", "pl"], WITHOUT_COMPOPT)).toEqual(FILE_NAMES);
    // The known limitation: nothing would be better here.
    expect(bashTab(["factory", "./"], WITHOUT_COMPOPT)).toEqual(FILE_NAMES);
    expect(bashTab(["factory", "validate", "--bog"], WITHOUT_COMPOPT)).toEqual(FILE_NAMES);
  });
});

describe("factory completion: wrong arguments", () => {
  const cases = [
    { args: [], message: "completion needs a shell, expected one of: bash, zsh, fish" },
    {
      args: ["powershell"],
      message: "unsupported shell: powershell, expected one of: bash, zsh, fish",
    },
    { args: ["Bash"], message: "unsupported shell: Bash" },
    { args: ["bash", "zsh"], message: "unexpected argument: zsh" },
    { args: ["--json"], message: "unknown option: --json" },
  ];
  for (const { args, message } of cases) {
    it(`exits 2 for \`factory completion ${args.join(" ")}\``, () => {
      const outcome = complete(...args);
      expect(outcome.code).toBe(2);
      expect(outcome.stdout).toBe("");
      expect(outcome.stderr).toContain(`factory: ${message}`);
    });
  }

  it("prints the help for --help and -h", () => {
    for (const flag of ["--help", "-h"]) {
      const outcome = complete(flag);
      expect(outcome.code).toBe(0);
      expect(outcome.stdout).toBe(USAGE);
    }
  });
});

describe("completion metadata stays in step with the CLI", () => {
  it("lists exactly the commands in the help text", () => {
    const listed = COMPLETION_COMMANDS.map((c) => c.name).sort();
    expect(listed).toEqual([...commandsInUsage()].sort());
  });

  it("lists only commands that parseArgs or the phase-4 router accepts", () => {
    for (const { name } of COMPLETION_COMMANDS) {
      // bin.ts sends autonomy, audit, calibration, evidence and opaque to the phase-4 router
      // before parseArgs ever sees them.
      if (isPhase4Command([name, "--help"])) continue;
      const parsed = parseArgs([name, "--help"]);
      expect(parsed.command, name).not.toBe("error");
    }
  });

  it("documents the completion command in the help text", () => {
    expect(USAGE).toContain(`factory completion <${SHELLS.join("|")}>`);
  });

  it("has no duplicate names in a list", () => {
    for (const list of [COMPLETION_COMMANDS, TOP_LEVEL_FLAGS, COMMON_FLAGS]) {
      const names = list.map((entry) => entry.name);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("keeps descriptions short and safe to quote in every shell", () => {
    for (const entry of ALL_ENTRIES) {
      // zsh splits name and description on `:`; the scripts quote descriptions with `'`.
      expect(entry.description, entry.name).not.toMatch(/[:'"`$\\[\]]/);
      expect(entry.description.length, entry.name).toBeLessThanOrEqual(50);
      expect(entry.description.length, entry.name).toBeGreaterThan(0);
    }
  });
});
