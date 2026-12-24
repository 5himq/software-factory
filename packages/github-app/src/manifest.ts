import { GITHUB_COM, type GitHubHost } from "./hosts.ts";
import { randomHex } from "./random.ts";
import { appError, fail, type GitHubAppError, ok, type Result } from "./result.ts";

export type PermissionLevel = "read" | "write";
export type PermissionSet = Readonly<Record<string, PermissionLevel>>;

/**
 * Permission presets, one per milestone. The README justifies each line.
 * 1a (verify-only) reads PRs and writes check runs; 1b also opens PRs and
 * pushes branches, so pull requests and contents become `write`.
 */
export type Preset = "1a" | "1b";

export const PRESET_PERMISSIONS: Readonly<Record<Preset, PermissionSet>> = {
  "1a": {
    checks: "write",
    pull_requests: "read",
    contents: "read",
    metadata: "read",
    issues: "read",
    statuses: "read",
  },
  "1b": {
    checks: "write",
    pull_requests: "write",
    contents: "write",
    metadata: "read",
    // The run's status comment and intake's "not admitted" reply are comments on the issue.
    issues: "write",
    statuses: "read",
  },
};

/** Webhook events per preset. Subscribed only when a webhook URL is given. */
export const PRESET_EVENTS: Readonly<Record<Preset, readonly string[]>> = {
  "1a": ["pull_request", "check_run", "status"],
  "1b": ["pull_request", "check_run", "status", "issues", "issue_comment", "pull_request_review"],
};

export const DEFAULT_PRESET: Preset = "1a";
export const DEFAULT_NAME_PREFIX = "agentrail-factory";
export const DEFAULT_HOMEPAGE_URL = "https://github.com/agentrail-co/software-factory";
export const DEFAULT_DESCRIPTION =
  "A local software factory: runs verification gates on pull requests and reports them as check runs.";
/** GitHub refuses longer app names. */
export const MAX_APP_NAME_LENGTH = 34;

/** Whose account the app is registered under. The two form URLs differ. */
export type AppOwner =
  | { readonly kind: "user" }
  | { readonly kind: "organization"; readonly org: string };

export interface ManifestOptions {
  /** The full app name. App names are unique across GitHub, so the default adds a random suffix. */
  readonly name?: string;
  /** Prefix for the generated name: `<prefix>-<8 hex>`. */
  readonly namePrefix?: string;
  readonly homepageUrl?: string;
  readonly description?: string;
  /** Where GitHub sends the browser back with `code` and `state`. The flow sets this. */
  readonly redirectUrl: string;
  /** Permission preset; defaults to 1a. */
  readonly preset?: Preset;
  /** Replaces the preset's permissions entirely. `metadata: read` is always added. */
  readonly permissions?: PermissionSet;
  /**
   * Adds `actions: write`, which `github.approve_workflow_run` needs, and `workflow_run` to the
   * preset's webhook events. Off by default: it also lets the App cancel, re-run and dispatch
   * workflows.
   */
  readonly actionsWrite?: boolean;
  /**
   * Off by default: the factory polls. With a URL the webhook is active and
   * subscribes to `events` (default: the preset's events).
   */
  readonly webhook?: { readonly url: string; readonly events?: readonly string[] };
}

/** The JSON GitHub expects in the `manifest` form field. */
export interface AppManifest {
  readonly name: string;
  readonly url: string;
  readonly description: string;
  readonly redirect_url: string;
  readonly public: false;
  readonly hook_attributes: { readonly url: string; readonly active: boolean };
  readonly default_permissions: PermissionSet;
  readonly default_events: readonly string[];
  readonly request_oauth_on_install: false;
  readonly setup_on_update: false;
}

const PERMISSION_NAME = /^[a-z][a-z_]{0,63}$/;
const EVENT_NAME = /^[a-z][a-z_]{0,63}$/;
const ORG_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

