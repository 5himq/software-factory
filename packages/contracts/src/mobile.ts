import type { InboxItemKind } from "./generated/inbox-item.ts";

export const HOSTED_MOBILE_ROUTES = {
  login: "/api/hosted/mobile/auth/login",
  ssoStart: "/api/hosted/mobile/auth/sso/start",
  ssoExchange: "/api/hosted/mobile/auth/sso/exchange",
  refresh: "/api/hosted/mobile/auth/refresh",
  logout: "/api/hosted/mobile/auth/logout",
  sessions: "/api/hosted/mobile/sessions",
  session: "/api/hosted/mobile/sessions/:id",
  pushDevices: "/api/hosted/mobile/push/devices",
  pushDevice: "/api/hosted/mobile/push/devices/:deviceId",
  widgetSnapshot: "/api/hosted/mobile/widget-snapshot",
  widgetToken: "/api/hosted/mobile/widget-token",
  liveActivities: "/api/hosted/mobile/live-activities",
  liveActivity: "/api/hosted/mobile/live-activities/:id",
  accountDelete: "/api/hosted/mobile/account",
} as const;

export const MOBILE_WORKSPACE_HEADER = "x-factory-workspace";
export const MOBILE_URL_SCHEME = "dev.agentrail.factory";
export const MOBILE_WEB_HANDOFF_PREFIX = "/web";
export const MOBILE_RUN_ID_PATTERN = /^r_[A-Za-z0-9]{1,40}$/;

export type MobilePlatform = "ios" | "android";
export type DevicePlatform = MobilePlatform | "macos";
export type MobilePushEnvironment = "sandbox" | "production";

export interface MobileLoginRequest {
  email: string;
  password: string;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
}

export interface MobileRefreshRequest {
  refreshToken: string;
}

export interface MobileAuthTokens {
  accessToken: string;
  refreshToken: string;
  /** ISO 8601 UTC expiry of the access token. */
  expiresAt: string;
  deviceSessionId: string;
}

export interface MobileUserSummary {
  id: string;
  email: string;
  name: string;
  createdAt: string;
}

export interface MobileWorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  role: "owner" | "admin" | "maintainer" | "reviewer" | "viewer";
}

export interface MobileAuthResponse extends MobileAuthTokens {
  user: MobileUserSummary;
  workspaces: MobileWorkspaceSummary[];
  activeWorkspace: MobileWorkspaceSummary | null;
}

export interface MobileSessionSummary {
  deviceSessionId: string;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  createdAt: string;
  lastUsedAt: string;
}

export interface MobileSessionsResponse {
  sessions: MobileSessionSummary[];
}

export interface MobilePushDeviceRegistrationRequest {
  deviceId: string;
  platform: MobilePlatform;
  environment: MobilePushEnvironment;
  token: string;
}

export interface MobilePushDeviceRegistrationResponse {
  deviceId: string;
}

export interface MobileLiveActivityRegistrationRequest {
  activityId: string;
  runId: string;
  workspaceId: string;
  pushToken: string;
  environment: MobilePushEnvironment;
  redacted?: boolean;
}

export interface MobileLiveActivityRegistrationResponse {
  activityId: string;
}

export interface MobileWidgetTokenResponse {
  token: string;
  expiresAt: string;
}

export interface MobileAccountDeleteRequest {
  confirmEmail: string;
  password?: string;
  reason?: string;
}

export interface OpaqueMobilePushPayload {
  v: 1;
  workspaceId: string;
  runId: string;
  approvalId?: string;
  kind: InboxItemKind;
}

export interface MobileRunLink {
  workspaceId?: string;
  runId: string;
}

/** Static, zero-data lock-screen alert copy keyed by InboxItemKind. */
export const MOBILE_PUSH_ALERT_TEXT: Readonly<
  Record<InboxItemKind, { readonly title: string; readonly body: string }>
> = {
  approval: { title: "Factory", body: "Approval requested" },
  stale_approval: { title: "Factory", body: "Updated artifact needs review" },
  question: { title: "Factory", body: "Question waiting for your reply" },
  override_request: { title: "Factory", body: "Override review requested" },
  inconclusive: { title: "Factory", body: "Review needed on inconclusive run" },
  blocked: { title: "Factory", body: "Run blocked — action needed" },
  returned: { title: "Factory", body: "Run returned — action needed" },
};

