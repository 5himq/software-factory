/**
 * The Phase-4 operator commands (`factory autonomy|audit|calibration|evidence|opaque|replay
 * compare`) and their arguments. Kept apart from `index.ts` so `args.ts` can list them in
 * `factory --help` without loading the owner-socket client.
 */
export const PHASE4_COMMANDS: Readonly<Record<string, string>> = {
  "autonomy status": "[scope]",
  "autonomy eligibility": "<scope>",
  "autonomy demote": "<scope> <reason>",
  "autonomy promote": "<scope> <shadow|auto>",
  "autonomy kill": "<scope|global> <expected-generation> <reason>",
  "autonomy resume": "<scope|global> <expected-generation> <reason>",
  "audit list": "<scope>",
  "audit decide": "<scope> <audit-id> <pass|fail> <reason>",
  "calibration show": "<workflow>",
  "replay compare": "<report-id>",
  "evidence show": "<run-id>",
  "opaque resolve": "<ref>",
};

export const PHASE4_OPTIONS_LINE = "--json, --policy-digest <digest>, --state-dir <directory>";

/** One `factory <command> <args>` line per command. */
export const PHASE4_USAGE_LINES: readonly string[] = Object.entries(PHASE4_COMMANDS).map(
  ([cmd, args]) => `factory ${cmd} ${args}`,
);

export const PHASE4_USAGE = `autonomy, audit, calibration, evidence, opaque, replay compare
          Operate earned autonomy on the running coordinator, over its owner socket (the same
          one \`factory team\` uses). \`autonomy status|eligibility\` shows a scope's mode, fence
          and promotion evidence. \`autonomy promote|demote\` moves a scope between shadow and
          auto against the fence it just read. \`autonomy kill\` turns autonomy off for a scope, or
          for every scope with \`global\`, and \`autonomy resume\` lifts it; both need the
          switch generation you last saw, so a concurrent change is refused, not overwritten.
          \`audit list|decide\` reviews sampled autonomous runs. \`calibration show\`,
          \`replay compare\`, \`evidence show\` and \`opaque resolve\` read reports and evidence.

  ${PHASE4_USAGE_LINES.join("\n  ")}

  Options: ${PHASE4_OPTIONS_LINE}
  Exit codes: 0 done, 1 refused by the coordinator or unreachable, 2 usage.
`;
