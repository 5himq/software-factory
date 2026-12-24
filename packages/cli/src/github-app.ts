import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  type AppSummary,
  type CredentialStore,
  createAppFromManifest,
  enterpriseServer,
  type GitHubAppError,
  type GitHubHost,
  platformCredentialStore,
  type Result,
  waitForInstallation,
} from "@agentrail/github-app";

export function unwrap<T>(result: Result<T, GitHubAppError>): T {
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}

export function selectApp(apps: readonly AppSummary[], slug?: string) {
  const choices = apps.filter((app) => slug === undefined || slug === app.slug);
  if (choices.length !== 1)
    throw Error(
      choices.length
        ? `Multiple GitHub Apps match; pass --app <slug> (${choices.map((a) => a.slug).join(", ")})`
        : slug === undefined
          ? "No GitHub App is stored on this machine. Create one with `factory github-app create --preset 1b` (add --org <org> for an organization's repository)"
          : `No GitHub App ${slug} is stored on this machine; \`factory github-app list\` shows the stored ones`,
    );
  return choices[0] as (typeof apps)[number];
}

async function openBrowser(url: string) {
  const exec = promisify(execFile);
  if (process.platform === "win32") await exec("cmd.exe", ["/d", "/c", "start", '""', url]);
  else await exec(process.platform === "darwin" ? "open" : "xdg-open", [url]);
}

interface Runtime {
  store?: CredentialStore;
  host?: GitHubHost;
  openBrowser?: (url: string) => Promise<void>;
  out: (line: string) => void;
  err: (line: string) => void;
}
export const APP_USAGE =
  "factory github-app create [--org <org>] [--preset 1a|1b] [--actions-write] [--webhook-url <url>] [--ghes <host>] [--name <name>] [--no-wait]\n  factory github-app list\n  factory github-app delete <slug>";
export async function githubApp(argv: readonly string[], rt: Runtime): Promise<number> {
  const [cmd, ...args] = argv;
  const store = rt.store ?? platformCredentialStore();
  const usage = () => {
    rt.err(APP_USAGE);
    return 2;
  };
  try {
    if (cmd === "list" && !args.length) {
      const { apps, problems } = unwrap(await store.list());
      for (const app of apps)
        rt.out(`${app.slug}@${app.host}\t${app.installationId ?? "installation pending"}`);
      for (const problem of problems) rt.err(problem.error.message);
      return problems.length ? 1 : 0;
    }
    if (cmd === "delete" && args.length === 1) {
      const app = selectApp(unwrap(await store.list()).apps, args[0]);
      if (!unwrap(await store.delete(app))) throw Error("App already removed");
      const owner =
        app.owner.type === "Organization"
          ? `/organizations/${encodeURIComponent(app.owner.login)}`
          : "";
      rt.out(
        `Removed local credentials. To delete the GitHub App, open ${app.webBaseUrl}${owner}/settings/apps/${app.slug}/advanced and choose Delete GitHub App.`,
      );
      return 0;
    }
    if (cmd !== "create") return usage();
    const flags = new Map<string, string>();
    let wait = true;
    let actionsWrite = false;
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (flag === "--no-wait") {
        wait = false;
        continue;
      }
      if (flag === "--actions-write") {
        actionsWrite = true;
        continue;
      }
      const value = args[++i];
      if (
        !flag ||
        !["--org", "--preset", "--webhook-url", "--ghes", "--name"].includes(flag) ||
        !value ||
        value.startsWith("--")
      )
        return usage();
      flags.set(flag, value);
    }
    const preset = flags.get("--preset") ?? "1a";
    if (preset !== "1a" && preset !== "1b") return usage();
    const org = flags.get("--org"),
      ghes = flags.get("--ghes"),
      name = flags.get("--name"),
      webhook = flags.get("--webhook-url");
    if (ghes && !/^[\w.-]+(:\d+)?$/.test(ghes)) return usage();
    const host = ghes ? enterpriseServer(ghes) : rt.host;
    const created = unwrap(
      await createAppFromManifest({
        owner: org ? { kind: "organization", org } : { kind: "user" },
        manifest: {
          preset,
          ...(actionsWrite ? { actionsWrite } : {}),
          ...(name ? { name } : {}),
          ...(webhook ? { webhook: { url: webhook } } : {}),
        },
        ...(host ? { host } : {}),
        openBrowser: rt.openBrowser ?? openBrowser,
        print: rt.out,
      }),
    );
    unwrap(await store.put(created.credentials));
    rt.out(`Install ${created.credentials.slug}: ${created.installUrl}`);
    if (wait) {
      const installation = unwrap(await waitForInstallation({ app: created.credentials }));
      unwrap(await store.put({ ...created.credentials, installationId: installation.id }));
      rt.out(`Saved installation ${installation.id}.`);
    }
    return 0;
  } catch (error) {
    rt.err(error instanceof Error ? error.message : "GitHub App command failed");
    return 1;
  }
}
