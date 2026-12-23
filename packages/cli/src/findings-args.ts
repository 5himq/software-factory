/** Command-line options of `factory findings`. */

export interface FindingsArgs {
  /** How far back the window starts: a duration before `until`, or a time. */
  since: { kind: "duration"; ms: number; text: string } | { kind: "time"; at: string };
  /** The window's end (exclusive), RFC 3339; undefined for now. */
  until: string | undefined;
  /** Read entries from a ledger JSONL file instead of the event store. */
  ledger: string | undefined;
  stateDir: string | undefined;
  json: boolean;
}

export type FindingsParsed =
  | { ok: true; args: FindingsArgs }
  | { ok: false; message: string }
  | "help";

const UNIT_MS: Readonly<Record<string, number>> = { h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** A time: an RFC 3339 date or date-time. Undefined when `text` is neither. */
export function parseTime(text: string): string | undefined {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.exec(
      text,
    );
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s] = m as unknown as (string | undefined)[];
  // Date.parse rolls a nonexistent date over (2026-02-30 becomes 2026-03-02) and
  // accepts hour 24, silently shifting the window; reject both instead.
  const day = new Date(0);
  day.setUTCFullYear(Number(y), Number(mo) - 1, Number(d));
  if (
    day.getUTCFullYear() !== Number(y) ||
    day.getUTCMonth() !== Number(mo) - 1 ||
    day.getUTCDate() !== Number(d) ||
    Number(h ?? 0) > 23 ||
    Number(mi ?? 0) > 59 ||
    Number(s ?? 0) > 59
  )
    return undefined;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

/** `--since`: a whole number of hours, days or weeks (`36h`, `7d`, `2w`), or a time. */
export function parseSince(text: string): FindingsArgs["since"] | undefined {
  const duration = /^([1-9]\d{0,5})([hdw])$/.exec(text);
  if (duration) {
    const [, n, unit] = duration as unknown as [string, string, string];
    return { kind: "duration", ms: Number(n) * (UNIT_MS[unit] as number), text };
  }
  const at = parseTime(text);
  return at === undefined ? undefined : { kind: "time", at };
}

export function parseFindingsArgs(argv: readonly string[]): FindingsParsed {
  let since: FindingsArgs["since"] = { kind: "duration", ms: 7 * 86_400_000, text: "7d" };
  let until: string | undefined;
  let ledger: string | undefined;
  let stateDir: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const [flag, inline] = a.startsWith("--") && a.includes("=") ? a.split(/=(.*)/s) : [a];
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === "-h" || flag === "--help" || flag === "help") return "help";
    if (flag === "--json") {
      if (inline !== undefined) return { ok: false, message: "--json takes no value" };
      json = true;
    } else if (flag === "--since") {
      const v = value();
      const parsed = v === undefined ? undefined : parseSince(v);
      if (!parsed)
        return {
          ok: false,
          message: "--since needs a duration (such as 36h, 7d or 2w) or a date (2026-11-01)",
        };
      since = parsed;
    } else if (flag === "--until") {
      const v = value();
      const parsed = v === undefined ? undefined : parseTime(v);
      if (!parsed) return { ok: false, message: "--until needs a date or an RFC 3339 time" };
      until = parsed;
    } else if (flag === "--ledger") {
      const v = value();
      if (!v) return { ok: false, message: "--ledger needs a .jsonl file" };
      ledger = v;
    } else if (flag === "--state-dir") {
      const v = value();
      if (!v) return { ok: false, message: "--state-dir needs a directory" };
      stateDir = v;
    } else if (a.startsWith("-")) return { ok: false, message: `unknown option: ${a}` };
    else return { ok: false, message: `unexpected argument: ${a}` };
  }
  if (ledger !== undefined && stateDir !== undefined)
    return { ok: false, message: "--ledger and --state-dir can't be used together" };
  return { ok: true, args: { since, until, ledger, stateDir, json } };
}

export const FINDINGS_USAGE_LINE =
  "factory findings [--since 7d] [--until <time>] [--ledger <file.jsonl> | --state-dir <dir>] [--json]";

export const FINDINGS_USAGE = `findings  The weekly findings report: step 1 of the self-improvement loop. Mines the ledger,
          with no model, for the signals it holds (the same gate failure again and again,
          flaky tests, edits before merging, cost per accepted run by model and stage, people
          overruling the LLM judge, reverts) and lists each finding whose threshold tripped,
          with its counts and the runs behind it.

findings options:
  --since <when>     The window's start: a duration before --until (36h, 7d, 2w; default 7d), or
                     a date or time.
  --until <time>     The window's end, excluded (default: now). Pass it for a report that
                     doesn't change with the clock.
  --ledger <file>    Read a ledger JSONL file (\`factory gate run --ledger-out\`) instead of the
                     event store. Bad lines are reported and skipped.
  --state-dir <dir>  The event store (default: the \`factory up\` state directory), opened
                     read-only. A store a running \`factory up\` holds is refused: stop it, or
                     pass --ledger.
  --json             Print the report as JSON.

findings exit codes: 0 the report was printed (with or without findings), 1 the ledger could not
be read (or a running \`factory up\` holds the store), 2 usage.
`;