// A new Inbox kind must be considered here before the contracts package compiles.
const inboxKinds = {
  approval: true,
  stale_approval: true,
  question: true,
  override_request: true,
  inconclusive: true,
  blocked: true,
  returned: true,
} satisfies Record<InboxItemKind, true>;

/** Shared checks for decoded wire data. Never invoke accessors while parsing. */
export function isPlainClosedRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (!required.every((key) => keys.includes(key))) return false;
  for (const key of keys) {
    if (typeof key !== "string" || (!required.includes(key) && !optional.includes(key)))
      return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !("value" in field)) return false;
  }
  return true;
}

/** Only dense JSON arrays, with no extra properties or custom serialization. */
export function isClosedArray<T>(
  value: unknown,
  max: number,
  check: (item: unknown) => item is T,
): value is T[] {
  if (
    !Array.isArray(value) ||
    value.length > max ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return false;
  for (let i = 0; i < value.length; i++) {
    const field = Object.getOwnPropertyDescriptor(value, i);
    if (!field?.enumerable || !("value" in field) || !check(field.value)) return false;
  }
  return true;
}

/** UTC wire timestamps, rejecting dates that would roll over into the next month. */
export function isUtcTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))
    return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}

function isKind(value: unknown): value is InboxItemKind {
  return typeof value === "string" && Object.hasOwn(inboxKinds, value);
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}

export function isRunId(value: unknown): value is string {
  return typeof value === "string" && MOBILE_RUN_ID_PATTERN.test(value);
}

function isPlatform(value: unknown): value is MobilePlatform {
  return value === "ios" || value === "android";
}

function isDevicePlatform(value: unknown): value is DevicePlatform {
  return isPlatform(value) || value === "macos";
}

function isPushEnvironment(value: unknown): value is MobilePushEnvironment {
  return value === "sandbox" || value === "production";
}

export function isBoundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

/** Parses the decoded JSON application data, after removing the provider envelope. */
export function parseOpaqueMobilePushPayload(value: unknown): OpaqueMobilePushPayload | undefined {
  if (!isPlainClosedRecord(value, ["v", "workspaceId", "runId", "kind"], ["approvalId"])) return;
  const { v, workspaceId, runId, approvalId, kind } = value;
  if (v !== 1 || !isId(workspaceId) || !isRunId(runId) || !isKind(kind)) return;
  if (Object.hasOwn(value, "approvalId")) {
    if (!isId(approvalId)) return;
    return { v, workspaceId, runId, approvalId, kind };
  }
  return { v, workspaceId, runId, kind };
}

/** Edge validator for POST /api/hosted/mobile/auth/login. */
export function parseMobileLoginRequest(value: unknown): MobileLoginRequest | undefined {
  if (!isPlainClosedRecord(value, ["email", "password", "deviceId", "deviceName", "platform"]))
    return;
  const { email, password, deviceId, deviceName, platform } = value;
  if (
    !isBoundedText(email, 256) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
    !isBoundedText(password, 1024) ||
    !isId(deviceId) ||
    !isBoundedText(deviceName, 120) ||
    !isDevicePlatform(platform)
  )
    return;
  return {
    email: email.trim().toLowerCase(),
    password,
    deviceId,
    deviceName: deviceName.trim(),
    platform,
  };
}

/** Edge validator for POST /api/hosted/mobile/auth/refresh. */
export function parseMobileRefreshRequest(value: unknown): MobileRefreshRequest | undefined {
  if (!isPlainClosedRecord(value, ["refreshToken"])) return;
  const { refreshToken } = value;
  if (
    typeof refreshToken !== "string" ||
    refreshToken.length < 16 ||
    refreshToken.length > 512 ||
    !/^[A-Za-z0-9._-]+$/.test(refreshToken)
  )
    return;
  return { refreshToken };
}

/** Edge validator for POST /api/hosted/mobile/push/devices. */
export function parseMobilePushDeviceRegistrationRequest(
  value: unknown,
): MobilePushDeviceRegistrationRequest | undefined {
  if (!isPlainClosedRecord(value, ["deviceId", "platform", "environment", "token"])) return;
  const { deviceId, platform, environment, token } = value;
  if (
    !isId(deviceId) ||
    !isPlatform(platform) ||
    !isPushEnvironment(environment) ||
    typeof token !== "string" ||
    token.length < 16 ||
    token.length > 4096 ||
    !/^[A-Za-z0-9:._-]+$/.test(token)
  )
    return;
  return { deviceId, platform, environment, token };
}

