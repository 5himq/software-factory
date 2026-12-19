export interface DaemonArgs {
  /** 0 picks a free one. */
  port: number;
  /** Print one JSON line on stdout once the daemon listens. */
  readyJson: boolean;
  /** Take the bearer token from the first line of standard input. */
  tokenStdin: boolean;
  stateDir?: string;
  /** Read again for every request, so the app can add a repository while the daemon runs. */
  reposFile?: string;
  repos: string[];
  /** For the repositories that don't make this choice themselves in `reposFile`. */
  allowDirectLocal: boolean;
}

export type DaemonParsed = { ok: true; args: DaemonArgs } | { ok: false; message: string } | "help";

// `unknown option: --…` must keep this form: the desktop app reads it to tell a `factory`
// without these flags from a daemon that failed (apps/mac/src/daemon-supervisor.ts).
const invalid = (message: string) => ({ ok: false as const, message: `daemon: ${message}` });

export function parseDaemonArgs(argv: readonly string[]): DaemonParsed {
  const args: DaemonArgs = {
    port: 0,
    readyJson: false,
    tokenStdin: false,
    repos: [],
    allowDirectLocal: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = eq < 0 ? arg : arg.slice(0, eq);
    const inline = eq < 0 ? undefined : arg.slice(eq + 1);
    const path = () => {
      const value = inline ?? argv[++i];
      return value?.trim() && !value.startsWith("-") ? value : undefined;
    };
    switch (flag) {
      case "-h":
      case "--help":
        return "help";
      case "--port": {
        const value = inline ?? argv[++i];
        if (!value || !/^\d{1,5}$/.test(value) || Number(value) > 65_535)
          return invalid("--port needs an integer from 0 to 65535 (0 picks a free port)");
        args.port = Number(value);
        break;
      }
      case "--state-dir": {
        const dir = path();
        if (!dir) return invalid("--state-dir needs a directory");
        args.stateDir = dir;
        break;
      }
      case "--repos-file": {
        const file = path();
        if (!file) return invalid("--repos-file needs a JSON file");
        args.reposFile = file;
        break;
      }
      case "--repo": {
        const repo = path();
        if (!repo) return invalid("--repo needs the path of a Git repository");
        args.repos.push(repo);
        break;
      }
      case "--ready-json":
      case "--token-stdin":
      case "--allow-direct-local":
        if (inline !== undefined) return invalid(`${flag} takes no value`);
        if (flag === "--ready-json") args.readyJson = true;
        else if (flag === "--token-stdin") args.tokenStdin = true;
        else args.allowDirectLocal = true;
        break;
      case "--token":
        // Not echoed: the value is a secret.
        return invalid("a command line is public; pass the token on stdin with --token-stdin");
      default:
        return arg.startsWith("-")
          ? invalid(`unknown option: ${flag}`)
          : invalid(`unexpected argument: ${arg}`);
    }
  }
  return { ok: true, args };
}

export const DAEMON_USAGE_LINE =
  "factory daemon [--port <n>] [--ready-json] [--token-stdin] [--state-dir <dir>] [--repos-file <file>] [--repo <path>]... [--allow-direct-local]";

export const DAEMON_USAGE = `daemon    Run factoryd, the workspace daemon that owns terminals, worktrees and the Session Vault
          (ADR-0030). It listens on 127.0.0.1 only. The desktop app starts it by itself.

  ${DAEMON_USAGE_LINE}

  --port <n>              HTTP port (default 0: picks a free port).
  --ready-json            Print {"event":"ready","url":…,"port":…,"pid":…,"version":…} once it listens.
  --token-stdin           Read the bearer token clients must send from the first line of stdin: 16 to
                          512 characters without spaces. Without this, a new token is written to
                          <state-dir>/token, readable by you only.
  --state-dir <dir>       Where sessions, scrollback, worktrees and the index are kept
                          (default ~/.agentrail/daemon).
  --repos-file <file>     JSON list of the repositories clients may use, read for every request:
                          ["/path", {"root":"/path","directLocal":false}], or {"repos":[…]}.
  --repo <path>           Allow this repository too. Repeatable.
  --allow-direct-local    Let sessions run directly on this computer, as you and outside any sandbox,
                          in --repo repositories and those in --repos-file that don't say
                          "directLocal" themselves.
  -h, --help              Show this help.
`;