export function buildManifest(options: ManifestOptions): Result<AppManifest, GitHubAppError> {
  const name = options.name ?? `${options.namePrefix ?? DEFAULT_NAME_PREFIX}-${randomHex(4)}`;
  if (name.trim() !== name || name.length === 0 || CONTROL.test(name)) {
    return fail(
      appError("invalid_options", "the app name must be non-empty with no surrounding spaces"),
    );
  }
  if (name.length > MAX_APP_NAME_LENGTH) {
    return fail(
      appError("invalid_options", `the app name must be at most ${MAX_APP_NAME_LENGTH} characters`),
    );
  }
  const homepage = options.homepageUrl ?? DEFAULT_HOMEPAGE_URL;
  if (!isWebUrl(homepage, false)) {
    return fail(appError("invalid_options", "homepageUrl must be an http(s) URL"));
  }
  if (!isWebUrl(options.redirectUrl, false)) {
    return fail(appError("invalid_options", "redirectUrl must be an http(s) URL"));
  }
  const description = options.description ?? DEFAULT_DESCRIPTION;
  if (CONTROL.test(description.replaceAll("\n", " "))) {
    return fail(appError("invalid_options", "the description has control characters"));
  }

  const preset = options.preset ?? DEFAULT_PRESET;
  const permissions: Record<string, PermissionLevel> = {
    ...(options.permissions ?? PRESET_PERMISSIONS[preset]),
    ...(options.actionsWrite ? { actions: "write" } : {}),
  };
  for (const [key, level] of Object.entries(permissions)) {
    if (!PERMISSION_NAME.test(key) || (level !== "read" && level !== "write")) {
      return fail(appError("invalid_options", `bad permission entry "${key.slice(0, 64)}"`));
    }
  }
  // GitHub grants metadata read to every app; saying so keeps the manifest honest.
  permissions.metadata ??= "read";

  let hook: AppManifest["hook_attributes"];
  let events: readonly string[];
  if (options.webhook === undefined) {
    // GitHub requires hook_attributes.url whenever hook_attributes is sent, and an
    // omitted object defaults to active. An inactive hook pointing at the
    // homepage delivers nothing and needs no public endpoint.
    hook = { url: homepage, active: false };
    events = [];
  } else {
    if (!isWebUrl(options.webhook.url, true)) {
      return fail(
        appError("invalid_options", "the webhook URL must use https (http only on loopback)"),
      );
    }
    events = [
      ...(options.webhook.events ?? [
        ...PRESET_EVENTS[preset],
        ...(options.actionsWrite ? ["workflow_run"] : []),
      ]),
    ];
    for (const event of events) {
      if (!EVENT_NAME.test(event)) {
        return fail(appError("invalid_options", `bad event name "${event.slice(0, 64)}"`));
      }
    }
    hook = { url: options.webhook.url, active: true };
  }

  return ok({
    name,
    url: homepage,
    description,
    redirect_url: options.redirectUrl,
    public: false,
    hook_attributes: hook,
    default_permissions: permissions,
    default_events: events,
    request_oauth_on_install: false,
    setup_on_update: false,
  });
}

export function checkOwner(owner: AppOwner): Result<AppOwner, GitHubAppError> {
  if (owner.kind === "user") return ok(owner);
  if (owner.kind === "organization" && ORG_NAME.test(owner.org)) return ok(owner);
  return fail(appError("invalid_options", "the organization name is not a valid GitHub login"));
}

/**
 * The URL the manifest form posts to, with `state` as GitHub expects it.
 * Personal account: `/settings/apps/new`. Organization:
 * `/organizations/<org>/settings/apps/new`.
 */
export function manifestFormUrl(
  owner: AppOwner,
  state: string,
  host: GitHubHost = GITHUB_COM,
): string {
  const path =
    owner.kind === "user"
      ? "/settings/apps/new"
      : `/organizations/${encodeURIComponent(owner.org)}/settings/apps/new`;
  const url = new URL(`${host.webBaseUrl}${path}`);
  url.searchParams.set("state", state);
  return url.toString();
}

function isWebUrl(value: string, httpsUnlessLoopback: boolean): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  return !httpsUnlessLoopback || url.hostname === "127.0.0.1" || url.hostname === "localhost";
}