export function parseMobileLiveActivityRegistrationRequest(
  value: unknown,
): MobileLiveActivityRegistrationRequest | undefined {
  if (
    !isPlainClosedRecord(
      value,
      ["activityId", "runId", "workspaceId", "pushToken", "environment"],
      ["redacted"],
    )
  )
    return;
  const { activityId, runId, workspaceId, pushToken, environment } = value;
  if (
    !isId(activityId) ||
    !isRunId(runId) ||
    !isId(workspaceId) ||
    !isPushEnvironment(environment) ||
    typeof pushToken !== "string" ||
    !/^[A-Za-z0-9:._-]{16,4096}$/.test(pushToken)
  )
    return;
  const result: MobileLiveActivityRegistrationRequest = {
    activityId,
    runId,
    workspaceId,
    pushToken,
    environment,
  };
  if (Object.hasOwn(value, "redacted")) {
    if (typeof value.redacted !== "boolean") return;
    result.redacted = value.redacted;
  }
  return result;
}

export function parseMobileAccountDeleteRequest(
  value: unknown,
): MobileAccountDeleteRequest | undefined {
  if (!isPlainClosedRecord(value, ["confirmEmail"], ["password", "reason"])) return;
  const { confirmEmail } = value;
  if (!isBoundedText(confirmEmail, 256) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(confirmEmail.trim()))
    return;
  const result: MobileAccountDeleteRequest = { confirmEmail: confirmEmail.trim().toLowerCase() };
  if (Object.hasOwn(value, "password")) {
    if (!isBoundedText(value.password, 1024)) return;
    result.password = value.password;
  }
  if (Object.hasOwn(value, "reason")) {
    if (!isBoundedText(value.reason, 4000)) return;
    result.reason = value.reason.trim();
  }
  return result;
}

function parseRunPath(path: string): MobileRunLink | undefined {
  const withWorkspace = /^\/workspaces\/([A-Za-z0-9_-]{1,128})\/runs\/(r_[A-Za-z0-9]{1,40})$/.exec(
    path,
  );
  if (withWorkspace) {
    return { workspaceId: withWorkspace[1]!, runId: withWorkspace[2]! };
  }
  const activeWorkspace = /^\/runs\/(r_[A-Za-z0-9]{1,40})$/.exec(path);
  if (activeWorkspace) {
    return { runId: activeWorkspace[1]! };
  }
  return undefined;
}

/**
 * Strictly parses a mobile run deep link before URL normalization.
 * Accepts:
 *   - dev.agentrail.factory://workspaces/<wsId>/runs/<runId>
 *   - dev.agentrail.factory://runs/<runId>
 *   - <configuredOrigin>/workspaces/<wsId>/runs/<runId>
 *   - <configuredOrigin>/runs/<runId>
 */
