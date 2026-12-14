import type { Secret } from "./secret.ts";

export interface AppAccount {
  readonly login: string;
  /** `User`, `Organization` or `Enterprise`, as GitHub reports it. */
  readonly type: string;
}

/**
 * Everything the factory keeps about its GitHub App. The three secrets are
 * `Secret`s, so logging or serialising this object by accident prints
 * `[redacted]` in their place.
 */
export interface AppCredentials {
  /** The GitHub host key (`github.com`, or a GHES hostname[:port]). */
  readonly host: string;
  readonly webBaseUrl: string;
  readonly apiBaseUrl: string;
  /** The App ID. */
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  /** Also the recommended JWT issuer. */
  readonly clientId: string;
  readonly owner: AppAccount;
  readonly htmlUrl: string;
  readonly permissions: Readonly<Record<string, string>>;
  readonly events: readonly string[];
  readonly createdAt: string;
  /** Set once the owner installs the app and the factory discovers it. */
  readonly installationId: number | null;
  /** PEM, as GitHub issued it (PKCS#1). Signs App JWTs. */
  readonly privateKey: Secret;
  /** Null when the app was created without an active webhook and GitHub sent none. */
  readonly webhookSecret: Secret | null;
  /** Only needed for user-to-server OAuth, which the factory does not use; kept so nothing is lost. */
  readonly clientSecret: Secret;
}

/** The parts of `AppCredentials` that are safe to show. */
export type AppSummary = Omit<AppCredentials, "privateKey" | "webhookSecret" | "clientSecret">;

export function summarize(credentials: AppCredentials): AppSummary {
  const { privateKey: _p, webhookSecret: _w, clientSecret: _c, ...summary } = credentials;
  return summary;
}

/** `https://github.com/apps/<slug>/installations/new`, from the app's `html_url`. */
export function installationUrl(htmlUrl: string): string {
  return `${htmlUrl.replace(/(^|[^/])\/+$/, "$1")}/installations/new`;
}