export function parseMobileRunLink(
  rawUrl: string,
  configuredOrigin: string,
): MobileRunLink | undefined {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 512) return;
  if (/[?#%@\\\s]/.test(rawUrl) || rawUrl.includes("..")) return;

  const schemePrefix = `${MOBILE_URL_SCHEME}://`;
  if (rawUrl.startsWith(schemePrefix)) {
    const remainder = rawUrl.slice(schemePrefix.length);
    if (remainder.startsWith("/")) return;
    return parseRunPath(`/${remainder}`);
  }

  let expected: URL;
  try {
    expected = new URL(configuredOrigin);
  } catch {
    return;
  }
  if (
    expected.href !== `${expected.origin}/` ||
    (expected.protocol !== "https:" &&
      !(
        expected.protocol === "http:" &&
        /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(expected.hostname)
      ))
  )
    return;

  if (!rawUrl.startsWith(`${expected.origin}/`)) return;
  const path = rawUrl.slice(expected.origin.length);
  return parseRunPath(path);
}

export type MobileDeepLink =
  | { kind: "inbox" }
  | { kind: "sessions" }
  | { kind: "session"; sessionId: string }
  | { kind: "new_task" }
  | ({ kind: "run" } & MobileRunLink);

export function parseMobileDeepLink(
  rawUrl: string,
  configuredOrigin: string,
): MobileDeepLink | undefined {
  if (typeof rawUrl !== "string" || rawUrl.length > 512) return;
  const prefix = `${MOBILE_URL_SCHEME}://`;
  if (rawUrl.startsWith(prefix)) {
    const path = rawUrl.slice(prefix.length);
    if (path === "inbox") return { kind: "inbox" };
    if (path === "sessions") return { kind: "sessions" };
    if (path === "new-task") return { kind: "new_task" };
    if (path.startsWith("sessions/")) {
      const sessionId = path.slice("sessions/".length);
      if (isId(sessionId)) return { kind: "session", sessionId };
      return;
    }
  } else if (!rawUrl.startsWith("https://")) return;
  const run = parseMobileRunLink(rawUrl, configuredOrigin);
  if (run) return { kind: "run", ...run };
}

/** Builds an unclaimed /web/... handoff URL so opening it in the system browser never loops back into the app. */
export function buildMobileWebHandoffUrl(
  configuredOrigin: string,
  target: MobileRunLink,
): string | undefined {
  if (!isRunId(target.runId)) return;
  if (target.workspaceId !== undefined && !isId(target.workspaceId)) return;
  let expected: URL;
  try {
    expected = new URL(configuredOrigin);
  } catch {
    return;
  }
  if (expected.href !== `${expected.origin}/`) return;
  if (target.workspaceId) {
    return `${expected.origin}${MOBILE_WEB_HANDOFF_PREFIX}/workspaces/${target.workspaceId}/runs/${target.runId}`;
  }
  return `${expected.origin}${MOBILE_WEB_HANDOFF_PREFIX}/runs/${target.runId}`;
}

export interface HostedSsoProviderSummary {
  id: string;
  label: string;
  kind: "oidc" | "saml";
  surface: "mobile" | "web";
  startUrl?: string;
}

export interface MobileSsoStartRequest
  extends Pick<MobileLoginRequest, "deviceId" | "deviceName" | "platform"> {
  providerId: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  state: string;
  redirectUri: string;
}

export interface MobileSsoExchangeRequest {
  code: string;
  codeVerifier: string;
  state: string;
  deviceId: string;
}

function isCallback(uri: unknown, httpsCallback?: string): uri is string {
  if (uri === `${MOBILE_URL_SCHEME}://auth/callback`) return true;
  if (typeof uri !== "string" || uri !== httpsCallback || !URL.canParse(uri)) return false;
  const url = new URL(uri);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.href === uri
  );
}

function isState(state: unknown): state is string {
  return isBoundedText(state, 128) && state.length >= 16;
}

export function parseMobileSsoStartRequest(
  value: unknown,
  httpsCallback?: string,
): MobileSsoStartRequest | undefined {
  if (
    !isPlainClosedRecord(value, [
      "providerId",
      "codeChallenge",
      "codeChallengeMethod",
      "state",
      "redirectUri",
      "deviceId",
      "deviceName",
      "platform",
    ])
  )
    return;
  const {
    providerId,
    codeChallenge,
    codeChallengeMethod,
    state,
    redirectUri,
    deviceId,
    deviceName,
    platform,
  } = value;
  if (
    !isId(providerId) ||
    typeof codeChallenge !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) ||
    codeChallengeMethod !== "S256" ||
    !isState(state) ||
    !isCallback(redirectUri, httpsCallback) ||
    !isId(deviceId) ||
    !isBoundedText(deviceName, 120) ||
    !isDevicePlatform(platform)
  )
    return;
  return {
    providerId,
    codeChallenge,
    codeChallengeMethod,
    state,
    redirectUri,
    deviceId,
    deviceName: deviceName.trim(),
    platform,
  };
}

export function parseMobileSsoExchangeRequest(
  value: unknown,
): MobileSsoExchangeRequest | undefined {
  if (!isPlainClosedRecord(value, ["code", "codeVerifier", "state", "deviceId"])) return;
  const { code, codeVerifier, state, deviceId } = value;
  if (
    !isId(code) ||
    typeof codeVerifier !== "string" ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier) ||
    !isState(state) ||
    !isId(deviceId)
  )
    return;
  return { code, codeVerifier, state, deviceId };
}
